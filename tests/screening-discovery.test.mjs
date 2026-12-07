import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { operate, CrmError } from '../lib/crm.mjs';
import { ScreeningError, POLICY } from '../lib/screening/contracts.mjs';
import { IntegrationError } from '../lib/integrations/contracts.mjs';
import { DISCOVERY_PLANNER_PROMPT, DISCOVERY_PROMPT_VERSION, PROMPT_VERSION, ROLE_PROMPTS } from '../lib/screening/prompts.mjs';
import { withScreeningDb } from './helpers/d1.mjs';

// Real HTTP/CRM/service/store/adapters, with an injected synthetic connection runtime.
const handlerSource=stripTypeScriptTypes(readFileSync(new URL('../app/api/crm/route.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replaceAll('export const ','const ')+'\nglobalThis.handle=handle;';
const rubric={product:'Portable speaker',content_goal:'户外产品评测',target_markets:[],target_languages:[],explicit_requirements:[],unknowns:['受众地区']};
const plan=(n=2,suffix='')=>({queries:Array.from({length:n},(_,i)=>({q:`outdoor speaker review ${i}${suffix}`,publishedDays:180})),rationale:'从户外使用场景寻找产品评测内容。'});
const channel=n=>'UC'+String(n).padStart(22,'0');
const video=n=>String(n).padStart(11,'0');
const gate=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
function provider(options={}){
 const queries=options.searches??[[1,2],[1,3]],models=[...(options.models??[])],summaries=[...(options.summaries??[])],fullReads=[...(options.fullReads??[])],uploads=new Map(),seenSummaryIds=new Set(),calls=[];
 let searchIndex=0,summaryIndex=0,modelIndex=0;
 const fetcher=async(raw,init)=>{
  const url=new URL(raw),endpoint=url.pathname.split('/').at(-1);calls.push({endpoint,q:url.searchParams.get('q')});
  if(url.hostname==='api.deepseek.com'){
   modelIndex++;const input=JSON.parse(init.body),system=input.messages[0].content,user=JSON.parse(input.messages[1].content);
   options.inspectModel?.({system,user});
   let output=models.length?models.shift():system.includes(DISCOVERY_PLANNER_PROMPT)?{rubric:{...rubric,hard_filters:{}},searchPlan:plan()}:system.includes(ROLE_PROMPTS.researcher)?{notes:['公开内容包括户外音箱评测。'],missing:['受众地区']}:system.includes(ROLE_PROMPTS.analyst)?{verdict:'consider',reason:'公开内容与产品评测目标相关，受众地区需要进一步核实。',evidence:user.sources?.length?[{source_id:user.sources[0].id,quote:user.sources[0].text.slice(0,40)}]:[],missing:['受众地区']}:{action:'ready_for_human',reason:'交由人工确认合作意向。',requests:[],evidence:[]};
   if(output instanceof Error)throw output;
   if(output===429)return Response.json({}, {status:429});
   return Response.json({model:'synthetic-model',usage:{prompt_tokens:12,completion_tokens:8,total_tokens:20},choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(output),reasoning_content:'PRIVATE_REASONING_DO_NOT_RETURN'}}]});
  }
  assert.equal(url.hostname,'www.googleapis.com');
  if(endpoint==='search'){
   const index=searchIndex++,entry=queries[index]??[];
   options.onSearch?.(index);
   const value=typeof entry==='function'?await entry():entry;
   if(value instanceof Error)throw value;
   if(value==='quota')return Response.json({error:{errors:[{reason:'quotaExceeded'}]}},{status:403});
   return Response.json({nextPageToken:'NEVER_FOLLOW',items:value.map((n,i)=>({id:{kind:'youtube#video',videoId:video(n*100+i)},snippet:{channelId:channel(n),title:'PRIVATE_RAW_SEARCH_TITLE',publishedAt:'2026-11-01T00:00:00Z'}}))});
  }
  if(endpoint==='channels'){
   const reqIds=url.searchParams.get('id').split(',');
   const full=reqIds.length===1&&seenSummaryIds.has(reqIds[0]);
   if(full){const state=fullReads.shift();if(state==='quota')return Response.json({error:{errors:[{reason:'quotaExceeded'}]}},{status:403});if(state==='missing')return Response.json({items:[]});}
   if(!full){const status=summaries[summaryIndex++];if(status==='quota')return Response.json({error:{errors:[{reason:'quotaExceeded'}]}},{status:403});for(const id of reqIds)seenSummaryIds.add(id);}
   return Response.json({items:reqIds.map(id=>{const data=options.channel?.(Number(id.slice(2))) || {};return {id,snippet:{title:'Synthetic outdoor review channel',description:'Outdoor speaker reviews with battery and sound tests.',customUrl:'@creator-'+Number(id.slice(2)),country:data.country===undefined?'US':data.country},statistics:{subscriberCount:String(data.subscribers??120000),hiddenSubscriberCount:data.hidden===true},contentDetails:{relatedPlaylists:{uploads:'UU'+id.slice(2)}}};})});
  }
  if(endpoint==='playlistItems'){
   const id='UC'+url.searchParams.get('playlistId').slice(2),n=Number(id.slice(2));
   return Response.json({items:Array.from({length:Number(url.searchParams.get('maxResults'))},(_,i)=>{const idVideo=video(n*1000+i);uploads.set(idVideo,id);return {contentDetails:{videoId:idVideo}};})});
  }
  assert.equal(endpoint,'videos');
  return Response.json({items:url.searchParams.get('id').split(',').map(id=>({id,snippet:{channelId:uploads.get(id),title:'Outdoor speaker battery test',description:'Synthetic public product review evidence.',publishedAt:'2026-11-01T00:00:00Z'},statistics:{viewCount:options.views?options.views(Number(uploads.get(id).slice(2)),Number(id)%1000):'15000'},contentDetails:{duration:'PT8M'}}))});
 };
 return {runtime:{youtubeKey:'TEST_YT_SECRET',modelKey:'TEST_MODEL_SECRET',modelName:'synthetic-model',fetcher},calls,get searchCalls(){return searchIndex;},get summaryCalls(){return summaryIndex;},get modelCalls(){return modelIndex;}};
}
async function request(ctx,p,action,input={},actor=ctx.actor){
 const scope={env:{DB:ctx.db},hosting:{project_id:'isolated-discovery-test'},createConnectionRuntime:()=>p.runtime,IntegrationError,getChatGPTUser:async()=>({userId:actor.id}),authenticate:async()=>actor,operate,CrmError,ScreeningError,logOperationalError:()=>{},Response,URL,fetch:p.runtime.fetcher,console:{error(){}}};
 vm.runInNewContext(handlerSource,scope);
 const read=['get','status','list'].includes(action),url=new URL('https://desk.example/api/crm');let req;
 if(read){url.searchParams.set('action','screening.'+action);for(const [key,value] of Object.entries(input))url.searchParams.set(key,String(value));req=new Request(url);}
 else req=new Request(url,{method:'POST',headers:{origin:url.origin,'content-type':'application/json'},body:JSON.stringify({action:'screening.'+action,input})});
 const response=await scope.handle(req);return {status:response.status,body:await response.json(),headers:response.headers};
}
async function call(ctx,p,action,input={},actor=ctx.actor){const response=await request(ctx,p,action,input,actor);assert.equal(response.status,200,JSON.stringify(response.body));return response.body;}
const create=(ctx,p,extra={})=>call(ctx,p,'create',{project_id:ctx.project.id,request_id:crypto.randomUUID(),sourceType:'discover',...extra});
const confirm=(ctx,p,r,searchPlan=plan(),criteria=rubric)=>call(ctx,p,'confirm_discovery',{run_id:r.id,version:r.version,rubric:criteria,searchPlan});
const advance=(ctx,p,r)=>call(ctx,p,'advance',{run_id:r.id,version:r.version});
const get=(ctx,p,r,extra={})=>call(ctx,p,'get',{run_id:r.id,...extra});
const resolve=(ctx,p,r,resolution,extra={})=>call(ctx,p,'resolve_discovery',{run_id:r.id,version:r.version,resolution,...extra});
async function recall(ctx,p,r){
 for(let i=0;i<16&&r.status==='discovering';i++){
  const before=p.calls.length;r=await advance(ctx,p,r);
  assert.ok(p.calls.length-before<=1,'One recall step issues at most one provider read');
 }
 assert.notEqual(r.status,'discovering');return r;
}
async function denied(ctx,p,action,input,code,status=409,actor=ctx.actor){const response=await request(ctx,p,action,input,actor);assert.equal(response.status,status,JSON.stringify(response.body));assert.equal(response.body.code,code);return response.body;}

