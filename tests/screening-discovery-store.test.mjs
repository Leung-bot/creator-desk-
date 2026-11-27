import test from 'node:test';
import assert from 'node:assert/strict';
import { operate } from '../lib/crm.mjs';
import { withScreeningDb } from './helpers/d1.mjs';
import { DiscoveryTargetCount } from '../lib/screening/contracts.mjs';
import * as store from '../lib/screening/store.mjs';

const rubric={product:'Speaker',content_goal:'Outdoor reviews',target_markets:[],target_languages:[],explicit_requirements:[],unknowns:['Audience geography']};
const searchPlan=(n=1,suffix='')=>({queries:Array.from({length:n},(_,i)=>({q:'speaker review '+i+suffix})),rationale:'按评测场景寻找候选。'});
const channel=n=>'UC'+String(n).padStart(22,'A');
const result=ids=>({items:ids.map((id,i)=>({channelId:id,matchedVideoId:'Video'+String(i).padStart(6,'0'),matchedTitle:'PRIVATE TITLE',publishedAt:'2026-11-01T00:00:00Z'})),returnedVideos:ids.length});
const input=(ctx,extra={})=>({project_id:ctx.project.id,request_id:crypto.randomUUID(),sourceType:'discover',mode:'live',...extra});
const read=(ctx,id)=>store.readRun(ctx.db,id);
const reject=(promise,code)=>assert.rejects(promise,e=>e.code===code);
async function ready(ctx,n=1,extra={}){
 let r=await store.createRun(ctx.db,ctx.actor,input(ctx,extra));
 return store.confirmDiscovery(ctx.db,ctx.actor,{runId:r.id,version:r.version,rubric,searchPlan:searchPlan(n)});
}
async function search(ctx,r,ids){
 const lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});
 assert.equal(lease.discoveryStep.type,'search');
 const reserved=await store.reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId});
 return store.finishSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,attemptId:reserved.attemptId,result:result(ids)});
}
async function hydrate(ctx,r){
 const lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});
 assert.equal(lease.discoveryStep.type,'hydrate');
 return store.finishChannelSummaries(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,channelIds:lease.discoveryStep.channelIds,summaries:lease.discoveryStep.channelIds.map((id,i)=>({id,title:'PRIVATE SUMMARY',handle:'@creator'+id.slice(-2),subscribers:100+i,declaredCountry:null}))});
}
async function freeze(ctx,r){
 const lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});
 assert.equal(lease.discoveryStep.type,'enqueue');
 await store.freezeDiscoveryCandidates(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken});return lease;
}
const enqueue=(ctx,r,token)=>store.materializeDiscovery(ctx.db,ctx.actor,{runId:r.id,leaseToken:token});
async function failSearch(ctx,r,code='YOUTUBE_TIMEOUT'){
 const lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});
 const reserved=await store.reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId});
 const paused=await store.failDiscovery(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,errorCode:code});return {lease,reserved,paused};
}
const recover=(ctx,r,action,extra={})=>store.resolveDiscovery(ctx.db,ctx.actor,{runId:r.id,version:r.version,action,...extra});

