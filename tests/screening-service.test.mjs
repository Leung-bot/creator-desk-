import test from 'node:test';
import assert from 'node:assert/strict';
import { operate } from '../lib/crm.mjs';
import { withScreeningDb } from './helpers/d1.mjs';
import { CONTRACT_LIMITS, POLICY, SEARCH_LANGUAGE_CODES, SEARCH_REGION_CODES } from '../lib/screening/contracts.mjs';
import { DISCOVERY_PROMPT_VERSION } from '../lib/screening/prompts.mjs';
const rubric={product:'Speaker',content_goal:'Outdoor tests',target_markets:[],target_languages:[],explicit_requirements:[],unknowns:[]};
const invoke=(db,a,action,input={},runtime={})=>operate(db,a,'screening.'+action,input,runtime);
test('screening status is safe and current membership gates configuration',()=>withScreeningDb(async({db,sqlite,actor,viewer,project})=>{
 const runtime={youtubeKey:'secret',modelKey:'secret',modelName:'model',fetcher:()=>{throw Error('network forbidden');}};
 assert.deepEqual(await invoke(db,viewer,'status',{},runtime),{youtubeConfigured:true,modelConfigured:true,modelName:'model',batchSize:20,discovery:{promptVersion:DISCOVERY_PROMPT_VERSION,maxSearchCalls:POLICY.maxSearchCalls,maxCandidates:POLICY.maxDiscoverCandidates,defaultTargetCount:POLICY.defaultDiscoverTarget,queryLimits:{maxChars:CONTRACT_LIMITS.searchQueryChars,minDays:CONTRACT_LIMITS.searchMinDays,maxDays:CONTRACT_LIMITS.searchMaxDays,defaultDays:CONTRACT_LIMITS.searchDefaultDays},languageCodes:SEARCH_LANGUAGE_CODES,regionCodes:SEARCH_REGION_CODES}});
 await assert.rejects(invoke(db,viewer,'create',{project_id:project.id,request_id:'viewer',input_text:'@test'},runtime),e=>e.code==='FORBIDDEN');
 sqlite.prepare('UPDATE crm_members SET active=0 WHERE id=?').run(actor.id);
 await assert.rejects(invoke(db,actor,'status',{},runtime),e=>e.code==='FORBIDDEN');
}));
test('live requires configuration and brief; demo is idempotent, synthetic, bounded and uses evidence rework',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 await assert.rejects(invoke(db,actor,'create',{project_id:project.id,request_id:'live',input_text:'@test'}),e=>e.code==='CONFIG_REQUIRED');
 const runtime={fetcher:()=>{throw Error('network forbidden');}};
 const input={project_id:project.id,request_id:'demo',input_text:'@realuser',mode:'demo'};
 let run=await invoke(db,actor,'create',input,runtime);
 assert.equal((await invoke(db,actor,'create',input,runtime)).id,run.id);
 assert.equal(run.total,3);assert.equal(run.manifest,undefined);assert.equal(run.lease_token,undefined);
 assert.equal(sqlite.prepare('SELECT brief FROM crm_projects WHERE id=?').get(project.id).brief,'Portable speaker for hiking');
 run=await invoke(db,actor,'plan',{run_id:run.id,version:run.version},runtime);
 assert.equal(run.status,'needs_confirmation');assert.equal(run.planner_calls,1);
 run=await invoke(db,actor,'plan',{run_id:run.id,version:run.version},runtime);assert.equal(run.planner_calls,1);
 run=await invoke(db,actor,'confirm_brief',{run_id:run.id,version:run.version,rubric},runtime);
 for(let i=0;i<30&&run.status==='running';i++) run=await invoke(db,actor,'advance',{run_id:run.id,version:run.version},runtime);
 assert.equal(run.status,'complete');assert.ok(run.candidates.every(c=>c.stage==='human'));
 assert.equal(run.candidates[0].body.initialSnapshot.videos.length,10);
 assert.equal(run.candidates[0].body.videos.length,20);assert.equal(run.candidates[0].rework,1);
 assert.equal(run.usage.complete,false);assert.ok(run.usage.unknown_model_events>0);
 const c=run.candidates[0];await invoke(db,actor,'decide',{run_id:run.id,version:run.version,candidate_id:c.id,candidate_version:c.version,decision:'hold',note:'Need audience data'},runtime);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM crm_creators').get().n,0);
}));
function provider(sequence=[]){
 let calls=0;const inputs=[];let quota=false;
 const channel='UC'+'X'.repeat(22);
 const fetcher=async(raw,options)=>{
  const url=new URL(raw);
  if(url.hostname==='api.deepseek.com'){
   calls++;inputs.push(JSON.parse(options.body));const next=sequence.shift();
   if(next instanceof Error)throw next;if(next===429)return Response.json({}, {status:429});
   const output=next??rubric;
   return Response.json({model:'provider-echo-do-not-store',usage:{prompt_tokens:11,completion_tokens:7,total_tokens:18},choices:[{message:{role:'assistant',content:JSON.stringify(output),reasoning_content:'SECRET_REASONING'}}]});
  }
  assert.equal(url.hostname,'www.googleapis.com');assert.ok(['channels','videos','playlistItems'].includes(url.pathname.split('/').at(-1)));
  if(quota)return Response.json({error:{errors:[{reason:'quotaExceeded'}]}},{status:403});
  if(url.pathname.endsWith('channels'))return Response.json({items:[{id:channel,snippet:{title:'Outdoor speaker reviews',description:'<script>SECRET_HTML</script>'},statistics:{subscriberCount:'900'},contentDetails:{relatedPlaylists:{uploads:'playlist'}}}]});
  if(url.pathname.endsWith('playlistItems'))return Response.json({items:Array.from({length:Number(url.searchParams.get('maxResults'))},(_,i)=>({contentDetails:{videoId:'v'+String(i).padStart(10,'0')}}))});
  return Response.json({items:url.searchParams.get('id').split(',').map(id=>({id,snippet:{channelId:channel,title:'Outdoor speaker video '+id,description:'A portable speaker tested outdoors.'},statistics:{viewCount:'100'},contentDetails:{duration:'PT5M'}}))});
 };
 return {runtime:{youtubeKey:'YT_SECRET',modelKey:'MODEL_SECRET',modelName:'configured-model',fetcher},inputs,get calls(){return calls;},quota(){quota=true;}};
}
async function live(ctx,p,input='@first'){
 return invoke(ctx.db,ctx.actor,'create',{project_id:ctx.project.id,request_id:crypto.randomUUID(),input_text:input},p.runtime);
}
async function confirm(ctx,p,run){return invoke(ctx.db,ctx.actor,'confirm_brief',{run_id:run.id,version:run.version,rubric},p.runtime);}
async function step(ctx,p,run,extra={}){return invoke(ctx.db,ctx.actor,'advance',{run_id:run.id,version:run.version,...extra},p.runtime);}
test('live plan uses only brief, known schema failures stop at two, manual criteria still work',()=>withScreeningDb(async ctx=>{
 const p=provider([{wrong:'SECRET_RAW'},{wrong:'SECRET_RAW'}]);let r=await live(ctx,p);
 for(let i=0;i<2;i++){r=await invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version},p.runtime);assert.equal(r.settings.plan_error,'MODEL_SCHEMA');}
 await assert.rejects(invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version},p.runtime),e=>e.code==='PLANNER_LIMIT');
 assert.equal(p.calls,2);assert.deepEqual(JSON.parse(p.inputs[0].messages[1].content),{brief:'Portable speaker for hiking'});
 r=await confirm(ctx,p,r);assert.equal(r.status,'running');
 assert.equal((await invoke(ctx.db,ctx.actor,'create',{project_id:ctx.project.id,request_id:r.request_id,input_text:'@first'},p.runtime)).id,r.id);
 assert.ok(!JSON.stringify(r).includes('SECRET_RAW'));assert.ok(!JSON.stringify(r).includes('SECRET_REASONING'));
}));
test('unknown paid plan requires explicit confirmation across resume and never silently replays',()=>withScreeningDb(async ctx=>{
 const p=provider([Error('MODEL_SECRET'),rubric]);let r=await live(ctx,p);
 r=await invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version},p.runtime);assert.equal(r.status,'paused');assert.equal(r.usage.unreturned_calls,1);
 r=await invoke(ctx.db,ctx.actor,'resume',{run_id:r.id,version:r.version},p.runtime);
 await assert.rejects(invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version},p.runtime),e=>e.code==='MODEL_OUTCOME_UNKNOWN');assert.equal(p.calls,1);
 r=await invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version,confirm_unknown:true},p.runtime);assert.equal(r.status,'needs_confirmation');assert.equal(p.calls,2);
}));
test('citation and schema failures allow one persisted redo, never accept bad assessment',()=>withScreeningDb(async ctx=>{
 const p=provider([{notes:[],missing:[]},{verdict:'priority',reason:'Unsupported',evidence:[{source_id:'no-source',quote:'nonexistent quotation'}],missing:[]},{verdict:'consider',reason:'Needs human',evidence:[],missing:[]},{action:'ready_for_human',reason:'Review complete',requests:[],evidence:[]}]);
 let r=await confirm(ctx,p,await live(ctx,p));r=await step(ctx,p,r);r=await step(ctx,p,r);r=await step(ctx,p,r);
 assert.equal(r.candidates[0].stage,'analyze');assert.equal(r.candidates[0].body.assessment,undefined);assert.equal(r.candidates[0].body.schemaRetries.analyze,1);
 r=await step(ctx,p,r);assert.equal(r.candidates[0].stage,'review');
 for(const key of ['failedStage','errorCode','error','requiresConfirmation','retryable'])assert.equal(Object.hasOwn(r.candidates[0].body,key),false);
 assert.equal(r.candidates[0].body.schemaRetries.analyze,1);
 assert.ok(r.events.some(e=>e.summary.code==='CITATION_INVALID'));
 r=await step(ctx,p,r);assert.equal(r.candidates[0].stage,'human');
 assert.equal(r.reserved_calls,4);assert.equal(r.usage.total_tokens,72);assert.equal(r.usage.complete,true);
 const q=provider([{unexpected:true},{unexpected:true}]);let s=await confirm(ctx,q,await live(ctx,q));s=await step(ctx,q,s);s=await step(ctx,q,s);s=await step(ctx,q,s);
 assert.equal(s.candidates[0].stage,'failed');assert.equal(s.candidates[0].body.retryable,false);
 await assert.rejects(invoke(ctx.db,ctx.actor,'retry',{run_id:s.id,version:s.version,candidate_id:s.candidates[0].id,candidate_version:s.candidates[0].version},q.runtime),e=>e.code==='INVALID_STAGE');
}));
test('unknown stage needs confirmed retry; quota pauses, budgets and counters persist',()=>withScreeningDb(async ctx=>{
 const p=provider([Error('SECRET'),{notes:[],missing:[]}]);let r=await confirm(ctx,p,await live(ctx,p));r=await step(ctx,p,r);r=await step(ctx,p,r);
 const c=r.candidates[0];assert.equal(c.stage,'unknown_outcome');r=await step(ctx,p,r);assert.equal(r.status,'paused');assert.equal(p.calls,1);
 const input={run_id:r.id,version:r.version,candidate_id:c.id,candidate_version:c.version};
 await assert.rejects(invoke(ctx.db,ctx.actor,'retry',input,p.runtime),e=>e.code==='MODEL_OUTCOME_UNKNOWN');
 r=await invoke(ctx.db,ctx.actor,'retry',{...input,confirm_unknown:true},p.runtime);assert.equal(r.status,'paused');
 assert.equal(r.candidates[0].body.failedStage,'research');
 r=await invoke(ctx.db,ctx.actor,'resume',{run_id:r.id,version:r.version},p.runtime);r=await step(ctx,p,r);assert.equal(p.calls,2);assert.equal(r.reserved_calls,2);
 assert.equal(Object.hasOwn(r.candidates[0].body,'failedStage'),false);
 const q=provider();q.quota();let s=await confirm(ctx,q,await live(ctx,q));s=await step(ctx,q,s);assert.equal(s.status,'paused');assert.equal(s.candidates[0].body.errorCode,'YOUTUBE_QUOTA');assert.equal(q.calls,0);
}));
test('ownership, blank briefs and malicious references consume no provider calls',()=>withScreeningDb(async ctx=>{
 const p=provider();let r=await live(ctx,p);const {db,actor,admin,project,sqlite}=ctx;
 await invoke(db,admin,'get',{run_id:r.id},p.runtime);
 sqlite.prepare('UPDATE crm_projects SET owner_id=? WHERE id=?').run(admin.id,project.id);
 await assert.rejects(invoke(db,actor,'plan',{run_id:r.id,version:r.version},p.runtime),e=>e.code==='FORBIDDEN');
 sqlite.prepare('UPDATE crm_projects SET owner_id=?,brief=? WHERE id=?').run(actor.id,'  ',project.id);
 await assert.rejects(live(ctx,p),e=>e.code==='INVALID_INPUT'&&e.message==='请先填写产品和希望获得的内容');
 sqlite.prepare('UPDATE crm_projects SET brief=? WHERE id=?').run('valid',project.id);
 await assert.rejects(live(ctx,p,'https://evil.example/steal'),e=>e.code==='INVALID_INPUT');assert.equal(p.calls,0);
}));
test('20-row boundary, canonical duplicates, pause/resume and next batch retain budgets',()=>withScreeningDb(async ctx=>{
 const p=provider();let r=await confirm(ctx,p,await live(ctx,p,Array.from({length:21},(_,i)=>'@handle'+i).join('\n')));
 // First resolves to a canonical channel. Remaining aliases deduplicate at collect.
 r=await step(ctx,p,r);ctx.sqlite.prepare("UPDATE screening_candidates SET stage='human' WHERE id=?").run(r.candidates[0].id);
 for(let i=1;i<20;i++)r=await step(ctx,p,r);
 assert.equal(r.counts.duplicate,19);assert.equal(r.candidates[20].stage,'collect');
 r=await invoke(ctx.db,ctx.actor,'pause',{run_id:r.id,version:r.version},p.runtime);
 await assert.rejects(invoke(ctx.db,ctx.actor,'next_batch',{run_id:r.id,version:r.version},p.runtime),e=>e.code==='INVALID_STAGE');
 r=await invoke(ctx.db,ctx.actor,'resume',{run_id:r.id,version:r.version},p.runtime);r=await step(ctx,p,r);assert.equal(r.status,'batch_complete');
 ctx.sqlite.prepare('UPDATE screening_runs SET reserved_calls=7,planner_calls=1,batch_calls=7 WHERE id=?').run(r.id);
 r=await invoke(ctx.db,ctx.actor,'next_batch',{run_id:r.id,version:r.version},p.runtime);assert.equal(r.active_until,21);assert.equal(r.batch_calls,0);assert.equal(r.reserved_calls,7);assert.equal(r.planner_calls,1);
 r=await step(ctx,p,r);assert.equal(r.counts.duplicate,20);
}));
test('live reviewer feedback reaches researcher and expanded facts reach next analyst',()=>withScreeningDb(async ctx=>{
 const tool={id:'expanded',type:'function',function:{name:'recent_uploads',arguments:'{"count":20}'}};
 const research={notes:['Initial sample'],missing:[]},assessment={verdict:'consider',reason:'Needs verification',evidence:[],missing:[]};
 const p=provider([research,assessment,{action:'request_evidence',reason:'Need recent 20 uploads',requests:['Expand sample'],evidence:[]},research,assessment,{action:'ready_for_human',reason:'Expanded sample reviewed',requests:[],evidence:[]}]);
 // Inject the provider tool envelope once, retaining all ordinary YouTube adapter traffic.
 const original=p.runtime.fetcher;let researches=0;
 p.runtime.fetcher=async(url,options)=>{
  if(String(url).includes('deepseek')){
   const request=JSON.parse(options.body),data=JSON.parse(request.messages[1].content);
   if(request.messages[0].content.includes('Return JSON with notes')&&data.review_feedback&&++researches===1)return Response.json({choices:[{message:{role:'assistant',content:null,tool_calls:[tool]}}]});
  }
  return original(url,options);
 };
 let r=await confirm(ctx,p,await live(ctx,p));for(let i=0;i<8;i++)r=await step(ctx,p,r);
 assert.equal(r.candidates[0].stage,'human');assert.equal(r.candidates[0].rework,1);
 assert.equal(r.candidates[0].body.review.action,'ready_for_human');
 const returnEvent=r.events.find(e=>e.kind==='step'&&e.summary.action==='request_evidence');assert.ok(returnEvent);assert.equal(returnEvent.role,'reviewer');assert.equal(returnEvent.summary.reason,'Need recent 20 uploads');assert.equal(returnEvent.summary.summary,'Expand sample');
 assert.ok(r.events.some(e=>e.kind==='step'&&e.role==='analyst'&&e.summary.action==='consider'));
 const secondAnalyst=p.inputs.filter(i=>i.messages[0].content.includes('Return JSON with verdict'))[1];
 const data=JSON.parse(secondAnalyst.messages[1].content);assert.equal(data.facts.sample.length,20);assert.equal(data.sources.length,22);assert.equal(data.review_feedback.reason,'Need recent 20 uploads');
 const secondResearch=p.inputs.find(i=>i.messages.some(m=>m.role==='tool'));assert.ok(secondResearch);assert.equal(JSON.parse(secondResearch.messages.at(-1).content).video_count,20);
 assert.ok(r.events.some(e=>e.summary.model==='provider-echo-do-not-store'));
 assert.equal(r.settings.model_name,'configured-model');
 // Candidate-specific traces are still available after the run feed rolls past 100.
 const c=r.candidates[0];for(let i=0;i<110;i++)ctx.sqlite.prepare('INSERT INTO screening_events(id,run_id,actor_id,kind,summary_json,created_at) VALUES (?,?,?,?,?,?)').run('padding'+i,r.id,ctx.actor.id,'checkpoint','{}','2099-01-01');
 r=await invoke(ctx.db,ctx.actor,'get',{run_id:r.id,candidate_id:c.id,offset:0,limit:1});assert.equal(r.events.length,100);assert.ok(r.candidateEvents.some(e=>e.kind==='tool'));assert.equal(r.candidates.length,1);
}));
test('expired paid planner lease is not replayed and manual rubric works after recovery',()=>withScreeningDb(async ctx=>{
 const p=provider();let r=await live(ctx,p);
 const {claimStep,reserveCall}=await import('../lib/screening/store.mjs');
 const lease=await claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'plan'});await reserveCall(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken});
 ctx.sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 r=await invoke(ctx.db,ctx.actor,'get',{run_id:r.id});await assert.rejects(invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version},p.runtime),e=>e.code==='MODEL_OUTCOME_UNKNOWN');
 r=await invoke(ctx.db,ctx.actor,'get',{run_id:r.id});assert.equal(r.status,'paused');assert.equal(r.settings.plan_error,'MODEL_OUTCOME_UNKNOWN');assert.equal(p.calls,0);r=await confirm(ctx,p,r);assert.equal(r.status,'running');
}));
test('budget boundary hands evidence to human and model throttling pauses without resetting calls',()=>withScreeningDb(async ctx=>{
 const p=provider([429]);let r=await confirm(ctx,p,await live(ctx,p));r=await step(ctx,p,r);r=await step(ctx,p,r);assert.equal(r.status,'paused');assert.equal(r.candidates[0].body.errorCode,'MODEL_RATE_LIMIT');assert.equal(r.reserved_calls,1);
 const q=provider();let s=await confirm(ctx,q,await live(ctx,q));s=await step(ctx,q,s);ctx.sqlite.prepare('UPDATE screening_runs SET batch_calls=242,reserved_calls=242 WHERE id=?').run(s.id);s=await step(ctx,q,s);assert.equal(s.status,'paused');assert.equal(s.candidates[0].stage,'human');assert.equal(s.candidates[0].body.errorCode,'BATCH_BUDGET');assert.equal(q.calls,0);assert.equal(s.reserved_calls,242);
}));
test('confirmed rubric is immutable and stale versions cannot start a paid step',()=>withScreeningDb(async ctx=>{
 const p=provider();let r=await live(ctx,p),old=r.version;r=await confirm(ctx,p,r);
 assert.equal((await confirm(ctx,p,r)).id,r.id);
 await assert.rejects(invoke(ctx.db,ctx.actor,'confirm_brief',{run_id:r.id,version:r.version,rubric:{...rubric,product:'Different'}},p.runtime),e=>e.code==='RUBRIC_CONFIRMED');
 await assert.rejects(invoke(ctx.db,ctx.actor,'advance',{run_id:r.id,version:old},p.runtime),e=>e.code==='CONFLICT');assert.equal(p.calls,0);
 ctx.sqlite.prepare('UPDATE crm_projects SET brief=? WHERE id=?').run('',ctx.project.id);
 assert.equal((await invoke(ctx.db,ctx.actor,'create',{project_id:ctx.project.id,request_id:r.request_id,input_text:'@first'},p.runtime)).id,r.id);
}));
test('demo uses a fixed fictitious brief even on an empty project',()=>withScreeningDb(async ctx=>{
 ctx.sqlite.prepare('UPDATE crm_projects SET brief=? WHERE id=?').run('',ctx.project.id);
 const r=await invoke(ctx.db,ctx.actor,'create',{project_id:ctx.project.id,request_id:'empty-demo',mode:'demo',input_text:'https://real.example/channel',brief_override:'Real confidential product'});
 assert.ok(r.brief.includes('虚构'));assert.ok(!JSON.stringify(r).includes('Real confidential product'));assert.equal(r.total,3);
 assert.equal(ctx.sqlite.prepare('SELECT brief FROM crm_projects WHERE id=?').get(ctx.project.id).brief,'');
}));
for(const failure of ['timeout','schema','budget'])test('expanded known evidence survives subsequent '+failure,()=>withScreeningDb(async ctx=>{
 const p=provider();const original=p.runtime.fetcher;let rounds=0;
 p.runtime.fetcher=async(url,options)=>{
  if(String(url).includes('deepseek')){
   if(++rounds===1)return Response.json({choices:[{message:{role:'assistant',content:null,tool_calls:[{id:'expand',type:'function',function:{name:'recent_uploads',arguments:'{"count":20}'}}]}}]});
   if(failure==='timeout')throw Error('timeout');
   return Response.json({choices:[{message:{role:'assistant',content:'{"bad":"schema"}'}}]});
  }
  const response=await original(url,options);
  if(failure==='budget'&&new URL(url).pathname.endsWith('/videos'))ctx.sqlite.prepare('UPDATE screening_runs SET batch_calls=242 WHERE id=(SELECT run_id FROM screening_candidates WHERE stage=?)').run('research');
  return response;
 };
 let r=await confirm(ctx,p,await live(ctx,p));r=await step(ctx,p,r);const initial=r.candidates[0].body.initialSnapshot;
 r=await step(ctx,p,r);const c=r.candidates[0];assert.equal(c.body.videos.length,20);assert.equal(c.body.evidence.docs.length,22);assert.deepEqual(c.body.initialSnapshot,initial);assert.equal(c.body.initialSnapshot.videos.length,10);
 assert.equal(c.stage,failure==='timeout'?'unknown_outcome':failure==='budget'?'human':'research');
}));
test('acquisition IDs are unique across same-channel runs and remain fixed after expansion',()=>withScreeningDb(async ctx=>{
 const p=provider([{notes:[],missing:[]}]);let a=await confirm(ctx,p,await live(ctx,p)),b=await confirm(ctx,p,await live(ctx,p));a=await step(ctx,p,a);b=await step(ctx,p,b);
 assert.notEqual(a.candidates[0].body.initialSnapshot.id,a.candidates[0].channel_id);assert.notEqual(a.candidates[0].body.initialSnapshot.id,b.candidates[0].body.initialSnapshot.id);
 const id=a.candidates[0].body.initialSnapshot.id;a=await step(ctx,p,a);assert.equal(a.candidates[0].body.id,id);assert.equal(a.candidates[0].body.initialSnapshot.id,id);
}));
test('documented hold and reject decisions record human choices without CRM writes',()=>withScreeningDb(async ctx=>{
 const p=provider();let r=await confirm(ctx,p,await live(ctx,p));r=await step(ctx,p,r);ctx.sqlite.prepare("UPDATE screening_candidates SET stage='human' WHERE id=?").run(r.candidates[0].id);
 for(const decision of ['hold','reject']){
  r=await invoke(ctx.db,ctx.actor,'get',{run_id:r.id});const c=r.candidates[0];r=await invoke(ctx.db,ctx.actor,'decide',{run_id:r.id,version:r.version,candidate_id:c.id,candidate_version:c.version,decision,note:'Human review'});assert.equal(r.candidates[0].body.humanDecision.action,decision);
 }
 assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM crm_creators').get().n,0);
}));
test('model provenance retains safe version and rejects provider key echoes or arbitrary text',()=>withScreeningDb(async ctx=>{
 for(const reported of ['deepseek-v3.2-20261101','version-MODEL_SECRET-leak','YT_SECRET','provider message <script>']){
  const p=provider();p.runtime.modelKey=' MODEL_SECRET ';const original=p.runtime.fetcher;p.runtime.fetcher=async(url,options)=>{const response=await original(url,options);if(!String(url).includes('deepseek'))return response;const body=await response.json();body.model=reported;return Response.json(body);};
  let r=await live(ctx,p);r=await invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version},p.runtime);const e=r.events.find(e=>e.kind==='model');
  assert.equal(e.summary.model,reported==='deepseek-v3.2-20261101'?reported:'configured-model');assert.equal(r.settings.model_name,'configured-model');
  if(reported!=='deepseek-v3.2-20261101')assert.equal(e.summary.reason,'reported_model_unavailable');assert.ok(!JSON.stringify(r).includes('MODEL_SECRET'));assert.ok(!JSON.stringify(r).includes('YT_SECRET'));assert.ok(!JSON.stringify(r).includes('<script>'));
 }
}));
test('demo offers distinct operational reasons with exact citations',()=>withScreeningDb(async ctx=>{
 let r=await invoke(ctx.db,ctx.actor,'create',{project_id:ctx.project.id,request_id:'quoted-demo',mode:'demo'});r=await confirm(ctx,{},r);
 for(let i=0;i<30&&r.status==='running';i++)r=await step(ctx,{},r);
 assert.equal(new Set(r.candidates.map(c=>c.body.assessment.reason)).size,3);
 for(const c of r.candidates){assert.ok(c.body.assessment.evidence.length);for(const citation of c.body.assessment.evidence)assert.ok(c.body.evidence.docs.find(d=>d.id===citation.source_id).text.includes(citation.quote));assert.ok(c.body.assessment.reason.includes('脚本'));}
}));