test('mock HTTP completes edited plan, merged recall, CRM filtering, screening and human attachment',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1,2,1],[1,3]]});
 const existing=await operate(ctx.db,ctx.actor,'creator.save',{name:'Existing synthetic creator',platform:'YouTube',handle:'creator-1',profile_url:'https://youtube.com/channel/'+channel(1)});
 const blocked=await operate(ctx.db,ctx.actor,'creator.save',{name:'Do not contact',platform:'YouTube',handle:'creator-2',profile_url:'https://youtube.com/channel/'+channel(2)});
 await operate(ctx.db,ctx.actor,'creator.block',{id:blocked.id,version:1,reason:'Synthetic refusal'});
 let r=await create(ctx,p,{targetCount:2});assert.equal(r.total,0);assert.equal(p.calls.length,0);
 r=await call(ctx,p,'plan',{run_id:r.id,version:r.version});assert.equal(r.status,'needs_confirmation');assert.equal(p.modelCalls,1);assert.equal(p.searchCalls,0);
 assert.equal(r.settings.prompt_version,PROMPT_VERSION);assert.equal(r.settings.discovery_prompt_version,DISCOVERY_PROMPT_VERSION);
 assert.ok(r.events.some(e=>e.kind==='model'&&e.summary.prompt_version===DISCOVERY_PROMPT_VERSION));
 const edited=plan();edited.queries[0].q='camping speaker hands on review';const stale=r.version;r=await confirm(ctx,p,r,edited);
 assert.equal(r.status,'discovering');assert.equal(p.searchCalls,0);
 assert.equal((await confirm(ctx,p,{...r,version:stale},edited)).id,r.id);assert.equal(p.searchCalls,0);
 r=await recall(ctx,p,r);assert.equal(r.status,'running',JSON.stringify(r.discovery));assert.equal(r.total,2);assert.equal(r.active_until,2);
 assert.deepEqual(r.candidates.map(c=>c.channel_id),[channel(1),channel(3)]);
 assert.equal(r.candidates[0].body.discovery.origins.length,2);assert.equal(r.candidates[0].body.discovery.crm.alreadyInCrm,true);
 assert.deepEqual(r.candidates[0].body.discovery.crm.creatorIds,[existing.id]);assert.equal(r.candidates[1].body.discovery.crm.identityUnresolved,true);
 assert.equal(r.discovery.statistics.returnedVideos,5);assert.equal(r.discovery.statistics.uniqueChannels,3);assert.equal(r.discovery.statistics.skippedDoNotContact,1);assert.equal(r.discovery.searchCalls.reserved,2);
 assert.equal(r.manifest,undefined);assert.equal(r.lease_token,undefined);assert.equal(r.settings.discovery,undefined);assert.equal(r.settings.snapshot_ids,undefined);
 const text=JSON.stringify(r);for(const secret of ['TEST_YT_SECRET','TEST_MODEL_SECRET','PRIVATE_RAW_SEARCH_TITLE','PRIVATE_REASONING_DO_NOT_RETURN'])assert.ok(!text.includes(secret));
 for(let i=0;i<12&&r.status==='running';i++)r=await advance(ctx,p,r);
 assert.equal(r.status,'complete');assert.ok(r.candidates.every(c=>c.stage==='human'));assert.equal(p.searchCalls,2);assert.equal(p.modelCalls,7);assert.equal(r.reserved_calls,7);
 assert.ok(r.events.filter(e=>e.kind==='model'&&e.role!=='planner').every(e=>e.summary.prompt_version===PROMPT_VERSION));
 assert.ok(r.candidates.every(c=>c.body.evidence.views.sampleSize===10));
 const c=r.candidates[0],input={run_id:r.id,version:r.version,candidate_id:c.id,candidate_version:c.version,note:'人工确认先沟通内容方向，受众数据后续补充。',acknowledge_gaps:true};
 const linked=await call(ctx,p,'attach',input);assert.equal(linked.creator_id,existing.id);assert.equal((await call(ctx,p,'attach',input)).link_id,linked.link_id);
 assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM crm_links').get().n,1);assert.equal(ctx.sqlite.prepare('SELECT owner_id FROM crm_creators WHERE id=?').get(existing.id).owner_id,ctx.actor.id);
}));

