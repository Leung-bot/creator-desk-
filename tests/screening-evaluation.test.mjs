import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { PROMPT_VERSION } from '../lib/screening/prompts.mjs';
import { evaluate } from '../scripts/evaluate-screening.mjs';
import { withScreeningDb } from './helpers/d1.mjs';
import { seedReadyCandidate } from './helpers/screening-ready.mjs';
import { operateScreening } from '../lib/screening/service.mjs';
const invoke=(ctx,action,input={},actor=ctx.admin,runtime=ctx.runtime)=>operateScreening({db:ctx.db,actor,action,input,runtime});
const assessment={verdict:'consider',reason:'Synthetic',evidence:[],missing:[]};
async function source(ctx){
 const {run,candidate}=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);
 const snapshot={id:'synthetic-snapshot',channel:candidate.body.channel,videos:Array.from({length:10},(_,i)=>candidate.body.videos[i%candidate.body.videos.length]),evidence:candidate.body.evidence,fetchedAt:candidate.body.fetchedAt,expiresAt:candidate.body.expiresAt};
 const body={...candidate.body,initialSnapshot:snapshot,videos:Array(20).fill(candidate.body.videos[0])};
 ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(body),candidate.id);
 const settings={rubric_confirmed:true,model_name:'synthetic-model',prompt_version:PROMPT_VERSION};
 ctx.sqlite.prepare('UPDATE screening_runs SET settings_json=? WHERE id=?').run(JSON.stringify(settings),run.id);
 ctx.calls=[];ctx.runtime={youtubeKey:'dummy-youtube',modelKey:'dummy-model',modelName:'synthetic-model',fetcher:async(url,options)=>{ctx.calls.push({url,body:JSON.parse(options.body)});assert.match(String(url),/api.deepseek.com/);return Response.json({model:'safe-provider-version',choices:[{message:{content:JSON.stringify(assessment)}}]});}};
 return {...run,candidate,snapshot};
}
test('evaluation retains denominators, unknowns and disagreements',()=>{
 const r=evaluate([{id:'a',human:'priority',predicted:'priority',unsupported:false},{id:'b',human:'not_fit',predicted:'priority',unsupported:true},{id:'c',human:null,predicted:'insufficient',unsupported:null}]);
 assert.equal(r.total,3);assert.equal(r.labelled,2);assert.equal(r.unlabelled,1);assert.equal(r.agreement,.5);assert.equal(r.unsupportedRate,.5);assert.deepEqual(r.disagreements,['b']);assert.equal(r.reviewed,2);assert.equal(r.unreviewed,1);
 assert.equal(evaluate([]).agreement,null);assert.equal(evaluate([]).unsupportedRate,null);
 const missing=evaluate([{id:'missing',human:'priority',predicted:null,unsupported:false},{id:'unknown',human:null,predicted:null,unsupported:null}]);assert.equal(missing.agreement,0);assert.equal(missing.missingPredictions,2);assert.equal(missing.labelledMissingPredictions,1);assert.equal(missing.unsupportedRate,0);
 assert.equal(evaluate([{id:'x',human:null,predicted:null,unsupported:null}]).agreement,null);
 for(const rows of [null,{},[{id:'',human:null,predicted:null,unsupported:null}],[{id:'x',human:'typo',predicted:null,unsupported:null}],[{id:'x',human:null,predicted:null,unsupported:'false'}],[{id:'x',human:null,predicted:null,unsupported:null},{id:'x',human:null,predicted:null,unsupported:null}]])assert.throws(()=>evaluate(rows),/Invalid/);
});
test('CLI help and errors expose no private content',()=>{
 const help=spawnSync(process.execPath,['scripts/evaluate-screening.mjs','--help'],{encoding:'utf8'});assert.equal(help.status,0);assert.match(help.stdout,/json/);
 const bad=spawnSync(process.execPath,['scripts/evaluate-screening.mjs','PRIVATE-NONEXISTENT'],{encoding:'utf8'});assert.notEqual(bad.status,0);assert.ok(!bad.stderr.includes('PRIVATE'));
});
test('single and compare are admin only and demo rejects single without calls',()=>withScreeningDb(async ctx=>{
 await source(ctx);
 for(const action of ['create','compare'])await assert.rejects(invoke(ctx,action,{project_id:ctx.project.id,request_id:'denied',input_text:'@test',evaluation_variant:'single'},ctx.actor),e=>e.code==='FORBIDDEN');
 await assert.rejects(invoke(ctx,'create',{project_id:ctx.project.id,request_id:'demo',mode:'demo',evaluation_variant:'single'}),e=>e.code==='INVALID_INPUT');assert.equal(ctx.calls.length,0);
}));
test('comparison copies only initial evidence, stable criteria and provenance; single ends at human',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx);const input={source_run_id:s.id,request_id:'comparison',evaluation_variant:'single'};
 let r=await invoke(ctx,'compare',input);assert.equal(r.status,'needs_confirmation');assert.equal(r.settings.comparison_ready,true);assert.equal(r.settings.rubric_confirmed,false);assert.deepEqual(r.rubric,s.rubric);assert.equal(r.candidates[0].body.videos.length,10);assert.deepEqual(r.candidates[0].body.initialSnapshot,s.snapshot);assert.equal(r.candidates[0].body.assessment,undefined);assert.equal(r.candidates[0].body.review,undefined);
 assert.equal((await invoke(ctx,'compare',input)).id,r.id);
 await assert.rejects(invoke(ctx,'compare',{...input,evaluation_variant:'multi'}),e=>e.code==='IDEMPOTENCY_CONFLICT');
 await assert.rejects(invoke(ctx,'confirm_brief',{run_id:r.id,version:r.version,rubric:{...r.rubric,product:'changed'}}),e=>e.code==='COMPARISON_CRITERIA_MISMATCH');
 r=await invoke(ctx,'confirm_brief',{run_id:r.id,version:r.version,rubric:r.rubric});
 r=await invoke(ctx,'advance',{run_id:r.id,version:r.version});assert.equal(r.candidates[0].stage,'analyze');assert.equal(ctx.calls.length,0);
 r=await invoke(ctx,'advance',{run_id:r.id,version:r.version});assert.equal(r.candidates[0].stage,'human');assert.equal(ctx.calls.length,1);assert.equal(r.reserved_calls,1);assert.equal(r.events.find(e=>e.kind==='model').summary.model,'safe-provider-version');assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM crm_creators').get().n,0);
}));
test('discovery source comparison reuses initial snapshots as manual inputs without repeating search',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx);
 ctx.sqlite.prepare("UPDATE screening_runs SET settings_json=json_set(settings_json,'$.sourceType','discover','$.targetCount',20,'$.discovery_prompt_version','old-discovery-version','$.discovery',json(?)) WHERE id=?").run(JSON.stringify({phase:'completed',attempts:[{id:'completed-search',state:'completed'}]}),s.id);
 let r=await invoke(ctx,'compare',{source_run_id:s.id,request_id:'compare-discovered',evaluation_variant:'multi'});
 assert.equal(r.settings.sourceType??'manual','manual');assert.equal(r.settings.discovery,undefined);assert.deepEqual(r.candidates[0].body.initialSnapshot,s.snapshot);assert.equal(ctx.calls.length,0);
 r=await invoke(ctx,'confirm_brief',{run_id:r.id,version:r.version,rubric:r.rubric});r=await invoke(ctx,'advance',{run_id:r.id,version:r.version});
 assert.equal(r.candidates[0].stage,'research');assert.deepEqual(r.candidates[0].body.initialSnapshot,s.snapshot);assert.equal(ctx.calls.length,0);
}));