test('review revision audit survives final review and bounds validated summary text',()=>withScreeningDb(async ctx=>{
 const assessment={verdict:'consider',reason:'Assessment reason',evidence:[],missing:[]};
 const p=provider([{notes:[],missing:[]},assessment,{action:'revise_assessment',reason:'R'.repeat(600),requests:['Q'.repeat(300),'Second request'],evidence:[]},assessment,{action:'ready_for_human',reason:'Final review',requests:[],evidence:[]}]);
 let r=await confirm(ctx,p,await live(ctx,p));for(let i=0;i<6;i++)r=await step(ctx,p,r);
 assert.equal(r.candidates[0].body.review.action,'ready_for_human');const e=r.events.find(e=>e.summary.action==='revise_assessment');assert.ok(e);assert.equal(e.role,'reviewer');assert.equal(e.summary.reason,'R'.repeat(300));assert.equal(e.summary.summary,'Q'.repeat(300));assert.equal(e.summary.count,10);
}));

test('exact confirmation of a legacy rubric preserves its whitespace snapshot without calls or writes',()=>withScreeningDb(async ctx=>{
 const p=provider();let r=await confirm(ctx,p,await live(ctx,p));
 const legacy={...r.rubric,product:' Legacy product ',target_markets:[' US '],unknowns:[' Budget ']};
 const serialized=JSON.stringify(legacy);
 ctx.sqlite.prepare("UPDATE screening_runs SET rubric_json=?,settings_json=json_set(settings_json,'$.prompt_version','screening-v2') WHERE id=?").run(serialized,r.id);
 r=await invoke(ctx.db,ctx.actor,'get',{run_id:r.id});
 const again=await invoke(ctx.db,ctx.actor,'confirm_brief',{run_id:r.id,version:r.version,rubric:r.rubric},p.runtime);
 assert.deepEqual(again.rubric,legacy);assert.equal(again.version,r.version);assert.equal(p.calls,0);
 assert.equal(ctx.sqlite.prepare('SELECT rubric_json FROM screening_runs WHERE id=?').get(r.id).rubric_json,serialized);
 await assert.rejects(invoke(ctx.db,ctx.actor,'confirm_brief',{run_id:r.id,version:r.version,rubric:{...legacy,product:'Changed'}},p.runtime),e=>e.code==='RUBRIC_CONFIRMED');
}));