test('zero results retain rubric, edit only remaining queries and never issue a sixth search',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[],[],[],[],[]]});let r=await confirm(ctx,p,await create(ctx,p));r=await recall(ctx,p,r);
 assert.equal(r.status,'needs_confirmation');assert.equal(r.discovery.phase,'empty');assert.equal(r.discovery.searchCalls.remaining,3);
 await denied(ctx,p,'confirm_discovery',{run_id:r.id,version:r.version,rubric:{...rubric,product:'Different'},searchPlan:plan(1,' changed')},'RUBRIC_CONFIRMED');
 r=await confirm(ctx,p,r,plan(2,' second'));r=await recall(ctx,p,r);assert.equal(r.discovery.searchCalls.remaining,1);
 r=await confirm(ctx,p,r,plan(1,' last'));r=await recall(ctx,p,r);assert.equal(r.total,0);assert.equal(r.discovery.nextStep,'new_task');assert.equal(r.settings.rubric_confirmed,true);
 await denied(ctx,p,'confirm_discovery',{run_id:r.id,version:r.version,rubric,searchPlan:plan(1,' sixth')},'SEARCH_BUDGET');
 await denied(ctx,p,'advance',{run_id:r.id,version:r.version},'INVALID_STAGE');assert.equal(p.searchCalls,5);assert.equal(p.modelCalls,0);
}));

test('confirmed hard gates exclude bad candidates before deep-screen slots and reuse verified snapshots without extra reads',()=>withScreeningDb(async ctx=>{
 const filters={min_subscribers:100000,max_subscribers:500000,min_average_views:10000,declared_countries:['US']},inputs=[];
 const p=provider({searches:[[8,1,2,5,3,6,4,7]],channel:n=>n===1?{subscribers:4790}:n===2?{country:'HK'}:n===5?{hidden:true}:{},views:(n,i)=>n===3?'9999':n===6&&i===0?undefined:'15000',inspectModel:value=>inputs.push(value)});
 const blocked=await operate(ctx.db,ctx.actor,'creator.save',{name:'Synthetic blocked creator',platform:'YouTube',profile_url:'https://youtube.com/channel/'+channel(8)});
 await operate(ctx.db,ctx.actor,'creator.block',{id:blocked.id,version:1,reason:'Synthetic refusal'});
 let r=await confirm(ctx,p,await create(ctx,p,{targetCount:2}),plan(1),{...rubric,hard_filters:filters});
 for(let i=0;i<12&&r.status==='discovering';i++){
  const before=p.calls.length;r=await advance(ctx,p,r);
  assert.ok(p.calls.length-before<=3,'A precheck reads only one channel and its uploads; it never searches again');
 }
 assert.equal(r.status,'running');assert.equal(r.total,2);
 assert.deepEqual(r.candidates.map(c=>c.channel_id),[channel(4),channel(7)]);
 assert.equal(p.modelCalls,0);assert.equal(p.searchCalls,1);assert.equal(r.discovery.filtering.checkedViews,4);
 assert.equal(r.discovery.filtering.failed,3);assert.equal(r.discovery.filtering.unknown,2);
 assert.ok(r.events.some(event=>event.summary.action==='prefilter_fail'));
 assert.ok(r.candidates.every(c=>c.body.initialSnapshot.id&&c.body.prefiltered&&c.body.evidence.views.mean===15000));
 const reads=p.calls.filter(call=>call.endpoint!=='chat'&&call.endpoint!=='completions').length;
 for(let i=0;i<12&&r.status==='running';i++)r=await advance(ctx,p,r);
 assert.equal(r.status,'complete');assert.equal(p.modelCalls,6);
 assert.equal(p.calls.filter(call=>call.endpoint!=='chat'&&call.endpoint!=='completions').length,reads);
 assert.ok(r.candidates.every(c=>c.stage==='human'&&c.body.review.action==='ready_for_human'));
 for(const {user} of inputs){
  assert.deepEqual(user.execution_contract.hard_filters,filters);
  assert.equal(user.execution_contract.hard_filter_result.status,'pass');
  assert.ok(user.sources.some(source=>source.kind==='youtube_api'&&source.text.includes('"declaredCountry":"US"')));
  assert.equal(user.facts.audienceCountry,null);
 }
 const snapshot=r.candidates[0].body.initialSnapshot;
 ctx.sqlite.prepare("UPDATE crm_members SET role='admin' WHERE id=?").run(ctx.actor.id);
 const comparison=await call(ctx,p,'compare',{source_run_id:r.id,request_id:'filtered-comparison',evaluation_variant:'multi'});
 assert.deepEqual(comparison.candidates[0].body.initialSnapshot,snapshot);
}));

