import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withScreeningDb } from './helpers/d1.mjs';
import { createRun, readRun, claimStep, reserveCall, finishStep, mutateRun, mutateCandidate, recordEvent } from '../lib/screening/store.mjs';
const input = (p,extra={})=>({project_id:p.id,request_id:'request-1',input_text:'@alice\n@bob',mode:'demo',...extra});
const rejects=(fn,code)=>assert.rejects(fn,e=>e.code===code);
test('creation is idempotent, saves snapshot and input errors, rejects changed payload and empty valid set',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await createRun(db,actor,input(project,{input_text:'@alice\nbad'}));
 sqlite.prepare('UPDATE crm_projects SET brief=? WHERE id=?').run('Changed',project.id);
 assert.equal((await createRun(db,actor,input(project,{input_text:'@alice\nbad'}))).id,r.id);
 const read=await readRun(db,r.id);assert.equal(read.brief,'Portable speaker for hiking');assert.equal(read.input_errors.length,1);assert.equal(read.candidates[0].position,0);
 await rejects(()=>createRun(db,actor,input(project,{input_text:'@other'})),'IDEMPOTENCY_CONFLICT');
 await rejects(()=>createRun(db,actor,input(project,{request_id:'bad',input_text:'bad'})),'INVALID_INPUT');
 assert.equal(sqlite.prepare('SELECT count(*) n FROM screening_runs').get().n,1);
}));
test('claims serialize and stale writes roll back events',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await createRun(db,actor,input(project));
 const claims=await Promise.allSettled([claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'}),claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'})]);
 assert.equal(claims.filter(x=>x.status==='fulfilled').length,1);
 await rejects(()=>finishStep(db,actor,{runId:r.id,leaseToken:'wrong',next:{status:'running'},event:{kind:'plan'}}),'CONFLICT');
 assert.equal(sqlite.prepare('SELECT count(*) n FROM screening_events').get().n,0);
}));
async function running(db,actor,project,extra={}) {
 const r=await createRun(db,actor,input(project,extra));
 const lease=await claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'});
 await reserveCall(db,actor,{runId:r.id,leaseToken:lease.leaseToken});
 const ready=await finishStep(db,actor,{runId:r.id,leaseToken:lease.leaseToken,next:{rubric:{product:'Speaker'},settings:{rubric_confirmed:true},status:'running'},event:{kind:'plan'}});
 return ready;
}
test('initialization chunks 1000 inserts, resumes after chunk failure without holes or per-row reads',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const realBatch=db.batch, realPrepare=db.prepare;let chunks=0,reads=0,maxParams=0,fail=true;
 db.prepare=sql=>{if(sql.startsWith('SELECT'))reads++;const st=realPrepare(sql),bind=st.bind;st.bind=(...v)=>{maxParams=Math.max(maxParams,v.length);return bind.call(st,...v);};return st;};
 db.batch=async statements=>{assert.ok(statements.length<=50);if(++chunks===2&&fail){fail=false;throw Error('injected row51 failure');}return realBatch(statements);};
 const payload=input(project,{input_text:Array.from({length:1000},(_,i)=>'@channel'+i).join('\n')});
 await assert.rejects(()=>createRun(db,actor,payload),/injected/);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM screening_candidates').get().n,50);
 const r=await createRun(db,actor,payload);assert.equal(r.total,1000);assert.equal(r.candidates.length,50);assert.equal(r.active_until,20);
 const positions=sqlite.prepare('SELECT position FROM screening_candidates ORDER BY position').all().map(x=>x.position);
 assert.deepEqual(positions,Array.from({length:1000},(_,i)=>i));assert.ok(reads<30);assert.ok(maxParams<=100);
 assert.equal((await readRun(db,r.id,{offset:990,limit:1000})).candidates.length,10);
}));
test('fresh permissions reject viewer and access races roll back finish and human events',()=>withScreeningDb(async({db,sqlite,actor,viewer,project})=>{
 await rejects(()=>createRun(db,viewer,input(project)),'FORBIDDEN');
 const r=await running(db,actor,project);const lease=await claimStep(db,actor,{runId:r.id,version:r.version});
 const realBatch=db.batch;let once=true;
 db.batch=async list=>{if(once){once=false;sqlite.prepare("UPDATE crm_members SET role='viewer' WHERE id=?").run(actor.id);}return realBatch(list);};
 await rejects(()=>finishStep(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'research',body:{title:'text'}},event:{kind:'collect'}}),'CONFLICT');
 assert.equal(sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='collect'").get().n,0);
 assert.equal((await readRun(db,r.id)).candidates[0].stage,'collect');
}));
test('project transfer during claim and deactivation during mutation fail atomically',()=>withScreeningDb(async({db,sqlite,admin,actor,project})=>{
 const r=await createRun(db,actor,input(project));
 const prepare=db.prepare;let once=true;
 db.prepare=sql=>{const statement=prepare(sql),run=statement.run;statement.run=async()=>{if(once&&sql.startsWith('UPDATE screening_runs SET lease_token')){once=false;sqlite.prepare('UPDATE crm_projects SET owner_id=? WHERE id=?').run(admin.id,project.id);}return run.call(statement);};return statement;};
 await rejects(()=>claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'}),'CONFLICT');
 sqlite.prepare('UPDATE crm_projects SET owner_id=? WHERE id=?').run(actor.id,project.id);
 const batch=db.batch;db.batch=async list=>{sqlite.prepare('UPDATE crm_members SET active=0 WHERE id=?').run(actor.id);return batch(list);};
 await rejects(()=>mutateRun(db,actor,{runId:r.id,version:r.version,change:{status:'paused'}}),'CONFLICT');
 assert.equal(sqlite.prepare('SELECT count(*) n FROM screening_events').get().n,0);
}));
test('canonical channel aliases merge atomically and only one candidate retains channel id',()=>withScreeningDb(async({db,actor,project})=>{
 let r=await running(db,actor,project);const channel='UC'+'a'.repeat(22);
 for(let i=0;i<2;i++){
   const lease=await claimStep(db,actor,{runId:r.id,version:r.version});
   r=await finishStep(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'human',channel_id:channel,body:lease.candidate.body},event:{kind:'collect'}});
 }
 assert.equal(r.candidates[0].channel_id,channel);assert.equal(r.candidates[1].channel_id,null);assert.equal(r.candidates[1].stage,'duplicate');assert.deepEqual(r.candidates[0].body.inputAliases,['@alice','@bob']);
}));
test('candidate edits bump candidate version only, stale candidate edits append no event',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await createRun(db,actor,input(project)),c=r.candidates[0];
 const changed=await mutateCandidate(db,actor,{runId:r.id,version:r.version,candidateId:c.id,candidateVersion:c.version,change:{stage:'invalid'},event:{kind:'decision'}});
 assert.equal(changed.version,c.version+1);assert.equal((await readRun(db,r.id)).version,r.version);
 await rejects(()=>mutateCandidate(db,actor,{runId:r.id,version:r.version,candidateId:c.id,candidateVersion:c.version,change:{stage:'human'},event:{kind:'decision'}}),'CONFLICT');
 assert.equal(sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='decision'").get().n,1);
}));
test('lazy expiry removes nested prose and quotes while retaining source links and timestamps',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await createRun(db,actor,input(project)),c=r.candidates[0];
 const expired={expiresAt:Date.now()-1,channel:{title:'SECRET',description:'SECRET',url:'https://youtube.com/@alice'},evidence:{docs:[{id:'c:1',url:'https://youtube.com/@alice',text:'SECRET'}]},assessment:{verdict:'consider',reason:'SECRET',evidence:[{source_id:'c:1',quote:'SECRET'}]},initialSnapshot:{expiresAt:Date.now()-1,videos:[{title:'SECRET',description:'SECRET',publishedAt:'2020-01-01'}]}};
 await mutateCandidate(db,actor,{runId:r.id,version:r.version,candidateId:c.id,candidateVersion:c.version,change:{body:expired,stage:'human'}});
 const view=await readRun(db,r.id);assert.equal(view.candidates[0].stage,'expired');assert.ok(!JSON.stringify(view).includes('SECRET'));assert.ok(JSON.stringify(view).includes('https://youtube.com/@alice'));assert.ok(JSON.stringify(view).includes('2020-01-01'));
 assert.ok(!sqlite.prepare('SELECT body_json FROM screening_candidates WHERE id=?').get(c.id).body_json.includes('SECRET'));
}));
test('pause preserves in-flight lease and model reservations; finish checkpoints without unpausing',()=>withScreeningDb(async({db,actor,project})=>{
 let r=await running(db,actor,project);let lease=await claimStep(db,actor,{runId:r.id,version:r.version});
 r=await finishStep(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'research'}});
 lease=await claimStep(db,actor,{runId:r.id,version:r.version});await reserveCall(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken});
 r=await mutateRun(db,actor,{runId:r.id,version:lease.run.version,change:{status:'paused'}});
 assert.equal(r.lease_token,lease.leaseToken);assert.equal(r.reserved_calls,2);
 r=await finishStep(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'analyze',status:'running'}});
 assert.equal(r.status,'paused');assert.equal(r.batch_calls,2);assert.equal(r.reserved_calls,2);assert.equal(r.candidates[0].model_calls,1);
}));
test('expired paid lease becomes unknown, collect can safely retry despite historical calls',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 let r=await running(db,actor,project);let lease=await claimStep(db,actor,{runId:r.id,version:r.version});
 sqlite.prepare('UPDATE screening_candidates SET model_calls=3 WHERE id=?').run(lease.candidate.id);
 sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 const retry=await claimStep(db,actor,{runId:r.id,version:lease.run.version});assert.equal(retry.candidate.stage,'collect');
 r=await finishStep(db,actor,{runId:r.id,candidateId:retry.candidate.id,leaseToken:retry.leaseToken,next:{stage:'research'}});
 lease=await claimStep(db,actor,{runId:r.id,version:r.version});await reserveCall(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken});
 sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 await claimStep(db,actor,{runId:r.id,version:lease.run.version});
 r=await readRun(db,r.id);assert.equal(r.candidates[0].stage,'unknown_outcome');assert.equal(r.candidates[0].body.failedStage,'research');assert.equal(r.candidates[0].model_calls,4);
 await rejects(()=>finishStep(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'human'}}),'CONFLICT');
}));
test('expired planner lease pauses and never resets paid counters, even when owner loses access',()=>withScreeningDb(async({db,sqlite,actor,admin,project})=>{
 const r=await createRun(db,actor,input(project)),lease=await claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'});
 await reserveCall(db,actor,{runId:r.id,leaseToken:lease.leaseToken});
 sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);sqlite.prepare('UPDATE crm_members SET active=0 WHERE id=?').run(actor.id);
 await rejects(()=>claimStep(db,admin,{runId:r.id,version:lease.run.version,kind:'plan'}),'MODEL_OUTCOME_UNKNOWN');
 const read=await readRun(db,r.id);assert.equal(read.status,'paused');assert.equal(read.settings.plan_error,'MODEL_OUTCOME_UNKNOWN');assert.equal(read.planner_calls,1);assert.equal(read.reserved_calls,1);
}));
test('model budget limits and concurrent reservations remain atomic and collect cannot reserve',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 let r=await running(db,actor,project);let lease=await claimStep(db,actor,{runId:r.id,version:r.version});
 await rejects(()=>reserveCall(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken}),'INVALID_STAGE');
 r=await finishStep(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'research'}});
 lease=await claimStep(db,actor,{runId:r.id,version:r.version});
 sqlite.prepare('UPDATE screening_candidates SET model_calls=11 WHERE id=?').run(lease.candidate.id);
 const result=await Promise.allSettled([1,2].map(()=>reserveCall(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken})));
 assert.equal(result.filter(x=>x.status==='fulfilled').length,1);assert.equal(result.find(x=>x.status==='rejected').reason.code,'CANDIDATE_BUDGET');assert.equal((await readRun(db,r.id)).candidates[0].model_calls,12);
 await rejects(()=>reserveCall(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken}),'CANDIDATE_BUDGET');
 sqlite.prepare('UPDATE screening_runs SET batch_calls=242 WHERE id=?').run(r.id);
 await rejects(()=>reserveCall(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken}),'BATCH_BUDGET');
}));