function truncatedProvider(sequence, every=false){
 const p=provider(sequence),fetcher=p.runtime.fetcher;let generations=0;
 p.runtime.fetcher=async(url,options)=>{
  const response=await fetcher(url,options);
  if(new URL(url).hostname!=='api.deepseek.com')return response;
  const payload=await response.json();
  if(every||generations===0){payload.choices[0].finish_reason='length';payload.choices[0].message={role:'assistant',content:null,tool_calls:[{id:'partial',type:'function',function:{name:'recent_uploads',arguments:'{"count":20}'}}]};}
  generations++;return Response.json(payload);
 };
 return p;
}

test('candidate truncation retains known usage, never expands tools, and recovers once',()=>withScreeningDb(async ctx=>{
 const p=truncatedProvider([{notes:['Ignored'],missing:[]},{notes:['Confirmed'],missing:[]}]);
 let r=await confirm(ctx,p,await live(ctx,p));r=await step(ctx,p,r);r=await step(ctx,p,r);
 assert.equal(p.calls,1);assert.equal(r.reserved_calls,1);assert.equal(r.candidates[0].stage,'research');
 assert.equal(r.candidates[0].body.research,undefined);assert.equal(r.candidates[0].body.videos.length,10);assert.equal(r.candidates[0].body.initialSnapshot.videos.length,10);
 assert.equal(r.candidates[0].body.errorCode,'MODEL_OUTPUT_TRUNCATED');assert.equal(r.usage.known_model_events,1);assert.equal(r.usage.unreturned_calls,0);assert.equal(r.usage.total_tokens,18);assert.equal(r.usage.complete,true);
 assert.equal(r.events.find(e=>e.kind==='model').summary.finishReason,'length');
 r=await step(ctx,p,r);assert.equal(p.calls,2);assert.equal(r.candidates[0].stage,'analyze');assert.deepEqual(r.candidates[0].body.research.notes,['Confirmed']);
 assert.equal(r.candidates[0].body.schemaRetries.research,1);assert.equal(Object.hasOwn(r.candidates[0].body,'failedStage'),false);assert.equal(r.usage.total_tokens,36);
 assert.ok(!JSON.stringify(r).includes('SECRET_REASONING'));
}));