test('no hard-gate pass is an honest empty checkpoint, with confirmed filters retained across search edits',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1],[2]],channel:()=>({subscribers:999})});
 const criteria={...rubric,hard_filters:{min_subscribers:100000,max_subscribers:500000,min_average_views:10000,declared_countries:['US']}};
 let r=await confirm(ctx,p,await create(ctx,p,{targetCount:10}),plan(1),criteria);
 r=await recall(ctx,p,r);assert.equal(r.status,'needs_confirmation');assert.equal(r.total,0);assert.equal(p.modelCalls,0);
 assert.equal(r.discovery.filtering.failed,1);assert.equal(r.discovery.filtering.checkedViews,0);
 assert.equal(r.discovery.searchCalls.remaining,4);
 r=await confirm(ctx,p,r,plan(1,' revised'),criteria);r=await recall(ctx,p,r);
 assert.equal(r.total,0);assert.equal(r.discovery.searchCalls.reserved,2);assert.deepEqual(r.rubric.hard_filters,criteria.hard_filters);
 await denied(ctx,p,'confirm_discovery',{run_id:r.id,version:r.version,rubric:{...criteria,hard_filters:{min_subscribers:1}},searchPlan:plan(1,' loosened')},'RUBRIC_CONFIRMED');
}));

test('precheck quota recovery retains search budget and partial adoption cannot bypass a missing mean check',()=>withScreeningDb(async ctx=>{
 for(const resolution of ['resume','partial']){
  const p=provider({searches:[[1]],fullReads:['quota']});
  let r=await confirm(ctx,p,await create(ctx,p,{targetCount:1}),plan(1),{...rubric,hard_filters:{min_average_views:10000}});
  r=await advance(ctx,p,r);r=await advance(ctx,p,r);assert.equal(r.discovery.phase,'prefilter');
  r=await advance(ctx,p,r);assert.equal(r.status,'paused');assert.equal(r.discovery.errorCode,'YOUTUBE_QUOTA');
  assert.equal(r.total,0);assert.equal(p.modelCalls,0);assert.equal(r.discovery.searchCalls.reserved,1);
  r=await resolve(ctx,p,r,resolution);
  for(let i=0;i<4&&r.status==='discovering';i++)r=await advance(ctx,p,r);
  assert.equal(r.total,resolution==='resume'?1:0);assert.equal(p.searchCalls,1);
  assert.equal(r.discovery.filtering.checkedViews,resolution==='resume'?1:0);
 }
}));

test('removed channels and existing do-not-contact matches cannot block or enter the prefiltered queue',()=>withScreeningDb(async ctx=>{
 const blocked=await operate(ctx.db,ctx.actor,'creator.save',{name:'Synthetic blocked creator',platform:'YouTube',profile_url:'https://youtube.com/channel/'+channel(1)});
 await operate(ctx.db,ctx.actor,'creator.block',{id:blocked.id,version:1,reason:'Synthetic refusal'});
 const p=provider({searches:[[1,2]],fullReads:['missing']});
 let r=await confirm(ctx,p,await create(ctx,p,{targetCount:1}),plan(1),{...rubric,hard_filters:{min_average_views:10000}});
 for(let i=0;i<6&&r.status==='discovering';i++)r=await advance(ctx,p,r);
 assert.equal(r.status,'needs_confirmation');assert.equal(r.total,0);assert.equal(p.modelCalls,0);
 assert.equal(r.discovery.filtering.checkedViews,1);assert.equal(r.discovery.statistics.skippedDoNotContact,1);
 assert.equal(p.calls.filter(call=>call.endpoint==='channels').length,2,'Only the summary batch and the unblocked removed channel are read');
}));
test('precheck reuses summary uploadsId and skips redundant channels.list for channels failing min_average_views',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1,2,3]],views:n=>n===2?'20000':'500'});
 let r=await confirm(ctx,p,await create(ctx,p,{targetCount:1}),plan(1),{...rubric,hard_filters:{min_average_views:10000}});
 for(let i=0;i<8&&r.status==='discovering';i++)r=await advance(ctx,p,r);
 assert.equal(r.total,1);
 assert.equal(r.candidates[0].channel_id,channel(2));
 // 1 batch summary call + 1 full channel read for channel(2) only; channel(1) failed views without a second channels.list call.
 assert.equal(p.calls.filter(call=>call.endpoint==='channels').length,2);
}));

test('quota retries require explicit remaining-query selection and share the five-search lifetime budget',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:['quota',[1],[2],[3],[4]]});let r=await confirm(ctx,p,await create(ctx,p),plan(5));
 r=await advance(ctx,p,r);assert.equal(r.status,'paused');assert.equal(r.discovery.errorCode,'YOUTUBE_QUOTA');assert.equal(p.searchCalls,1);
 await denied(ctx,p,'resume',{run_id:r.id,version:r.version},'DISCOVERY_ACTION_REQUIRED');
 await denied(ctx,p,'resolve_discovery',{run_id:r.id,version:r.version,resolution:'retry'},'SEARCH_BUDGET');
 assert.equal((await get(ctx,p,r)).version,r.version);assert.equal(p.searchCalls,1);
 r=await resolve(ctx,p,r,'retry',{query_ids:r.discovery.queries.slice(0,4).map(q=>q.id)});const stale=r.version;
 r=await advance(ctx,p,r);
 await denied(ctx,p,'advance',{run_id:r.id,version:stale},'CONFLICT');assert.equal(p.searchCalls,2);
 r=await recall(ctx,p,r);assert.equal(r.total,4);assert.equal(r.discovery.searchCalls.reserved,5);assert.equal(p.searchCalls,5);assert.equal(p.modelCalls,0);
 assert.equal(r.discovery.partial,true);assert.equal(r.discovery.queries.filter(q=>q.status==='skipped').length,1);
}));