test('zero-candidate creation is idempotent, snapshots brief and rejects invalid source/target/settings',()=>withScreeningDb(async ctx=>{
 const v=input(ctx),r=await store.createRun(ctx.db,ctx.actor,v);
 assert.equal(r.status,'needs_plan');assert.equal(r.total,0);assert.equal(r.active_until,0);assert.equal(r.candidates.length,0);assert.equal(r.settings.targetCount,20);assert.equal(r.mode,'live');
 ctx.sqlite.prepare('UPDATE crm_projects SET brief=? WHERE id=?').run('Changed project brief',ctx.project.id);
 assert.equal((await store.createRun(ctx.db,ctx.actor,v)).id,r.id);
 for(const extra of [{targetCount:0},{targetCount:51},{targetCount:'20'},{targetCount:2.5},{mode:'demo'},{input_text:'@someone'},{settings:{discovery:{attempts:[]}}},{settings:{rubric_confirmed:true}}])await reject(store.createRun(ctx.db,ctx.actor,{...v,request_id:crypto.randomUUID(),...extra}),'INVALID_INPUT');
 await reject(store.createRun(ctx.db,ctx.actor,{...v,targetCount:21}),'IDEMPOTENCY_CONFLICT');
 await reject(store.createRun(ctx.db,ctx.actor,{project_id:ctx.project.id,request_id:crypto.randomUUID(),input_text:'@manual',mode:'live',settings:{sourceType:'discover'}}),'INVALID_INPUT');
 await reject(store.createRun(ctx.db,ctx.viewer,input(ctx)),'FORBIDDEN');
 assert.equal(DiscoveryTargetCount.parse(undefined),20);assert.equal(DiscoveryTargetCount.parse(50),50);
}));
test('planner checkpoints keep model budgets and manual confirmation cannot bypass discovery',()=>withScreeningDb(async ctx=>{
 const r=await store.createRun(ctx.db,ctx.actor,input(ctx));
 const lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'plan'});
 await store.reserveCall(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken});
 await reject(store.finishStep(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,next:{rubric,settings:{rubric_confirmed:true},status:'running'}}),'INVALID_CHANGE');
 const next=await store.finishDiscoveryPlan(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,plan:{rubric,searchPlan:searchPlan()}});
 assert.equal(next.status,'needs_confirmation');assert.equal(next.planner_calls,1);assert.equal(next.reserved_calls,1);assert.equal(next.settings.discovery.attempts.length,0);
 await reject(store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:next.version}),'INVALID_STAGE');
 await reject(store.mutateRun(ctx.db,ctx.actor,{runId:r.id,version:next.version,change:{settings:{rubric_confirmed:true}}}),'INVALID_CHANGE');
}));
test('concurrent confirmations reserve no searches and replay does not overwrite a progressed task',()=>withScreeningDb(async ctx=>{
 const r=await store.createRun(ctx.db,ctx.actor,input(ctx)),v={runId:r.id,version:r.version,rubric,searchPlan:searchPlan()};
 const results=await Promise.allSettled([store.confirmDiscovery(ctx.db,ctx.actor,v),store.confirmDiscovery(ctx.db,ctx.actor,v)]);
 assert.ok(results.some(row=>row.status==='fulfilled'));let next=await read(ctx,r.id);assert.equal(next.settings.discovery.revision,1);assert.equal(next.settings.discovery.attempts.length,0);
 const request=next.manifest.request;next=await search(ctx,next,[channel(1)]);
 const replay=await store.confirmDiscovery(ctx.db,ctx.actor,v);assert.equal(replay.settings.discovery.attempts.length,1);assert.equal(replay.settings.discovery.phase,'hydrate');assert.deepEqual(replay.manifest.request,request);
}));
test('one search reservation wins a race, cannot reserve model calls and strips provider prose',()=>withScreeningDb(async ctx=>{
 const r=await ready(ctx),lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'}),v={runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId};
 const both=await Promise.allSettled([store.reserveSearch(ctx.db,ctx.actor,v),store.reserveSearch(ctx.db,ctx.actor,v)]);assert.equal(both.filter(row=>row.status==='fulfilled').length,1);
 await reject(store.reserveCall(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken}),'INVALID_STAGE');
 const attemptId=both.find(row=>row.status==='fulfilled').value.attemptId;
 const next=await store.finishSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,attemptId,result:result([channel(1)])});
 assert.equal(next.settings.discovery.attempts.length,1);assert.equal(next.reserved_calls,0);assert.ok(!JSON.stringify(next).includes('PRIVATE TITLE'));assert.ok(!next.events.some(row=>row.kind==='model'));
 await reject(store.finishSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,attemptId,result:result([])}),'CONFLICT');
}));
test('reserved search expires to unknown without model flag, and retired responses cannot commit',()=>withScreeningDb(async ctx=>{
 const r=await ready(ctx),lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});
 const a=await store.reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId});
 let latest=await read(ctx,r.id);assert.equal(latest.lease_model_reserved,0);ctx.sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 await reject(store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:latest.version,kind:'discover'}),'DISCOVERY_OUTCOME_UNKNOWN');
 latest=await read(ctx,r.id);assert.equal(latest.status,'paused');assert.equal(latest.settings.discovery.attempts[0].state,'unknown');
 for(const confirmUnknown of [false,null,1,'true'])await reject(recover(ctx,latest,'retry',{confirmUnknown}),'DISCOVERY_OUTCOME_UNKNOWN');
 latest=await recover(ctx,latest,'retry',{confirmUnknown:true});
 await reject(store.finishSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,attemptId:a.attemptId,result:result([channel(99)])}),'CONFLICT');
 latest=await search(ctx,latest,[channel(1)]);assert.equal(latest.settings.discovery.attempts.length,2);assert.equal(latest.manifest.discovery.searches.length,1);
}));
test('known failures and edits never reset five reservations; a sixth call is rejected',()=>withScreeningDb(async ctx=>{
 let r=await ready(ctx);const request=r.manifest.request;
 for(let i=1;i<=5;i++){
  r=(await failSearch(ctx,r)).paused;assert.equal(r.settings.discovery.attempts.length,i);
  if(i<5)r=await recover(ctx,r,'retry',{confirmUnknown:true});
 }
 await reject(recover(ctx,r,'retry',{confirmUnknown:true}),'SEARCH_BUDGET');
 await reject(store.mutateRun(ctx.db,ctx.actor,{runId:r.id,version:r.version,change:{settings:{...r.settings,discovery:{...r.settings.discovery,attempts:[]}}}}),'INVALID_CHANGE');
 r=await recover(ctx,r,'finish_searches');const lease=await freeze(ctx,r);r=await enqueue(ctx,r,lease.leaseToken);
 assert.equal(r.status,'needs_confirmation');assert.equal(r.settings.rubric_confirmed,true);
 await reject(store.confirmDiscovery(ctx.db,ctx.actor,{runId:r.id,version:r.version,rubric,searchPlan:searchPlan(1,' revised')}),'SEARCH_BUDGET');assert.deepEqual(r.manifest.request,request);
}));
test('empty results preserve rubric and revise queries only with the remaining search budget',()=>withScreeningDb(async ctx=>{
 let r=await search(ctx,await ready(ctx),[]);const lease=await freeze(ctx,r);r=await enqueue(ctx,r,lease.leaseToken);
 assert.equal(r.settings.discovery.phase,'empty');assert.equal(r.total,0);assert.equal(r.settings.rubric_confirmed,true);
 await reject(store.confirmDiscovery(ctx.db,ctx.actor,{runId:r.id,version:r.version,rubric:{...rubric,product:'Different'},searchPlan:searchPlan()}),'RUBRIC_CONFIRMED');
 r=await store.confirmDiscovery(ctx.db,ctx.actor,{runId:r.id,version:r.version,rubric,searchPlan:searchPlan(1,' revised')});assert.equal(r.settings.discovery.attempts.length,1);assert.equal(r.settings.discovery.revision,2);
 r=await search(ctx,r,[channel(2)]);assert.equal(r.settings.discovery.attempts.length,2);
}));
test('pause allows the current checkpoint but skip retires an inflight response',()=>withScreeningDb(async ctx=>{
 let r=await ready(ctx,2),lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'}),a=await store.reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId});
 r=await read(ctx,r.id);r=await store.mutateRun(ctx.db,ctx.actor,{runId:r.id,version:r.version,change:{status:'paused'}});
 r=await store.finishSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,attemptId:a.attemptId,result:result([channel(1)])});assert.equal(r.status,'paused');
 r=await recover(ctx,r,'resume');lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});a=await store.reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId});
 r=await read(ctx,r.id);r=await store.mutateRun(ctx.db,ctx.actor,{runId:r.id,version:r.version,change:{status:'paused'}});r=await recover(ctx,r,'skip');
 await reject(store.finishSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,attemptId:a.attemptId,result:result([channel(99)])}),'CONFLICT');assert.equal(r.settings.discovery.attempts.length,2);assert.equal(r.manifest.discovery.searches.length,1);
}));
test('retry cannot silently execute more confirmed queries than the remaining budget',()=>withScreeningDb(async ctx=>{
 let r=await ready(ctx,5);r=(await failSearch(ctx,r)).paused;
 await reject(recover(ctx,r,'retry',{confirmUnknown:true}),'SEARCH_BUDGET');
 const ids=r.settings.discovery.queries.slice(0,4).map(row=>row.id);r=await recover(ctx,r,'retry',{confirmUnknown:true,queryIds:ids});
 assert.equal(r.settings.discovery.queries.filter(row=>row.status==='pending').length,4);assert.equal(r.settings.discovery.attempts.length,1);
}));
test('partial adoption excludes unhydrated identities after quota interruption',()=>withScreeningDb(async ctx=>{
 let r=await ready(ctx,2,{targetCount:50});r=await search(ctx,r,Array.from({length:50},(_,i)=>channel(i)));r=await search(ctx,r,Array.from({length:50},(_,i)=>channel(i+50)));r=await hydrate(ctx,r);
 const lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});r=await store.failDiscovery(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,errorCode:'YOUTUBE_QUOTA'});
 r=await recover(ctx,r,'partial');const frozen=await freeze(ctx,r);r=await enqueue(ctx,r,frozen.leaseToken);
 assert.equal(r.total,50);assert.equal(r.active_until,20);assert.equal(r.manifest.discovery.statistics.unverified,50);assert.ok(!JSON.stringify(r).includes('PRIVATE'));assert.equal(r.settings.discovery.attempts.length,2);
}));
test('atomic queue failure rolls back all candidates/events, then replays one complete queue',()=>withScreeningDb(async ctx=>{
 let r=await hydrate(ctx,await search(ctx,await ready(ctx,1,{targetCount:50}),Array.from({length:50},(_,i)=>channel(i))));const lease=await freeze(ctx,r),prepare=ctx.db.prepare;
 const events=ctx.sqlite.prepare('SELECT count(*) n FROM screening_events').get().n;let once=true;
 ctx.db.prepare=sql=>{const st=prepare(sql),run=st.run;st.run=async()=>{const result=await run.call(st);if(once&&sql.startsWith('INSERT INTO screening_candidates')){once=false;throw Error('injected after insert');}return result;};return st;};
 await assert.rejects(enqueue(ctx,r,lease.leaseToken),/injected/);assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_candidates').get().n,0);assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_events').get().n,events);
 r=await enqueue(ctx,r,lease.leaseToken);assert.equal(r.total,50);assert.equal(r.active_until,20);assert.deepEqual(r.candidates.map(row=>row.position),Array.from({length:50},(_,i)=>i));
 const replay=await enqueue(ctx,r,'lost-response-token');assert.equal(replay.total,50);assert.deepEqual(replay.candidates.map(row=>row.id),r.candidates.map(row=>row.id));
}));
test('failed final row-count check rolls back the guard event inside the transaction',()=>withScreeningDb(async ctx=>{
 let r=await hydrate(ctx,await search(ctx,await ready(ctx),[channel(1)]));const lease=await freeze(ctx,r),prepare=ctx.db.prepare;const n=ctx.sqlite.prepare('SELECT count(*) n FROM screening_events').get().n;
 ctx.db.prepare=sql=>{const st=prepare(sql);if(sql.startsWith('INSERT INTO screening_candidates'))st.run=async()=>({meta:{changes:0}});return st;};
 await reject(enqueue(ctx,r,lease.leaseToken),'CONFLICT');assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_candidates').get().n,0);assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_events').get().n,n);assert.equal((await read(ctx,r.id)).settings.discovery.phase,'enqueue');
}));
test('frozen queue prunes new DNC matches without backfill and uses contiguous positions',()=>withScreeningDb(async ctx=>{
 let r=await hydrate(ctx,await search(ctx,await ready(ctx,1,{targetCount:2}),[channel(1),channel(2),channel(3)]));const lease=await freeze(ctx,r);
 const c=await operate(ctx.db,ctx.admin,'creator.save',{name:'Blocked',platform:'YouTube',profile_url:'https://youtube.com/channel/'+channel(1)});
 await operate(ctx.db,ctx.admin,'creator.block',{id:c.id,version:1,reason:'No contact'});
 r=await enqueue(ctx,r,lease.leaseToken);assert.equal(r.total,1);assert.equal(r.candidates[0].channel_id,channel(2));assert.equal(r.candidates[0].position,0);assert.equal(r.manifest.discovery.skipped.at(-1).reason,'identity_changed_before_enqueue');
 assert.equal(r.manifest.discovery.skipped.at(-1).detail,'do_not_contact');assert.equal(r.manifest.discovery.statistics.skippedDoNotContact,1);assert.equal(r.manifest.discovery.statistics.notBackfilled,1);
}));
test('a DNC match added after snapshot read prevents the entire queue write',()=>withScreeningDb(async ctx=>{
 let r=await hydrate(ctx,await search(ctx,await ready(ctx),[channel(1)]));const lease=await freeze(ctx,r),batch=ctx.db.batch;let once=true;
 ctx.db.batch=async statements=>{if(once&&statements.length===5){once=false;const c=await operate(ctx.db,ctx.admin,'creator.save',{name:'New blocked identity',platform:'YouTube',profile_url:'https://youtube.com/channel/'+channel(1)});await operate(ctx.db,ctx.admin,'creator.block',{id:c.id,version:1,reason:'No contact'});}return batch(statements);};
 await reject(enqueue(ctx,r,lease.leaseToken),'CONFLICT');assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_candidates').get().n,0);
 r=await enqueue(ctx,r,lease.leaseToken);assert.equal(r.total,0);assert.equal(r.settings.discovery.phase,'empty');
}));
test('unrelated creator writes during enqueue do not cause false identity conflicts',()=>withScreeningDb(async ctx=>{
 let r=await hydrate(ctx,await search(ctx,await ready(ctx),[channel(1)]));const lease=await freeze(ctx,r),batch=ctx.db.batch;let once=true;
 ctx.db.batch=async statements=>{if(once&&statements.length===5){once=false;await operate(ctx.db,ctx.admin,'creator.save',{name:'Unrelated channel',platform:'YouTube',profile_url:'https://youtube.com/channel/'+channel(999)});}return batch(statements);};
 r=await enqueue(ctx,r,lease.leaseToken);
 assert.equal(r.total,1);assert.equal(r.candidates[0].channel_id,channel(1));
}));
test('permission loss during reservation or queue activation cannot commit operations or audits',()=>withScreeningDb(async ctx=>{
 let r=await ready(ctx),lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'}),batch=ctx.db.batch;let once=true;
 ctx.db.batch=async statements=>{if(once){once=false;ctx.sqlite.prepare("UPDATE crm_members SET role='viewer' WHERE id=?").run(ctx.actor.id);}return batch(statements);};
 await reject(store.reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId}),'CONFLICT');assert.equal((await read(ctx,r.id)).settings.discovery.attempts.length,0);
}));