test('two candidate truncations exhaust the shared retry without replay or a fabricated result',()=>withScreeningDb(async ctx=>{
 const p=truncatedProvider([rubric,rubric],true);let r=await confirm(ctx,p,await live(ctx,p));
 for(let i=0;i<3;i++)r=await step(ctx,p,r);
 const c=r.candidates[0];assert.equal(c.stage,'failed');assert.equal(c.body.retryable,false);assert.equal(c.body.schemaRetries.research,2);assert.equal(c.body.research,undefined);
 await assert.rejects(invoke(ctx.db,ctx.actor,'retry',{run_id:r.id,version:r.version,candidate_id:c.id,candidate_version:c.version},p.runtime),e=>e.code==='INVALID_STAGE');
 assert.equal(p.calls,2);assert.equal(r.reserved_calls,2);assert.equal(r.usage.total_tokens,36);assert.equal(r.usage.complete,true);
}));

test('planner truncations keep usage and stop at the existing two-call limit',()=>withScreeningDb(async ctx=>{
 const p=truncatedProvider([rubric,rubric],true);let r=await live(ctx,p);
 for(let i=1;i<=2;i++){
  r=await invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version},p.runtime);
  assert.equal(r.settings.plan_error,'MODEL_OUTPUT_TRUNCATED');assert.equal(r.planner_calls,i);assert.equal(r.rubric,null);assert.equal(r.usage.total_tokens,18*i);assert.equal(r.usage.complete,true);
 }
 await assert.rejects(invoke(ctx.db,ctx.actor,'plan',{run_id:r.id,version:r.version},p.runtime),e=>e.code==='PLANNER_LIMIT');assert.equal(p.calls,2);
}));