test('timeout is a separate unknown search outcome and retry requires a strict explicit boolean',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[new DOMException('PRIVATE_TIMEOUT_DETAIL','AbortError'),[1]]});let r=await confirm(ctx,p,await create(ctx,p),plan(1));
 r=await advance(ctx,p,r);assert.equal(r.status,'paused');assert.equal(r.discovery.searchCalls.unknown,1);assert.equal(r.discovery.recovery.requiresUnknownConfirmation,true);
 for(const confirm_unknown of [false,'true',1])await denied(ctx,p,'resolve_discovery',{run_id:r.id,version:r.version,resolution:'retry',confirm_unknown},'DISCOVERY_OUTCOME_UNKNOWN');
 assert.equal(p.searchCalls,1);assert.equal(r.usage.unknown_model_events,0);assert.ok(!JSON.stringify(r).includes('PRIVATE_TIMEOUT_DETAIL'));
 r=await resolve(ctx,p,r,'retry',{confirm_unknown:true});r=await recall(ctx,p,r);assert.equal(r.total,1);assert.equal(p.searchCalls,2);assert.equal(r.discovery.searchCalls.reserved,2);assert.equal(r.discovery.searchCalls.unknown,1);
}));

test('summary quota interruption adopts only hydrated channels, caps admission at fifty and starts twenty',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[Array.from({length:50},(_,i)=>i+1),[51]],summaries:[null,'quota']});let r=await confirm(ctx,p,await create(ctx,p,{targetCount:50}));
 r=await recall(ctx,p,r);assert.equal(r.status,'paused');assert.equal(p.searchCalls,2);assert.equal(p.summaryCalls,2);
 assert.equal(r.discovery.progress.hydratedChannels,50);assert.equal(r.discovery.progress.unverifiedChannels,1);assert.equal(r.total,0);
 assert.equal(r.discovery.searchCalls.reserved,2);assert.equal(r.discovery.searchCalls.failed,0);assert.ok(r.discovery.recovery.resolutions.includes('partial'));
 const before=p.calls.length;r=await resolve(ctx,p,r,'partial');r=await recall(ctx,p,r);
 assert.equal(p.calls.length,before);assert.equal(r.total,50);assert.equal(r.active_until,20);assert.equal(r.discovery.partial,true);
 assert.ok(r.candidates.every(c=>c.channel_id!==channel(50)));assert.ok(r.candidates.some(c=>c.channel_id===channel(51)));assert.deepEqual(r.candidates.map(c=>c.position),Array.from({length:50},(_,i)=>i));
 ctx.sqlite.prepare("UPDATE screening_candidates SET stage='human' WHERE run_id=? AND position<20").run(r.id);
 r=await advance(ctx,p,r);assert.equal(r.status,'batch_complete');r=await call(ctx,p,'next_batch',{run_id:r.id,version:r.version});
 assert.equal(r.active_until,40);assert.equal(r.batch_calls,0);assert.equal(r.discovery.searchCalls.reserved,2);assert.equal(p.calls.length,before);
}));

test('partial adoption without any successful summary becomes an explicit zero-result checkpoint',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1]],summaries:['quota']});let r=await confirm(ctx,p,await create(ctx,p),plan(1));r=await recall(ctx,p,r);
 assert.equal(r.status,'paused');assert.equal(r.discovery.progress.hydratedChannels,0);
 r=await resolve(ctx,p,r,'partial');r=await recall(ctx,p,r);assert.equal(r.total,0);assert.equal(r.status,'needs_confirmation');assert.equal(r.settings.rubric_confirmed,true);assert.equal(r.discovery.statistics.unverified,1);
 assert.equal(p.searchCalls,1);assert.equal(p.summaryCalls,1);
}));

test('ordinary pause accepts the in-flight checkpoint while explicit skip retires a late response',()=>withScreeningDb(async ctx=>{
 for(const skip of [false,true]){
  const entered=gate(),release=gate(),p=provider({searches:[async()=>{entered.resolve();return release.promise;}]});let r=await confirm(ctx,p,await create(ctx,p),plan(1));
  const running=request(ctx,p,'advance',{run_id:r.id,version:r.version});await entered.promise;r=await get(ctx,p,r);assert.equal(r.hasActiveStep,true);
  r=await call(ctx,p,'pause',{run_id:r.id,version:r.version});if(skip)r=await resolve(ctx,p,r,'skip');
  release.resolve([1]);const response=await running;assert.equal(response.status,skip?409:200);
  r=await get(ctx,p,r);
  if(skip){assert.equal(r.discovery.statistics.uniqueChannels,0);assert.equal(r.discovery.searchCalls.unknown,1);r=await recall(ctx,p,r);assert.equal(r.total,0);}
  else{assert.equal(r.status,'paused');assert.equal(r.discovery.searchCalls.completed,1);assert.equal(r.discovery.statistics.uniqueChannels,1);r=await call(ctx,p,'resume',{run_id:r.id,version:r.version});r=await recall(ctx,p,r);assert.equal(r.total,1);}
  assert.equal(p.searchCalls,1);
 }
}));

test('lost result checkpoint preserves the reservation and recovers as unknown without another HTTP search',()=>withScreeningDb(async ctx=>{
 let failCheckpoint=false;const p=provider({searches:[[1],[2]],onSearch(){failCheckpoint=true;}}),original=ctx.db.batch.bind(ctx.db);
 ctx.db.batch=statements=>{if(failCheckpoint){failCheckpoint=false;return Promise.reject(Error('PRIVATE_DATABASE_DETAIL'));}return original(statements);};
 let r=await confirm(ctx,p,await create(ctx,p),plan(1));
 const failed=await denied(ctx,p,'advance',{run_id:r.id,version:r.version},'SCREENING_FAILED',500);assert.ok(!JSON.stringify(failed).includes('PRIVATE_DATABASE_DETAIL'));
 r=await get(ctx,p,r);assert.equal(r.discovery.searchCalls.reserved,1);assert.equal(r.discovery.statistics.uniqueChannels,0);assert.equal(p.searchCalls,1);
 ctx.sqlite.prepare('UPDATE screening_runs SET lease_until=1 WHERE id=?').run(r.id);
 await denied(ctx,p,'advance',{run_id:r.id,version:r.version},'DISCOVERY_OUTCOME_UNKNOWN');assert.equal(p.searchCalls,1);
 r=await get(ctx,p,r);assert.equal(r.status,'paused');assert.equal(r.discovery.searchCalls.unknown,1);
 ctx.db.batch=original;r=await resolve(ctx,p,r,'retry',{confirm_unknown:true});r=await recall(ctx,p,r);assert.equal(r.total,1);assert.equal(r.candidates[0].channel_id,channel(2));assert.equal(p.searchCalls,2);
}));