test('claim is bound to latest candidate stage even if human changes it before CAS',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await running(db,actor,project),c=r.candidates[0],prepare=db.prepare;let once=true;
 db.prepare=sql=>{const st=prepare(sql),run=st.run;st.run=async()=>{if(once&&sql.startsWith('UPDATE screening_runs SET lease_token')){once=false;sqlite.prepare("UPDATE screening_candidates SET stage='human',version=version+1 WHERE id=?").run(c.id);}return run.call(st);};return st;};
 await rejects(()=>claimStep(db,actor,{runId:r.id,version:r.version}),'CONFLICT');
}));
test('lease events whitelist operational model usage and reject stale leases without an event',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await createRun(db,actor,input(project)),lease=await claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'});
 await recordEvent(db,actor,{runId:r.id,leaseToken:lease.leaseToken,event:{kind:'model',model:'test-model',usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15,secret:'SECRET'},messages:'SECRET',duration_ms:100}});
 const read=await readRun(db,r.id);assert.equal(read.version,lease.run.version);assert.equal(read.events.at(-1).summary.usage.total_tokens,15);assert.ok(!JSON.stringify(read.events).includes('SECRET'));
 await rejects(()=>recordEvent(db,actor,{runId:r.id,leaseToken:'old',event:{kind:'model'}}),'CONFLICT');
 assert.equal(sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='model'").get().n,1);
}));
test('finish detects candidate version changed between read and batch and rolls back its event',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await running(db,actor,project),lease=await claimStep(db,actor,{runId:r.id,version:r.version}),batch=db.batch;let once=true;
 db.batch=async list=>{if(once){once=false;sqlite.prepare('UPDATE screening_candidates SET version=version+1 WHERE id=?').run(lease.candidate.id);}return batch(list);};
 await rejects(()=>finishStep(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'research'},event:{kind:'must_not_exist'}}),'CONFLICT');
 assert.equal(sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='must_not_exist'").get().n,0);
 assert.equal((await readRun(db,r.id)).candidates[0].stage,'collect');
}));
test('usage absent stays null, real zero stays zero and incomplete model usage is labelled',()=>withScreeningDb(async({db,actor,project})=>{
 const r=await createRun(db,actor,input(project)),lease=await claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'});
 assert.equal(r.usage.total_tokens,null);
 await recordEvent(db,actor,{runId:r.id,leaseToken:lease.leaseToken,event:{kind:'model'}});
 let read=await readRun(db,r.id);assert.equal(read.usage.total_tokens,null);assert.equal(read.usage.unknown_model_events,1);
 await recordEvent(db,actor,{runId:r.id,leaseToken:lease.leaseToken,event:{kind:'model',usage:{total_tokens:0}}});
 read=await readRun(db,r.id);assert.equal(read.usage.total_tokens,0);assert.equal(read.usage.known_model_events,1);assert.equal(read.usage.unknown_model_events,1);assert.equal(read.usage.prompt_tokens,null);
}));
test('planner limit persists and reservations recheck role atomically before billing',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await createRun(db,actor,input(project)),lease=await claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'});
 await reserveCall(db,actor,{runId:r.id,leaseToken:lease.leaseToken});await reserveCall(db,actor,{runId:r.id,leaseToken:lease.leaseToken});
 await rejects(()=>reserveCall(db,actor,{runId:r.id,leaseToken:lease.leaseToken}),'PLANNER_LIMIT');
 sqlite.prepare('UPDATE screening_runs SET planner_calls=1 WHERE id=?').run(r.id);
 const batch=db.batch;db.batch=async list=>{sqlite.prepare("UPDATE crm_members SET role='viewer' WHERE id=?").run(actor.id);return batch(list);};
 await rejects(()=>reserveCall(db,actor,{runId:r.id,leaseToken:lease.leaseToken}),'CONFLICT');
 const read=await readRun(db,r.id);assert.equal(read.batch_calls,2);assert.equal(read.reserved_calls,2);assert.equal(read.planner_calls,1);
}));
test('expiry is page bounded and defers writes during an active lease while hiding expired prose',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const r=await createRun(db,actor,input(project,{input_text:Array.from({length:60},(_,i)=>'@channel'+i).join('\n')}));
 const secret=JSON.stringify({expiresAt:Date.now()-1,channel:{title:'SECRET'}});
 sqlite.prepare("UPDATE screening_candidates SET body_json=?,stage='human'").run(secret);
 const batch=db.batch;let maxBatch=0;db.batch=async list=>{maxBatch=Math.max(maxBatch,list.length);return batch(list);};
 const page=await readRun(db,r.id);assert.equal(page.candidates.length,50);assert.equal(maxBatch,50);assert.equal(sqlite.prepare("SELECT count(*) n FROM screening_candidates WHERE stage='expired'").get().n,50);
 sqlite.prepare('UPDATE screening_runs SET lease_until=? WHERE id=?').run(Date.now()+180000,r.id);
 const tail=await readRun(db,r.id,{offset:50});assert.ok(!JSON.stringify(tail.candidates).includes('SECRET'));
 assert.equal(sqlite.prepare("SELECT count(*) n FROM screening_candidates WHERE stage='expired'").get().n,50);
}));