test('queue activation rechecks project ownership and writes no candidate after transfer',()=>withScreeningDb(async ctx=>{
 const r=await hydrate(ctx,await search(ctx,await ready(ctx),[channel(1)])),lease=await freeze(ctx,r),batch=ctx.db.batch;let once=true;
 ctx.db.batch=async statements=>{if(once&&statements.length===5){once=false;ctx.sqlite.prepare('UPDATE crm_projects SET owner_id=? WHERE id=?').run(ctx.admin.id,ctx.project.id);}return batch(statements);};
 await reject(enqueue(ctx,r,lease.leaseToken),'CONFLICT');assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_candidates').get().n,0);
 assert.equal(ctx.sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='discovery' AND json_extract(summary_json,'$.action')='enqueued'").get().n,0);
}));
test('a search checkpoint failure retains its reservation without saving partial results',()=>withScreeningDb(async ctx=>{
 const r=await ready(ctx),lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});
 const a=await store.reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId});
 const prepare=ctx.db.prepare;let once=true;
 ctx.db.prepare=sql=>{const st=prepare(sql),run=st.run;st.run=async()=>{const result=await run.call(st);if(once&&sql.startsWith('INSERT INTO screening_events')){once=false;throw Error('checkpoint persistence failed');}return result;};return st;};
 await assert.rejects(store.finishSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,attemptId:a.attemptId,result:result([channel(1)])}),/persistence failed/);
 const after=await read(ctx,r.id);assert.equal(after.settings.discovery.attempts.length,1);assert.equal(after.settings.discovery.attempts[0].state,'reserved');assert.equal(after.manifest.discovery.searches.length,0);
 ctx.sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 await reject(store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:after.version,kind:'discover'}),'DISCOVERY_OUTCOME_UNKNOWN');
}));
test('next-batch model counter reset never resets the lifetime search budget',()=>withScreeningDb(async ctx=>{
 let r=await ready(ctx,5,{targetCount:25});
 for(let i=0;i<5;i++)r=await search(ctx,r,Array.from({length:5},(_,j)=>channel(i*5+j)));
 r=await hydrate(ctx,r);const frozen=await freeze(ctx,r);r=await enqueue(ctx,r,frozen.leaseToken);
 for(let i=0;i<20;i++){
  const lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version});
  r=await store.finishStep(ctx.db,ctx.actor,{runId:r.id,candidateId:lease.candidate.id,leaseToken:lease.leaseToken,next:{stage:'human'}});
 }
 r=await store.mutateRun(ctx.db,ctx.actor,{runId:r.id,version:r.version,change:{status:'batch_complete'}});
 r=await store.mutateRun(ctx.db,ctx.actor,{runId:r.id,version:r.version,change:{active_until:25,batch_calls:0,status:'running'}});
 assert.equal(r.active_until,25);assert.equal(r.batch_calls,0);assert.equal(r.settings.discovery.attempts.length,5);
}));
test('empty revisions retain the rubric and cannot accumulate plans without a new search',()=>withScreeningDb(async ctx=>{
 let r=await ready(ctx);r=await recover(ctx,r,'partial');const lease=await freeze(ctx,r);r=await enqueue(ctx,r,lease.leaseToken);
 await reject(store.confirmDiscovery(ctx.db,ctx.actor,{runId:r.id,version:r.version,rubric,searchPlan:searchPlan(1,' edit')}),'INVALID_STAGE');
 assert.equal((await read(ctx,r.id)).settings.discovery.revision,1);assert.equal(r.settings.discovery.attempts.length,0);
}));
test('expired discovery evidence cannot be reused to materialize a frozen queue',()=>withScreeningDb(async ctx=>{
 const r=await hydrate(ctx,await search(ctx,await ready(ctx),[channel(1)])),lease=await freeze(ctx,r);
 ctx.sqlite.prepare("UPDATE screening_runs SET manifest_json=json_set(manifest_json,'$.discovery.searches[0].fetchedAt','2000-01-01T00:00:00Z') WHERE id=?").run(r.id);
 await reject(enqueue(ctx,r,lease.leaseToken),'EVIDENCE_EXPIRED');assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM screening_candidates').get().n,0);
}));
test('expired discover planner uses the model recovery path and still permits manual fallback',()=>withScreeningDb(async ctx=>{
 let r=await store.createRun(ctx.db,ctx.actor,input(ctx));const lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'plan'});
 await store.reserveCall(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken});ctx.sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 await reject(store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:lease.run.version,kind:'plan'}),'MODEL_OUTCOME_UNKNOWN');
 r=await read(ctx,r.id);assert.equal(r.planner_calls,1);assert.equal(r.settings.discovery.attempts.length,0);
 r=await store.mutateRun(ctx.db,ctx.actor,{runId:r.id,version:r.version,change:{status:'needs_plan'}});
 r=await store.confirmDiscovery(ctx.db,ctx.actor,{runId:r.id,version:r.version,rubric,searchPlan:searchPlan()});assert.equal(r.status,'discovering');assert.equal(r.planner_calls,1);
}));
test('discovery mutations require an actual lease and a current recovery version',()=>withScreeningDb(async ctx=>{
 const r=await ready(ctx),lease=await store.claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});
 ctx.sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 for(const leaseToken of [undefined,null,''])await reject(store.reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken,queryId:lease.discoveryStep.queryId}),'CONFLICT');
 await reject(store.resolveDiscovery(ctx.db,ctx.actor,{runId:r.id,action:'resume'}),'INVALID_INPUT');
 assert.equal((await read(ctx,r.id)).settings.discovery.attempts.length,0);
}));