test('concurrent confirms and advance requests authorize only one search',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1]]});let r=await create(ctx,p);
 const confirmed=await Promise.all([request(ctx,p,'confirm_discovery',{run_id:r.id,version:r.version,rubric,searchPlan:plan(1)}),request(ctx,p,'confirm_discovery',{run_id:r.id,version:r.version,rubric,searchPlan:plan(1)})]);
 assert.ok(confirmed.some(res=>res.status===200));assert.ok(confirmed.every(res=>[200,409].includes(res.status)));assert.equal(p.searchCalls,0);
 r=await get(ctx,p,r);const advanced=await Promise.all([request(ctx,p,'advance',{run_id:r.id,version:r.version}),request(ctx,p,'advance',{run_id:r.id,version:r.version})]);
 assert.deepEqual(advanced.map(res=>res.status).sort(),[200,409]);assert.equal(p.searchCalls,1);
 r=await get(ctx,p,r);assert.equal(r.discovery.searchCalls.reserved,1);assert.equal(r.discovery.searchCalls.completed,1);
}));

test('planner schema limit and unknown outcome both retain manual discovery confirmation',()=>withScreeningDb(async ctx=>{
 for(const unknown of [false,true]){
  const p=provider({models:unknown?[Error('PRIVATE_MODEL_NETWORK')]:[{wrong:'PRIVATE_BAD_MODEL_JSON'},{wrong:'PRIVATE_BAD_MODEL_JSON'}]});let r=await create(ctx,p);
  r=await call(ctx,p,'plan',{run_id:r.id,version:r.version});
  if(unknown){assert.equal(r.status,'paused');assert.equal(r.settings.plan_error,'MODEL_OUTCOME_UNKNOWN');assert.equal(r.usage.unreturned_calls,1);}
  else{r=await call(ctx,p,'plan',{run_id:r.id,version:r.version});await denied(ctx,p,'plan',{run_id:r.id,version:r.version},'PLANNER_LIMIT');}
  const before=p.modelCalls;r=await confirm(ctx,p,r,plan(1));assert.equal(r.status,'discovering');assert.equal(p.modelCalls,before);assert.equal(p.searchCalls,0);assert.equal(r.reserved_calls,unknown?1:2);
  assert.ok(!JSON.stringify(r).includes('PRIVATE_MODEL'));assert.ok(!JSON.stringify(r).includes('PRIVATE_BAD_MODEL'));
 }
}));

test('discovery creation rejects forged state, unsupported modes and unauthorized members before provider calls',()=>withScreeningDb(async ctx=>{
 const p=provider(),base={project_id:ctx.project.id,request_id:'invalid-discovery',sourceType:'discover'};
 for(const extra of [{sourceType:'unknown'},{sourceType:null},{mode:'demo'},{input_text:'@someone'},{targetCount:0},{targetCount:51},{targetCount:'20'},{settings:{discovery:{attempts:[]}}},{manifest:{items:[1]}},{rubric_confirmed:true}])await denied(ctx,p,'create',{...base,...extra},'INVALID_INPUT',422);
 await denied(ctx,p,'create',base,'FORBIDDEN',403,ctx.viewer);
 const another=await operate(ctx.db,ctx.admin,'project.save',{name:'Admin project',brief:'Another private brief'});
 await denied(ctx,p,'create',{...base,project_id:another.id},'FORBIDDEN',403);
 let r=await create(ctx,p);assert.equal(r.discovery.targetCount,20);
 await denied(ctx,p,'confirm_brief',{run_id:r.id,version:r.version,rubric},'INVALID_STAGE');
 await denied(ctx,p,'advance',{run_id:r.id,version:r.version},'INVALID_STAGE');
 await denied(ctx,p,'confirm_discovery',{run_id:r.id,version:r.version,rubric,searchPlan:plan(1),settings:{discovery:{attempts:[]}}},'INVALID_INPUT',422);
 r=await confirm(ctx,p,r,plan(1));
 ctx.sqlite.prepare('UPDATE crm_projects SET owner_id=?,version=version+1 WHERE id=?').run(ctx.admin.id,ctx.project.id);
 await denied(ctx,p,'advance',{run_id:r.id,version:r.version},'FORBIDDEN',403);assert.equal(p.calls.length,0);
 ctx.sqlite.prepare('UPDATE crm_members SET active=0 WHERE id=?').run(ctx.actor.id);
 await denied(ctx,p,'status',{},'FORBIDDEN',403);
}));

test('request replay survives plan progress and model rotation but cannot change its creation intent',()=>withScreeningDb(async ctx=>{
 const p=provider(),input={project_id:ctx.project.id,request_id:'replay-discovery',sourceType:'discover',targetCount:3};let r=await call(ctx,p,'create',input);
 r=await call(ctx,p,'plan',{run_id:r.id,version:r.version});r=await confirm(ctx,p,r,plan(1));r=await advance(ctx,p,r);
 const calls=p.calls.length;p.runtime.modelName='rotated-model';ctx.sqlite.prepare('UPDATE crm_projects SET brief=? WHERE id=?').run('Changed project brief',ctx.project.id);
 const replay=await call(ctx,p,'create',input);assert.equal(replay.id,r.id);assert.equal(replay.brief,'Portable speaker for hiking');assert.equal(replay.settings.model_name,'synthetic-model');assert.equal(p.calls.length,calls);
 for(const extra of [{targetCount:4},{brief_override:'Different brief'},{sourceType:'manual',input_text:'@someone'}])await denied(ctx,p,'create',{...input,...extra},'IDEMPOTENCY_CONFLICT');
 assert.equal(p.calls.length,calls);
}));