test('expired paid lease recovery rejects a concurrent human candidate edit without clearing its lease',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 let r=await running(db,actor,project,{input_text:'@alice'}),lease=await claimStep(db,actor,{runId:r.id,version:r.version});
 r=await finishStep(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'research'}});
 lease=await claimStep(db,actor,{runId:r.id,version:r.version});
 await reserveCall(db,actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken});
 sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 const batch=db.batch;let once=true;
 db.batch=async statements=>{
  if(once){once=false;await mutateCandidate(db,actor,{runId:r.id,version:lease.run.version,candidateId:lease.candidate.id,candidateVersion:lease.candidate.version,change:{body:{...lease.candidate.body,humanNote:'Checked'}},event:{kind:'human_checked'}});}
  return batch(statements);
 };
 await rejects(()=>claimStep(db,actor,{runId:r.id,version:lease.run.version}),'CONFLICT');
 let read=await readRun(db,r.id);
 assert.equal(read.lease_token,lease.leaseToken);assert.equal(read.version,lease.run.version);assert.equal(read.candidates[0].stage,'research');assert.equal(read.candidates[0].body.humanNote,'Checked');
 assert.equal(sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='lease_expired'").get().n,0);
 await rejects(()=>claimStep(db,actor,{runId:r.id,version:lease.run.version}),'NO_WORK');
 read=await readRun(db,r.id);assert.equal(read.candidates[0].stage,'unknown_outcome');assert.equal(read.candidates[0].body.failedStage,'research');assert.equal(read.candidates[0].body.humanNote,'Checked');assert.equal(read.batch_calls,2);assert.equal(read.reserved_calls,2);
}));
test('two concurrent below-cap planner reservations both succeed',()=>withScreeningDb(async({db,actor,project})=>{
 const r=await createRun(db,actor,input(project)),lease=await claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'});
 await Promise.all([1,2].map(()=>reserveCall(db,actor,{runId:r.id,leaseToken:lease.leaseToken})));
 const read=await readRun(db,r.id);assert.equal(read.planner_calls,2);assert.equal(read.batch_calls,2);assert.equal(read.reserved_calls,2);
}));