test('comparison rejects invalid selection, source mode, expiry, missing criteria and model mismatch',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx),input={source_run_id:s.id,request_id:'invalid',evaluation_variant:'multi'};
 for(const candidate_ids of [[],Array(21).fill(s.candidate.id),['foreign']])await assert.rejects(invoke(ctx,'compare',{...input,candidate_ids}),e=>['INVALID_INPUT','INVALID_SELECTION'].includes(e.code));
 await assert.rejects(invoke(ctx,'compare',input,ctx.admin,{...ctx.runtime,modelName:'other'}),e=>e.code==='EVALUATION_MODEL_MISMATCH');
 for(const update of ["mode='demo'","settings_json='{}'","rubric_json=NULL"]){
  ctx.sqlite.prepare('UPDATE screening_runs SET '+update+' WHERE id=?').run(s.id);
  await assert.rejects(invoke(ctx,'compare',input),e=>e.code==='INVALID_COMPARISON_SOURCE');
  ctx.sqlite.prepare("UPDATE screening_runs SET mode='live',settings_json=?,rubric_json=? WHERE id=?").run(JSON.stringify({rubric_confirmed:true,model_name:'synthetic-model',prompt_version:PROMPT_VERSION}),JSON.stringify(s.rubric),s.id);
 }
 const body={...s.candidate.body,initialSnapshot:{...s.snapshot,expiresAt:'2000-01-01T00:00:00Z'}};
 ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(body),s.candidate.id);
 await assert.rejects(invoke(ctx,'compare',input),e=>e.code==='EVIDENCE_EXPIRED');assert.equal(ctx.calls.length,0);
}));
test('normal single records snapshot and retries analyst honestly; current role required after creation',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx);let r=await invoke(ctx,'create',{project_id:ctx.project.id,request_id:'normal-single',input_text:'@sample',evaluation_variant:'single'});
 assert.equal(r.settings.requested_model,'synthetic-model');
 // Inject an already acquired synthetic snapshot so collection exercises the same live boundary.
 const body={...r.candidates[0].body,...s.snapshot,initialSnapshot:s.snapshot,rubricVersion:1};
 ctx.sqlite.prepare("UPDATE screening_candidates SET body_json=?,channel_id=?,stage='analyze' WHERE id=?").run(JSON.stringify(body),s.snapshot.channel.id,r.candidates[0].id);
 r=await invoke(ctx,'confirm_brief',{run_id:r.id,version:r.version,rubric:s.rubric});
 const fetcher=ctx.runtime.fetcher;let calls=0;ctx.runtime.fetcher=async(...args)=>++calls===1?Response.json({choices:[{message:{content:'{"wrong":true}'}}]}):fetcher(...args);
 r=await invoke(ctx,'advance',{run_id:r.id,version:r.version});assert.equal(r.candidates[0].stage,'analyze');
 r=await invoke(ctx,'advance',{run_id:r.id,version:r.version});assert.equal(r.candidates[0].stage,'human');assert.equal(r.reserved_calls,2);assert.equal(r.usage.model_events,2);
 ctx.sqlite.prepare("UPDATE crm_members SET role='member' WHERE id=?").run(ctx.admin.id);
 await assert.rejects(invoke(ctx,'pause',{run_id:r.id,version:r.version}),e=>e.code==='FORBIDDEN');
}));
test('comparison initialization rollback resumes one task, respects pause and gates model work',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx),input={source_run_id:s.id,request_id:'recover-comparison',evaluation_variant:'single'};
 const original=ctx.db.batch;let fail=true;
 ctx.db.batch=async statements=>{
  // Initialization INSERT batches are separate from the guarded ready transaction.
  if(statements.length===3&&fail){fail=false;throw Error('injected readiness failure');}
  return original(statements);
 };
 await assert.rejects(invoke(ctx,'compare',input),e=>e.code==='SCREENING_FAILED');
 const partial=ctx.sqlite.prepare('SELECT * FROM screening_runs WHERE request_id=?').get(input.request_id);assert.ok(partial);
 await assert.rejects(invoke(ctx,'plan',{run_id:partial.id,version:partial.version}),e=>e.code==='COMPARISON_NOT_READY');
 let r=await invoke(ctx,'pause',{run_id:partial.id,version:partial.version});
 r=await invoke(ctx,'compare',input);assert.equal(r.id,partial.id);assert.equal(r.status,'paused');assert.equal(r.settings.comparison_ready,true);
 assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_runs WHERE request_id=?').get(input.request_id).n,1);assert.equal(ctx.calls.length,0);
}));
test('fresh SQL guards reject role revocation during comparison readiness and single insert',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx),original=ctx.db.batch;let revoked=false;
 ctx.db.batch=async statements=>{
  if(statements.length===3&&!revoked){revoked=true;ctx.sqlite.prepare("UPDATE crm_members SET role='member' WHERE id=?").run(ctx.admin.id);}
  return original(statements);
 };
 await assert.rejects(invoke(ctx,'compare',{source_run_id:s.id,request_id:'revoked',evaluation_variant:'single'}),e=>['CONFLICT','FORBIDDEN'].includes(e.code));
 const target=ctx.sqlite.prepare("SELECT * FROM screening_runs WHERE request_id='revoked'").get();assert.equal(JSON.parse(target.settings_json).comparison_ready,false);
 assert.equal(ctx.sqlite.prepare("SELECT count(*) n FROM screening_events WHERE run_id=? AND kind='comparison_ready'").get(target.id).n,0);assert.equal(ctx.calls.length,0);
}));
test('1,000 synthetic queue recovers chunk initialization, pages and compares only first 20 opened snapshots',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx),original=ctx.db.batch;let batches=0;
 ctx.db.batch=async statements=>{if(++batches===2)throw Error('injected chunk');return original(statements);};
 const input={project_id:ctx.project.id,request_id:'thousand-eval',input_text:Array.from({length:1000},(_,i)=>'https://youtube.com/channel/UC'+String(i).padStart(22,'0')).join('\n')};
 await assert.rejects(invoke(ctx,'create',input),e=>e.code==='SCREENING_FAILED');ctx.db.batch=original;
 let r=await invoke(ctx,'create',input);assert.equal(r.total,1000);assert.equal(r.active_until,20);assert.equal(r.candidates.length,50);
 assert.equal((await invoke(ctx,'get',{run_id:r.id,offset:950})).nextOffset,null);
 for(let i=0;i<21;i++){
  const c=ctx.sqlite.prepare('SELECT * FROM screening_candidates WHERE run_id=? AND position=?').get(r.id,i),channel={...s.snapshot.channel,id:'UC'+String(i).padStart(22,'0')},snapshot={...s.snapshot,id:'snapshot-'+i,channel};
  ctx.sqlite.prepare("UPDATE screening_candidates SET channel_id=?,body_json=?,stage='human' WHERE id=?").run(channel.id,JSON.stringify({...snapshot,initialSnapshot:snapshot}),c.id);
 }
 ctx.sqlite.prepare('UPDATE screening_runs SET rubric_json=?,settings_json=? WHERE id=?').run(JSON.stringify(s.rubric),JSON.stringify({rubric_confirmed:true,model_name:'synthetic-model',prompt_version:PROMPT_VERSION}),r.id);
 let maxBindings=0;const prepare=ctx.db.prepare;
 ctx.db.prepare=sql=>{const st=prepare(sql),bind=st.bind;st.bind=(...args)=>{maxBindings=Math.max(maxBindings,args.length);assert.ok(args.length<=100);return bind.call(st,...args);};return st;};
 const c=await invoke(ctx,'compare',{source_run_id:r.id,request_id:'twenty-only',evaluation_variant:'multi'});assert.equal(c.total,20);assert.equal(c.settings.snapshot_ids.length,20);assert.ok(!c.settings.snapshot_ids.includes('snapshot-20'));assert.ok(maxBindings<=100);
}));
test('single insertion and paid reservation recheck current admin inside SQL',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx);const prepare=ctx.db.prepare;let revoke=true;
 ctx.db.prepare=sql=>{
  const st=prepare(sql),run=st.run;
  st.run=async()=>{if(revoke&&sql.includes('INSERT OR IGNORE INTO screening_runs')){revoke=false;ctx.sqlite.prepare("UPDATE crm_members SET role='member' WHERE id=?").run(ctx.admin.id);}return run.call(st);};return st;
 };
 await assert.rejects(invoke(ctx,'create',{project_id:ctx.project.id,request_id:'revoke-insert',input_text:'@synthetic',evaluation_variant:'single'}),e=>e.code==='FORBIDDEN');
 assert.equal(ctx.sqlite.prepare("SELECT count(*) n FROM screening_runs WHERE request_id='revoke-insert'").get().n,0);
 ctx.db.prepare=prepare;ctx.sqlite.prepare("UPDATE crm_members SET role='admin' WHERE id=?").run(ctx.admin.id);
 let r=await invoke(ctx,'compare',{source_run_id:s.id,request_id:'revoke-reserve',evaluation_variant:'single'});
 r=await invoke(ctx,'confirm_brief',{run_id:r.id,version:r.version,rubric:r.rubric});r=await invoke(ctx,'advance',{run_id:r.id,version:r.version});
 const {claimStep,reserveCall}=await import('../lib/screening/store.mjs');const lease=await claimStep(ctx.db,ctx.admin,{runId:r.id,version:r.version});
 revoke=true;ctx.db.batch=async statements=>{if(revoke){revoke=false;ctx.sqlite.prepare("UPDATE crm_members SET role='member' WHERE id=?").run(ctx.admin.id);}const results=[];ctx.sqlite.exec('BEGIN');try{for(const statement of statements)results.push(await statement.run());ctx.sqlite.exec('COMMIT');return results;}catch(e){ctx.sqlite.exec('ROLLBACK');throw e;}};
 await assert.rejects(reserveCall(ctx.db,ctx.admin,{runId:r.id,candidateId:r.candidates[0].id,leaseToken:lease.leaseToken}),e=>e.code==='CONFLICT');
 assert.equal(ctx.sqlite.prepare('SELECT reserved_calls n FROM screening_runs WHERE id=?').get(r.id).n,0);assert.equal(ctx.calls.length,0);
}));
test('multi comparison can add separately logged evidence without replacing initial snapshot',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx);let modelCalls=0,googleCalls=0;
 ctx.runtime.fetcher=async(url,options)=>{
  if(String(url).includes('deepseek')){
   modelCalls++;const message=modelCalls===1?{content:null,tool_calls:[{id:'expand',type:'function',function:{name:'recent_uploads',arguments:'{"count":20}'}}]}:{content:JSON.stringify({notes:['Synthetic extra evidence'],missing:[]})};
   return Response.json({model:'safe-provider-version',choices:[{message:{role:'assistant',...message}}]});
  }
  googleCalls++;const u=new URL(url);
  if(u.pathname.endsWith('playlistItems'))return Response.json({items:Array.from({length:20},(_,i)=>({contentDetails:{videoId:String(i).padStart(11,'0')}}))});
  return Response.json({items:u.searchParams.get('id').split(',').map(id=>({id,snippet:{channelId:s.snapshot.channel.id,title:'Synthetic expanded video',description:'Synthetic'},statistics:{viewCount:'1'},contentDetails:{duration:'PT1M'}}))});
 };
 let r=await invoke(ctx,'compare',{source_run_id:s.id,request_id:'multi-extra',evaluation_variant:'multi'});
 r=await invoke(ctx,'confirm_brief',{run_id:r.id,version:r.version,rubric:Object.fromEntries(Object.entries(r.rubric).reverse())});
 r=await invoke(ctx,'advance',{run_id:r.id,version:r.version});assert.equal((await invoke(ctx,'confirm_brief',{run_id:r.id,version:r.version,rubric:Object.fromEntries(Object.entries(r.rubric).reverse())})).id,r.id);assert.equal(r.candidates[0].stage,'research');assert.equal(modelCalls,0);assert.equal(googleCalls,0);
 r=await invoke(ctx,'advance',{run_id:r.id,version:r.version});assert.equal(r.candidates[0].stage,'analyze');assert.equal(r.candidates[0].body.videos.length,20);assert.deepEqual(r.candidates[0].body.initialSnapshot,s.snapshot);assert.equal(r.reserved_calls,2);assert.ok(r.events.some(e=>e.kind==='tool'));assert.ok(googleCalls>0);
}));
test('source or target version changes during ready batch roll back all copied bodies',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx),original=ctx.db.batch;let changed=false;
 ctx.db.batch=async statements=>{
  if(statements.length===3&&!changed){changed=true;ctx.sqlite.prepare('UPDATE screening_candidates SET version=version+1 WHERE run_id<>?').run(s.id);}
  return original(statements);
 };
 const input={source_run_id:s.id,request_id:'target-race',evaluation_variant:'single'};
 await assert.rejects(invoke(ctx,'compare',input),e=>e.code==='CONFLICT');
 let r=await invoke(ctx,'compare',input);assert.equal(r.settings.comparison_ready,true);
 ctx.sqlite.prepare('UPDATE screening_runs SET version=version+1 WHERE id=?').run(s.id);
 await assert.rejects(invoke(ctx,'compare',input),e=>e.code==='IDEMPOTENCY_CONFLICT');
 assert.equal(ctx.calls.length,0);
}));
test('paused comparison with failed candidate initialization rejects resume and recovers exact compare request',()=>withScreeningDb(async ctx=>{
 const s=await source(ctx),input={source_run_id:s.id,request_id:'first-insert-recovery',evaluation_variant:'single'};
 const originalBatch=ctx.db.batch;let failFirstInsert=true;
 ctx.db.batch=async statements=>{if(failFirstInsert){failFirstInsert=false;throw Error('injected first candidate INSERT failure');}return originalBatch(statements);};
 await assert.rejects(invoke(ctx,'compare',input),e=>e.code==='SCREENING_FAILED');
 const partial=ctx.sqlite.prepare('SELECT * FROM screening_runs WHERE request_id=?').get(input.request_id);
 assert.equal(partial.status,'initializing');
 assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_candidates WHERE run_id=?').get(partial.id).n,0);
 let r=await invoke(ctx,'pause',{run_id:partial.id,version:partial.version});
 await assert.rejects(invoke(ctx,'resume',{run_id:r.id,version:r.version}),e=>e.code==='COMPARISON_NOT_READY');
 assert.equal(ctx.sqlite.prepare('SELECT status FROM screening_runs WHERE id=?').get(r.id).status,'paused');
 r=await invoke(ctx,'compare',input);
 assert.equal(r.id,partial.id);assert.equal(r.status,'paused');assert.equal(r.settings.comparison_ready,true);assert.deepEqual(r.rubric,s.rubric);
 assert.equal(r.candidates.length,s.input_count);assert.deepEqual(r.candidates[0].body.initialSnapshot,s.snapshot);
 assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_runs WHERE request_id=?').get(input.request_id).n,1);
 r=await invoke(ctx,'resume',{run_id:r.id,version:r.version});assert.equal(r.status,'needs_confirmation');
 const ordinary=await invoke(ctx,'create',{project_id:ctx.project.id,request_id:'ordinary-resume-regression',input_text:'@synthetic'});
 const paused=await invoke(ctx,'pause',{run_id:ordinary.id,version:ordinary.version});
 assert.equal((await invoke(ctx,'resume',{run_id:paused.id,version:paused.version})).status,'needs_plan');
 assert.equal(ctx.calls.length,0);
}));