test('public projections whitelist discovery metadata and candidate origins without exposing internal JSON',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1]]});let r=await confirm(ctx,p,await create(ctx,p),plan(1));r=await recall(ctx,p,r);
 const raw=ctx.sqlite.prepare('SELECT settings_json,manifest_json FROM screening_runs WHERE id=?').get(r.id),settings=JSON.parse(raw.settings_json),manifest=JSON.parse(raw.manifest_json);
 settings.serverOnly='PRIVATE_INTERNAL_SETTINGS';settings.discovery.privateToken='PRIVATE_DISCOVERY_TOKEN';manifest.request.credential='PRIVATE_MANIFEST_REQUEST';manifest.discovery.private='PRIVATE_RAW_RESPONSE';
 ctx.sqlite.prepare('UPDATE screening_runs SET settings_json=?,manifest_json=? WHERE id=?').run(JSON.stringify(settings),JSON.stringify(manifest),r.id);
 const c=r.candidates[0],body=ctx.sqlite.prepare('SELECT body_json FROM screening_candidates WHERE id=?').get(c.id);const data=JSON.parse(body.body_json);
 data.discovery.raw='PRIVATE_CANDIDATE_RAW';data.discovery.crm.private='PRIVATE_CRM_CONTEXT';data.discovery.origins[0].raw='PRIVATE_ORIGIN_TEXT';
 ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(data),c.id);
 const response=await request(ctx,p,'get',{run_id:r.id,candidate_id:c.id});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 const text=JSON.stringify(response.body);for(const secret of ['PRIVATE_','TEST_YT_SECRET','TEST_MODEL_SECRET'])assert.ok(!text.includes(secret));
 assert.equal(response.body.settings.discovery,undefined);assert.equal(response.body.manifest,undefined);assert.equal(response.body.lease_token,undefined);
 assert.match(response.body.candidate.body.discovery.origins[0].videoUrl,/^https:\/\/www.youtube.com\/watch\?v=[A-Za-z0-9_-]{11}$/);
 assert.equal(response.body.candidate.body.discovery.origins[0].attemptId,undefined);assert.equal(response.body.candidate.id,c.id);
}));

test('whole-run recommendation sorting handles all verdicts, unvisited expiry and dynamic pagination on a thousand-input task',()=>withScreeningDb(async ctx=>{
 const p=provider();let r=await call(ctx,p,'create',{project_id:ctx.project.id,request_id:'thousand-sort',input_text:Array.from({length:1000},(_,i)=>'@creator-'+i).join('\n')});
 assert.equal(r.sourceType,'manual');assert.equal(r.total,1000);assert.equal(r.candidates.length,50);
 const before=await call(ctx,p,'create',{project_id:ctx.project.id,request_id:r.request_id,input_text:Array.from({length:1000},(_,i)=>'@creator-'+i).join('\n')});assert.equal(before.id,r.id);
 const future=new Date(Date.now()+86400000).toISOString(),past=new Date(Date.now()-86400000).toISOString(),rows=ctx.sqlite.prepare('SELECT id,position,body_json FROM screening_candidates WHERE run_id=? ORDER BY position').all(r.id);
 function result(position,verdict,stage='human',extra={}){
  const row=rows[position],body={...JSON.parse(row.body_json),expiresAt:future,assessment:{verdict,reason:'Synthetic assessment',evidence:[],missing:[]},...extra};
  ctx.sqlite.prepare('UPDATE screening_candidates SET stage=?,body_json=?,version=version+1 WHERE id=?').run(stage,JSON.stringify(body),row.id);
 }
 result(999,'priority');result(998,'consider');result(997,'insufficient');result(996,'not_fit');
 result(995,'priority','human',{initialSnapshot:{expiresAt:past,channel:{title:'PRIVATE_EXPIRED_TITLE'}},assessment:{verdict:'priority',reason:'PRIVATE_EXPIRED_REASON',evidence:[{quote:'PRIVATE_EXPIRED_QUOTE'}]}});
 result(994,'priority','human',{humanDecision:{action:'hold'}});result(993,'priority','human',{humanDecision:{action:'reject'}});result(992,'priority','attached');result(991,'priority','failed');result(990,'priority','review');result(989,'priority','human',{errorCode:'BATCH_BUDGET'});result(988,'priority','human',{expiresAt:Date.now()-1000});result(987,'priority','human',{review:{action:'request_evidence'},stopReason:'返工上限，交由人工'});
 r=await get(ctx,p,r);assert.deepEqual(r.candidates.slice(0,2).map(c=>c.position),[0,1]);
 let page=await get(ctx,p,r,{sort:'recommendation',limit:2});assert.deepEqual(page.candidates.map(c=>c.position),[999,998]);assert.deepEqual(page.candidates.map(c=>c.resultGroup),['priority','consider']);assert.equal(page.resultCounts.priority,1);assert.equal(page.resultCounts.expired,2);assert.equal(page.resultCounts.needs_review,2);assert.equal(page.dynamicOrder,true);
 assert.equal(ctx.sqlite.prepare('SELECT stage FROM screening_candidates WHERE id=?').get(rows[995].id).stage,'human','Off-page expiry is ranked correctly without relying on lazy writes');
 const next=await get(ctx,p,r,{sort:'recommendation',sort_version:page.sortVersion,offset:page.nextOffset,limit:2});assert.deepEqual(next.candidates.map(c=>c.position),[997,996]);assert.equal(next.listUpdated,false);
 const c=page.candidates[0];await call(ctx,p,'decide',{run_id:r.id,version:page.version,candidate_id:c.id,candidate_version:c.version,decision:'reject',note:'本轮不跟进此达人。'});
 page=await get(ctx,p,r,{sort:'recommendation',sort_version:page.sortVersion,offset:2,limit:2,candidate_id:c.id});assert.equal(page.offset,0);assert.equal(page.listUpdated,true);assert.deepEqual(page.candidates.map(c=>c.position),[998,997]);assert.equal(page.candidate.id,c.id);assert.equal(page.candidate.resultGroup,'skipped');
 const detail=await get(ctx,p,r,{sort:'recommendation',limit:1,candidate_id:rows[995].id});assert.equal(detail.candidate.stage,'expired');assert.ok(!JSON.stringify(detail).includes('PRIVATE_EXPIRED_'));
 await denied(ctx,p,'get',{run_id:r.id,sort:'position; DROP TABLE screening_candidates'},'INVALID_INPUT',422);
 const other=await create(ctx,p);await denied(ctx,p,'get',{run_id:other.id,candidate_id:c.id},'NOT_FOUND',404);
 assert.equal(p.calls.length,0);
}));