test('configuration rejects whitespace and model authentication stays a safe task error',()=>withScreeningDb(async ctx=>{
 const p=provider();
 const status=await invoke(ctx.db,ctx.actor,'status',{}, {...p.runtime,youtubeKey:' ',modelKey:' ',modelName:' '});
 assert.equal(status.youtubeConfigured,false);assert.equal(status.modelConfigured,false);
 await assert.rejects(live(ctx,{runtime:{...p.runtime,modelKey:' '}}),e=>e.code==='CONFIG_REQUIRED');assert.equal(p.calls,0);
 const fetcher=p.runtime.fetcher,diagnostics=[];p.runtime.diagnose=x=>diagnostics.push(x);
 p.runtime.fetcher=async(url,options)=>{const response=await fetcher(url,options);return new URL(url).hostname==='api.deepseek.com'?Response.json({error:'MODEL_SECRET raw-provider-data'},{status:403}):response;};
 let r=await confirm(ctx,p,await live(ctx,p));r=await step(ctx,p,r);r=await step(ctx,p,r);
 assert.equal(r.candidates[0].stage,'failed');assert.equal(r.candidates[0].body.errorCode,'MODEL_AUTH_ERROR');assert.match(r.candidates[0].body.error,/我的 API/);
 assert.deepEqual(diagnostics,[{code:'MODEL_AUTH_ERROR',upstreamStatus:403}]);assert.ok(!JSON.stringify(r).includes('MODEL_SECRET'));
}));