test('finish reasons are persisted only from a small safe allowlist',()=>withScreeningDb(async({db,actor,project})=>{
 const r=await createRun(db,actor,input(project)),lease=await claimStep(db,actor,{runId:r.id,version:r.version,kind:'plan'});
 for(const finishReason of ['length','SECRET_FINISH_REASON'])await recordEvent(db,actor,{runId:r.id,leaseToken:lease.leaseToken,event:{kind:'model',finishReason,usage:{total_tokens:1}}});
 const view=await readRun(db,r.id),events=view.events.filter(e=>e.kind==='model');
 assert.equal(events.length,2);assert.equal(events.filter(e=>e.summary.finishReason==='length').length,1);assert.equal(events.filter(e=>!Object.hasOwn(e.summary,'finishReason')).length,1);assert.ok(!JSON.stringify(view.events).includes('SECRET_FINISH_REASON'));
}));
test('readRun keeps recommendation counts, sortVersion and candidate list mutually consistent under concurrent updates',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const future=new Date(Date.now()+86400000).toISOString();
 const r=await createRun(db,actor,{...input(project),input_text:'@one\n@two'});
 const [c1,c2]=r.candidates;
 sqlite.prepare("UPDATE screening_candidates SET stage='human',body_json=?,version=2 WHERE id=?").run(JSON.stringify({expiresAt:future,assessment:{verdict:'priority'},review:{action:'ready_for_human'}}),c1.id);
 sqlite.prepare("UPDATE screening_candidates SET stage='human',body_json=?,version=2 WHERE id=?").run(JSON.stringify({expiresAt:future,assessment:{verdict:'not_fit'},review:{action:'ready_for_human'}}),c2.id);
 // Mutate c1 from priority -> consider right after the initial run header read, before the recommendation query runs.
 const origPrepare=db.prepare.bind(db);let mutated=false;
 db.prepare=sql=>{
  const st=origPrepare(sql);
  if(!mutated&&sql.includes('SELECT * FROM screening_runs WHERE id=?')){
   const origFirst=st.first.bind(st);
   st.first=async()=>{
    const row=await origFirst();
    if(!mutated){
     mutated=true;
     sqlite.prepare("UPDATE screening_candidates SET body_json=?,version=version+1 WHERE id=?").run(JSON.stringify({expiresAt:future,assessment:{verdict:'consider'},review:{action:'ready_for_human'}}),c1.id);
     sqlite.prepare("UPDATE screening_runs SET version=version+1 WHERE id=?").run(r.id);
    }
    return row;
   };
  }
  return st;
 };
 const view=await readRun(db,r.id,{sort:'recommendation',offset:0,limit:50});
 assert.equal(mutated,true);
 // Both the returned candidates and resultCounts must reflect the exact same atomic snapshot (consider + not_fit, zero priority).
 assert.deepEqual(view.candidates.map(c=>c.body.assessment.verdict),['consider','not_fit']);
 assert.deepEqual(view.resultCounts,{consider:1,not_fit:1});
 assert.equal(view.sortVersion,`${r.version+1}:2:5:0`);
 assert.equal(Object.hasOwn(view.candidates[0],'_resultCountsJson'),false);
 assert.equal(Object.hasOwn(view.candidates[0],'_sortVersion'),false);
}));