test('two hundred fifty verified recalls still admit fifty in interleaved order with no pagination',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:Array.from({length:5},(_,q)=>Array.from({length:50},(_,i)=>q*50+i+1))});let r=await confirm(ctx,p,await create(ctx,p,{targetCount:50}),plan(5));r=await recall(ctx,p,r);
 assert.equal(r.total,50);assert.equal(r.active_until,20);assert.equal(p.searchCalls,5);assert.equal(p.summaryCalls,5);assert.equal(p.modelCalls,0);
 assert.equal(r.discovery.statistics.returnedVideos,250);assert.equal(r.discovery.statistics.uniqueChannels,250);assert.equal(r.discovery.statistics.eligibleChannels,250);assert.equal(r.discovery.statistics.beyondTarget,200);
 assert.deepEqual(r.candidates.slice(0,5).map(c=>c.channel_id),[1,51,101,151,201].map(channel));
}));

test('expired recalled identities require a new task before any further provider request',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1]]});let r=await confirm(ctx,p,await create(ctx,p),plan(1));r=await advance(ctx,p,r);
 const row=ctx.sqlite.prepare('SELECT manifest_json FROM screening_runs WHERE id=?').get(r.id),manifest=JSON.parse(row.manifest_json);
 manifest.discovery.searches[0].fetchedAt=new Date(Date.now()-POLICY.evidenceTtlMs-1).toISOString();ctx.sqlite.prepare('UPDATE screening_runs SET manifest_json=? WHERE id=?').run(JSON.stringify(manifest),r.id);
 r=await get(ctx,p,r);assert.equal(r.discovery.dataExpired,true);assert.equal(r.discovery.nextStep,'new_task');assert.equal(r.discovery.errorCode,'EVIDENCE_EXPIRED');
 const calls=p.calls.length;await denied(ctx,p,'advance',{run_id:r.id,version:r.version},'EVIDENCE_EXPIRED');await denied(ctx,p,'confirm_discovery',{run_id:r.id,version:r.version,rubric,searchPlan:plan(1,' newer')},'EVIDENCE_EXPIRED');assert.equal(p.calls.length,calls);assert.equal((await get(ctx,p,r)).total,0);
}));

test('display ranking cannot change collection order and post-recall model failures recover as candidate work',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1,2]],models:[429]});let r=await confirm(ctx,p,await create(ctx,p),plan(1));r=await recall(ctx,p,r);
 const ids=r.candidates.map(c=>c.id);await get(ctx,p,r,{sort:'recommendation'});r=await advance(ctx,p,r);
 assert.equal(r.candidates[0].id,ids[0]);assert.equal(r.candidates[0].stage,'research');assert.equal(r.candidates[1].stage,'collect');
 r=await advance(ctx,p,r);assert.equal(r.status,'paused');assert.equal(r.discovery.nextStep,'resolve_candidates');assert.equal(r.discovery.errorCode,null);assert.equal(r.candidates[0].body.errorCode,'MODEL_RATE_LIMIT');assert.equal(r.discovery.searchCalls.reserved,1);
 r=await call(ctx,p,'resume',{run_id:r.id,version:r.version});const failed=r.candidates[0];r=await call(ctx,p,'retry',{run_id:r.id,version:r.version,candidate_id:failed.id,candidate_version:failed.version});r=await advance(ctx,p,r);assert.equal(r.candidates[0].stage,'analyze');assert.equal(p.searchCalls,1);assert.equal(r.reserved_calls,2);
}));

test('HTTP comparison from discovery copies fixed initial evidence as manual and ignores discovery prompt drift',()=>withScreeningDb(async ctx=>{
 const p=provider({searches:[[1]]});let r=await confirm(ctx,p,await create(ctx,p),plan(1));r=await recall(ctx,p,r);
 for(let i=0;i<5&&r.status==='running';i++)r=await advance(ctx,p,r);assert.equal(r.status,'complete');
 const original=r.candidates[0].body.initialSnapshot;
 ctx.sqlite.prepare("UPDATE screening_runs SET settings_json=json_set(settings_json,'$.discovery_prompt_version','historical-discovery-prompt') WHERE id=?").run(r.id);
 const before=p.calls.length;let comparison=await call(ctx,p,'compare',{source_run_id:r.id,request_id:'comparison-from-discovery',evaluation_variant:'single'},ctx.admin);
 assert.equal(comparison.sourceType,'manual');assert.equal(comparison.discovery,undefined);assert.equal(comparison.settings.discovery,undefined);assert.deepEqual(comparison.candidates[0].body.initialSnapshot,original);assert.equal(p.calls.length,before);
 comparison=await call(ctx,p,'confirm_brief',{run_id:comparison.id,version:comparison.version,rubric:comparison.rubric},ctx.admin);
 comparison=await call(ctx,p,'advance',{run_id:comparison.id,version:comparison.version},ctx.admin);assert.equal(p.calls.length,before);assert.equal(comparison.candidates[0].stage,'analyze');
 comparison=await call(ctx,p,'advance',{run_id:comparison.id,version:comparison.version},ctx.admin);assert.equal(comparison.candidates[0].stage,'human');assert.equal(p.searchCalls,1);
 ctx.sqlite.prepare("UPDATE screening_runs SET settings_json=json_set(settings_json,'$.prompt_version','old-analysis-prompt') WHERE id=?").run(r.id);
 await denied(ctx,p,'compare',{source_run_id:r.id,request_id:'wrong-analysis-version',evaluation_variant:'single'},'EVALUATION_PROMPT_MISMATCH',409,ctx.admin);
}));
