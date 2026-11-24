import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscoveryWorkspace,parseDiscoveryRoute,discoveryHash } from '../public/discovery-workspace.mjs';
import { createScreeningUI,screeningForm } from '../public/crm-screening.mjs';
import { withScreeningDb } from './helpers/d1.mjs';
import { operate } from '../lib/crm.mjs';
import { DISCOVERY_PLANNER_PROMPT } from '../lib/screening/prompts.mjs';
import { installAgentDom } from './helpers/agent-dom.mjs';

const limits={maxSearchCalls:5,maxCandidates:50,defaultTargetCount:20,queryLimits:{maxChars:120,minDays:30,maxDays:365,defaultDays:180},languageCodes:['en','zh-Hans','zh-Hant'],regionCodes:['US','GB','CN']};
const connection={youtubeConfigured:true,modelConfigured:true,modelName:'synthetic-model',batchSize:20,discovery:limits};
const rubric={product:'Speaker',content_goal:'Outdoor reviews',target_markets:[],target_languages:[],explicit_requirements:[],unknowns:['Audience location']};
const plan=(n=2)=>({queries:Array.from({length:n},(_,i)=>({q:'speaker outdoor review '+i,publishedDays:180})),rationale:'围绕户外评测和使用场景寻找相关内容。'});
const run=(extra={})=>({id:'r1',project_id:'p1',owner_id:'u',version:2,mode:'live',sourceType:'discover',status:'needs_confirmation',rubric,settings:{rubric_confirmed:false},candidates:[],events:[],total:0,active_until:0,planner_calls:1,discovery:{phase:'needs_confirmation',planRevision:0,searchPlan:plan(),targetCount:20,queries:[],searchCalls:{limit:5,reserved:0,completed:0,unknown:0,remaining:5},progress:{hydratedChannels:0,checkedChannels:0},statistics:{uniqueChannels:0,admitted:0},recovery:{resolutions:[]}},...extra});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const flush=()=>new Promise(done=>setImmediate(done));
const decode=s=>s.replace(/&(amp|lt|gt|quot|#39);/g,(_,key)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"}[key]));
function harness(handler=async()=>run(),options={}){
 const calls=[],jobs=new Map(),forms=new Map(),controls=new Map();let html='',counter=0;
 function form(kind){
  if(!html.includes(`data-screening-form="${kind}"`))return null;if(forms.has(kind))return forms.get(kind);
  const values={};
  for(const match of html.matchAll(/<textarea\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g))values[match[1]]=decode(match[2]);
  for(const match of html.matchAll(/<input\b[^>]*name="([^"]+)"[^>]*>/g))values[match[1]]=decode(match[0].match(/value="([^"]*)"/)?.[1]??'');
  for(const match of html.matchAll(/<select\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)){
   const choices=[...match[2].matchAll(/<option\b([^>]*)>/g)],selected=choices.find(c=>/\bselected\b/.test(c[1]))??choices[0];values[match[1]]=decode(selected?.[1].match(/value="([^"]*)"/)?.[1]??'');
  }
  const f={dataset:{screeningForm:kind},elements:Object.fromEntries(Object.entries(values).map(([name,value])=>[name,{name,value,dataset:{}}])),querySelector:selector=>control(kind+selector),querySelectorAll:()=>Array.from({length:(html.match(/<fieldset class="discovery-query"/g)??[]).length},(_,i)=>({querySelector:()=>control(kind+':scope-'+i)}))};forms.set(kind,f);return f;
 }
 function control(selector){if(!controls.has(selector))controls.set(selector,{disabled:false,textContent:''});return controls.get(selector);}
 const root={get innerHTML(){return html;},set innerHTML(value){html=value;forms.clear();controls.clear();},querySelector(selector){
  const kind=selector.match(/^\[data-screening-form="([^"]+)"\]$/)?.[1];if(kind)return form(kind);
  const action=selector.match(/^\[data-screening-action="([^"]+)"\]$/)?.[1];if(action)return html.includes(`data-screening-action="${action}"`)?control(selector):null;
  return html.includes(selector.slice(1,-1))?control(selector):null;
 }};
 globalThis.document={querySelector:()=>root};
 const projects=options.projects??[{id:'p1',owner_id:'u',name:'Project A',brief:'Brief A'},{id:'p2',owner_id:'u',name:'Project B',brief:'Brief B'}];
 const ui=createScreeningUI({getProject:id=>projects.find(p=>p.id===id),getRole:()=>options.role??{id:'u',role:'admin'},api:async(action,input)=>{
  calls.push([action,input]);if(action==='screening.status')return options.connection??connection;if(action==='screening.list')return {items:options.items??[]};return handler(action,input);
 },refreshCRM:async()=>{},toast(){},setTimer:fn=>{const id=++counter;jobs.set(id,fn);return id;},clearTimer:id=>jobs.delete(id)});
 return {ui,root,calls,jobs,form,control,async open(id='p1',sourceType='discover'){await ui.open(id,{sourceType});ui.afterRender();},
  async click(action,id=''){const target={dataset:{screeningAction:action,candidate:id},closest:()=>target};await root.onclick({target,preventDefault(){}});},
  input(kind,values){const f=form(kind);assert.ok(f,'Expected visible '+kind+' form');for(const [key,value] of Object.entries(values)){if(!f.elements[key])f.elements[key]={name:key,value:'',dataset:{}};f.elements[key].value=String(value);}const t={dataset:{},closest:()=>f};root.oninput({target:t});},
  check(key,checked=true){root.onchange({target:{dataset:{screeningCheck:key},checked}});},
  query(key,checked){root.onchange({target:{dataset:{discoveryQuery:key},checked}});},
  async submit(kind,values={}){this.input(kind,values);await root.onsubmit({target:form(kind),preventDefault(){}});},
  async next(){const first=jobs.entries().next().value;if(!first)return false;jobs.delete(first[0]);first[1]();await flush();return true;}
 };
}

test('discovery routes round-trip project and source while rejecting malformed and foreign inputs',()=>{
 assert.deepEqual(parseDiscoveryRoute('#discovery'),{projectId:'',sourceType:'discover'});
 assert.deepEqual(parseDiscoveryRoute(discoveryHash('project space','manual')),{projectId:'project space',sourceType:'manual'});
 for(const hash of ['discovery/%XX','discovery/a/b','discovery/a?source=bad','discovery/a?source=manual&source=discover','discovery/a?token=secret','discovery/','discovery/a?source=manual?x','discovery/%2F','discovery/%00','screening/a'])assert.equal(parseDiscoveryRoute(hash),null,hash);
});
test('entry delegates selected project and mode to the same controller without owning an executor',async()=>{
 const opened=[],navigated=[],created=[],root={};let projectList=[{id:'p1',owner_id:'u',name:'Project <A>'}];
 const ui=createDiscoveryWorkspace({getProjects:()=>projectList,getRole:()=>({id:'u',role:'member'}),screeningUI:{leave(){},open:(...args)=>opened.push(args),render:()=>'<div id="screening-root"></div>',afterRender(){}},getRoot:()=>root,onNavigate:value=>navigated.push(value),onNewProject:source=>created.push(source)});
 await ui.open();assert.equal(opened.length,1);assert.equal(opened[0][0],'p1');assert.equal(opened[0][1].sourceType,'discover');assert.equal(opened[0][1].embedded,true);
 assert.ok(ui.render().includes('Project &lt;A&gt;'));ui.afterRender();opened[0][1].onSourceChange('manual');assert.deepEqual(navigated[0],{projectId:'p1',sourceType:'manual'});
 root.onclick({target:{closest:()=>({})},preventDefault(){}});assert.equal(created[0],'manual');ui.leave();opened[0][1].onSourceChange('discover');assert.equal(navigated.length,1);
 projectList=[];await ui.open({sourceType:'manual'});assert.match(ui.render(),/先建一个合作项目/);assert.equal(opened.length,1);ui.leave();
});
test('zero-project viewers cannot create while another owner can be selected for read-only inspection',()=>{
 const ui=createDiscoveryWorkspace({getProjects:()=>[],getRole:()=>({id:'v',role:'viewer'}),screeningUI:{leave(){},render:()=>''},onNavigate(){},onNewProject(){assert.fail('viewer created project');},getRoot:()=>({})});ui.open();assert.doesNotMatch(ui.render(),/data-discovery-create/);assert.match(ui.render(),/联系项目负责人/);ui.leave();
});
test('discovery is one brief field and manual retains two textareas with escaped input',()=>{
 const discovery=screeningForm({brief:'<script>unsafe</script>'},{sourceType:'discover',limits});assert.equal((discovery.match(/<textarea/g)??[]).length,1);assert.doesNotMatch(discovery,/name="input_text"/);assert.match(discovery,/name="targetCount"/);assert.doesNotMatch(discovery,/<script>/);
 assert.equal((screeningForm({brief:'Manual'}).match(/<textarea/g)??[]).length,2);
});
test('creation drafts stay isolated across project and source switches without paid calls',async()=>{
 const h=harness();await h.open();h.input('create',{brief_override:'Discover A',targetCount:7});await h.click('source_manual');h.input('create',{brief_override:'Manual A',input_text:'@creator-a'});
 await h.open('p2');assert.match(h.root.innerHTML,/Brief B/);assert.doesNotMatch(h.root.innerHTML,/Discover A|Manual A|creator-a/);h.input('create',{brief_override:'Discover B',targetCount:9});
 await h.open('p1');assert.match(h.root.innerHTML,/Discover A/);assert.match(h.root.innerHTML,/value="7"/);await h.click('source_manual');assert.match(h.root.innerHTML,/Manual A/);assert.match(h.root.innerHTML,/@creator-a/);
 assert.ok(h.calls.every(([a])=>['screening.status','screening.list'].includes(a)));h.ui.leave();
});
test('configuration and write permissions block programmatic creation and planning as well as buttons',async()=>{
 for(const options of [{connection:{...connection,modelConfigured:false}},{connection:{...connection,discovery:undefined}},{role:{id:'u',role:'viewer'}},{role:{id:'other',role:'member'}}]){
  const h=harness(async()=>run(),options);await h.open();
  if(h.form('create'))await h.submit('create',{brief_override:'Valid brief',targetCount:20});
  await h.click('plan');assert.equal(h.calls.filter(([a])=>!['screening.status','screening.list'].includes(a)).length,0);h.ui.leave();
 }
});
test('discovery creation retries retain request identity and never submit a creator list or forged state',async()=>{
 const h=harness(async a=>{if(a==='screening.create')throw Error('transport');return run();});await h.open();
 for(let i=0;i<2;i++)await h.submit('create',{brief_override:'Speaker brief',targetCount:12});
 const requests=h.calls.filter(([a])=>a==='screening.create').map(([,v])=>v);assert.equal(requests[0].request_id,requests[1].request_id);assert.equal(requests[0].targetCount,12);assert.equal(requests[0].sourceType,'discover');assert.equal(requests[0].input_text,undefined);assert.equal(requests[0].settings,undefined);
 await h.submit('create',{targetCount:13});assert.notEqual(h.calls.filter(([a])=>a==='screening.create')[2][1].request_id,requests[0].request_id);h.ui.leave();
});
test('editing proposals makes no calls and confirmation submits only rubric and search plan before serial advance',async()=>{
 let current=run();const h=harness(async(a,v)=>a==='screening.create'?{...current,status:'needs_plan',rubric:null}:a==='screening.plan'?current:a==='screening.confirm_discovery'?(current={...current,status:'discovering',version:3,settings:{rubric_confirmed:true},discovery:{...current.discovery,phase:'search',planRevision:1}}):a==='screening.advance'?{...current,status:'paused'}:current);
 await h.open();await h.submit('create',{brief_override:'Speaker',targetCount:20});assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,0);
 const before=h.calls.length;h.input('discovery',{query_q_0:' camping speaker review ',query_language_0:'en',query_region_0:'US',query_days_0:90,product:'Edited speaker'});await h.click('add_query');await h.click('remove_query','2');assert.equal(h.calls.length,before);
 await h.submit('discovery');const sent=h.calls.find(([a])=>a==='screening.confirm_discovery')[1];assert.deepEqual(Object.keys(sent).sort(),['rubric','run_id','searchPlan','version']);assert.equal(sent.rubric.product,'Edited speaker');assert.deepEqual(sent.searchPlan.queries[0],{q:'camping speaker review',publishedDays:90,relevanceLanguage:'en',regionCode:'US'});assert.equal(h.jobs.size,1);assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,0);
 await h.next();assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,1);assert.equal(h.jobs.size,0);h.ui.leave();
});
test('pending planning shows a waiting state instead of an editable blank proposal',async()=>{
 const pending=deferred(),h=harness(async a=>a==='screening.create'?run({status:'needs_plan',rubric:null}):pending.promise);await h.open();
 const creating=h.submit('create',{brief_override:'Pending plan',targetCount:2});await flush();assert.match(h.root.innerHTML,/正在整理或保存方案/);assert.equal(h.form('discovery'),null);assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,0);
 pending.resolve(run());await creating;assert.ok(h.form('discovery'));h.ui.leave();
});
test('editing time and locale updates the collapsed scope caption without a server request',async()=>{
 const h=harness();await h.open();await h.click('select','r1');const before=h.calls.length;
 h.input('discovery',{query_days_0:90,query_language_0:'zh-Hant',query_region_0:'GB'});assert.equal(h.control('discovery:scope-0').textContent,'搜索范围：最近 90 天 · zh-Hant · GB');assert.equal(h.calls.length,before);h.ui.leave();
});
test('blank, duplicate and invalid scope drafts never reach confirmation and query controls stay within limits',async()=>{
 for(const values of [{query_q_0:''},{query_q_0:plan().queries[1].q},{query_days_0:29},{query_days_0:30.5},{query_language_0:'zz'},{query_region_0:'ZZ'},{search_rationale:''},{product:''}]){
  const h=harness();await h.open();await h.click('select','r1');await h.submit('discovery',values);assert.equal(h.calls.filter(([a])=>a==='screening.confirm_discovery').length,0,JSON.stringify(values));h.ui.leave();
 }
 const h=harness();await h.open();await h.click('select','r1');for(let i=0;i<8;i++)await h.click('add_query');assert.equal((h.root.innerHTML.match(/<fieldset class="discovery-query"/g)??[]).length,5);
 for(let i=0;i<8;i++)await h.click('remove_query','0');assert.equal((h.root.innerHTML.match(/<fieldset class="discovery-query"/g)??[]).length,1);assert.equal(h.calls.filter(([a])=>a==='screening.confirm_discovery').length,0);h.ui.leave();
});
test('empty-result edits cannot change confirmed rubric or silently exceed the remaining search budget',async()=>{
 const current=run({settings:{rubric_confirmed:true},discovery:{...run().discovery,phase:'empty',planRevision:1,searchCalls:{limit:5,reserved:4,remaining:1,completed:4,unknown:0}}});
 const h=harness(async a=>a==='screening.confirm_discovery'?{...current,status:'discovering'}:current);await h.open();await h.click('select','r1');assert.doesNotMatch(h.root.innerHTML,/name="product"/);assert.match(h.root.innerHTML,/本任务还可预约 1 次/);
 await h.submit('discovery');assert.equal(h.calls.filter(([a])=>a==='screening.confirm_discovery').length,0);
 await h.click('remove_query','1');await h.click('add_query');assert.equal((h.root.innerHTML.match(/<fieldset class="discovery-query"/g)??[]).length,1);
 await h.submit('discovery',{query_q_0:'revised speaker query',product:'Forged changed product'});assert.deepEqual(h.calls.find(([a])=>a==='screening.confirm_discovery')[1].rubric,rubric);h.ui.leave();
});
function pausedDiscovery(extra={}){
 const d=run().discovery;return run({status:'paused',settings:{rubric_confirmed:true},discovery:{...d,phase:'blocked',planRevision:1,errorCode:'YOUTUBE_TIMEOUT',queries:Array.from({length:5},(_,i)=>({id:'q'+i,status:'pending',spec:plan(5).queries[i]})),searchCalls:{limit:5,reserved:1,completed:0,unknown:1,remaining:4},recovery:{resolutions:['retry','skip','finish_searches','partial'],requiresUnknownConfirmation:true,requiresQuerySelection:true},...extra}});
}
test('unknown recovery needs explicit consent and a valid query selection; strict recovery payload has no offset',async()=>{
 const current=pausedDiscovery();const h=harness(async a=>a==='screening.resolve_discovery'?{...current,status:'discovering'}:current);await h.open();await h.click('select','r1');
 await h.click('resolve_retry');assert.equal(h.calls.filter(([a])=>a==='screening.resolve_discovery').length,0);h.check('discovery');await h.click('resolve_retry');assert.equal(h.calls.filter(([a])=>a==='screening.resolve_discovery').length,0);
 h.query('q4',false);await h.click('resolve_retry');const payload=h.calls.find(([a])=>a==='screening.resolve_discovery')[1];assert.deepEqual(Object.keys(payload).sort(),['confirm_unknown','query_ids','resolution','run_id','version']);assert.equal(payload.confirm_unknown,true);assert.deepEqual(payload.query_ids,['q0','q1','q2','q3']);assert.equal(h.jobs.size,1);h.ui.leave();
});
test('partial adoption is an explicit alternative even when no channel has been hydrated',async()=>{
 const current=pausedDiscovery({recovery:{resolutions:['partial'],requiresUnknownConfirmation:true},progress:{hydratedChannels:0}}),h=harness(async a=>a==='screening.resolve_discovery'?{...current,status:'discovering'}:a==='screening.advance'?{...current,status:'needs_confirmation',discovery:{...current.discovery,phase:'empty',recovery:{resolutions:[]}}}:current);
 await h.open();await h.click('select','r1');assert.match(h.root.innerHTML,/只采用已核验的 0 位达人/);await h.click('resolve_partial');const payload=h.calls.find(([a])=>a==='screening.resolve_discovery')[1];assert.equal(payload.resolution,'partial');assert.equal(payload.confirm_unknown,undefined);await h.next();assert.match(h.root.innerHTML,/暂时没有可进入深筛的达人/);assert.equal(h.jobs.size,0);h.ui.leave();
});
test('discovery and screening share one sequential slot and stop before opening another batch',async()=>{
 let count=0;const current=run({status:'discovering',settings:{rubric_confirmed:true}}),h=harness(async a=>a==='screening.advance'?{...current,status:['discovering','running','batch_complete'][count++],version:3+count,total:25,active_until:20}:current);
 await h.open();await h.click('select','r1');assert.equal(h.jobs.size,0);await h.click('continue');for(let i=0;i<3;i++){assert.equal(h.jobs.size,1);await h.next();}assert.equal(h.jobs.size,0);assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,3);assert.equal(h.calls.filter(([a])=>a==='screening.next_batch').length,0);assert.match(h.root.innerHTML,/确认开放下一批/);h.ui.leave();
});
test('leaving during discovery retires repaint and follow-up without mixing project drafts',async()=>{
 const pending=deferred(),current=run({status:'discovering',settings:{rubric_confirmed:true}}),h=harness(async a=>a==='screening.advance'?pending.promise:current);
 await h.open();await h.click('select','r1');await h.click('continue');await h.next();await h.click('continue');assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,1);
 await h.open('p2');h.input('create',{brief_override:'Project B untouched'});pending.resolve({...current,status:'running',candidates:[{body:{channel:{title:'LATE_PROJECT_A'}}}]});await flush();assert.doesNotMatch(h.root.innerHTML,/LATE_PROJECT_A/);assert.equal(h.form('create').elements.brief_override.value,'Project B untouched');assert.equal(h.jobs.size,0);h.ui.leave();
});
test('expired-lease error refreshes the recovery checkpoint once rather than looping on a stale version',async()=>{
 let failed=false;const current=run({status:'discovering',settings:{rubric_confirmed:true}}),paused={...pausedDiscovery(),version:9};
 const h=harness(async a=>{if(a==='screening.advance'){failed=true;throw Object.assign(Error('Unknown search'),{code:'DISCOVERY_OUTCOME_UNKNOWN'});}return failed?paused:current;});
 await h.open();await h.click('select','r1');await h.click('continue');await h.next();assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,1);assert.equal(h.calls.filter(([a])=>a==='screening.get').length,2);assert.equal(h.jobs.size,0);assert.match(h.root.innerHTML,/只采用已核验/);h.ui.leave();
});
test('only completed tasks compact the funnel and reset the detail view key without starting any work',async()=>{
 const current=run({status:'complete',settings:{rubric_confirmed:true},discovery:{...run().discovery,phase:'completed',filtering:{rules:{},passed:0,failed:0,unknown:0,pending:0,decisions:[]}}});
 const h=harness(async()=>current);await h.open();await h.click('select','r1');
 assert.match(h.root.innerHTML,/discovery-progress--complete/);assert.match(h.root.innerHTML,/data-filter-view="page-r1-complete"/);
 const start=h.root.innerHTML.indexOf('discovery-progress--complete'),end=h.root.innerHTML.indexOf('screening-controls',start),summary=h.root.innerHTML.slice(start,end);
 assert.match(summary,/展开过滤明细/);assert.doesNotMatch(summary,/filter-kpis|<details[^>]*\bopen\b/);
 assert.ok(h.calls.every(([action])=>['screening.status','screening.list','screening.get'].includes(action)));h.ui.leave();
 const pending=harness(async()=>({...current,status:'running'}));await pending.open();await pending.click('select','r1');
 assert.doesNotMatch(pending.root.innerHTML,/discovery-progress--complete/);assert.match(pending.root.innerHTML,/filter-kpis/);pending.ui.leave();
});

test('real service accepts frontend discovery confirmation and reaches a zero-result checkpoint without searching before consent',()=>withScreeningDb(async ctx=>{
 let searches=0,models=0;const runtime={youtubeKey:'SYNTHETIC_YT_KEY',modelKey:'SYNTHETIC_MODEL_KEY',modelName:'synthetic-model',fetcher:async(url,init)=>{
  if(String(url).includes('api.deepseek.com')){models++;assert.ok(JSON.parse(init.body).messages[0].content.includes(DISCOVERY_PLANNER_PROMPT));return Response.json({choices:[{message:{content:JSON.stringify({rubric:{...rubric,hard_filters:{}},searchPlan:plan(1)})}}]});}
  assert.match(String(url),/www.googleapis.com\/youtube\/v3\/search\?/);searches++;return Response.json({items:[]});
 }};
 const serverConnection=await operate(ctx.db,ctx.actor,'screening.status',{},runtime);
 const project=ctx.sqlite.prepare('SELECT * FROM crm_projects WHERE id=?').get(ctx.project.id);
 const h=harness((a,v)=>operate(ctx.db,ctx.actor,a,v,runtime),{projects:[project],role:ctx.actor,connection:serverConnection});const dom=installAgentDom(document);await h.open(ctx.project.id);await h.submit('create',{brief_override:'Portable speaker outdoor review',targetCount:3});assert.equal(models,1);assert.equal(searches,0);assert.match(h.root.innerHTML,/确认标准与找人方案/);
 await h.click('agent_task');assert.match(dom.current.content.innerHTML,/synthetic-model|模型响应记录/);assert.equal(searches,0);dom.current.oncancel({preventDefault(){}});
 await h.submit('discovery');assert.equal(searches,0);for(let i=0;i<5&&h.jobs.size;i++)await h.next();assert.equal(searches,1);assert.equal(models,1);assert.match(h.root.innerHTML,/暂时没有可进入深筛的达人/);assert.match(h.root.innerHTML,/调整剩余搜索词/);assert.equal(h.jobs.size,0);
 await h.click('agent_task');assert.match(dom.current.content.innerHTML,/搜索结果已保存/);assert.match(dom.current.content.innerHTML,/本轮没有可入队频道/);assert.match(dom.current.content.innerHTML,/搜索已预约 1 \/ 5 次/);assert.equal(searches,1);assert.equal(models,1);h.ui.leave();
}));

test('connection and workflow disclosures stay folded while configuration issues remain visible',async()=>{
 const h=harness();await h.open();
 assert.match(h.root.innerHTML,/<details class="panel screening-connection" ><summary/);
 assert.match(h.root.innerHTML,/data-tone="success"[^>]*>[\s\S]*?服务已配置 · synthetic-model/);
 assert.match(h.root.innerHTML,/<details class="panel"><summary>了解筛选流程<\/summary>/);
 assert.doesNotMatch(h.root.innerHTML,/data-agent-section="flow"/);
 assert.ok(h.calls.every(([a])=>['screening.status','screening.list'].includes(a)));h.ui.leave();
 const missing=harness(undefined,{connection:{...connection,modelConfigured:false}});await missing.open();
 assert.match(missing.root.innerHTML,/<details class="panel screening-connection" open>/);
 assert.match(missing.root.innerHTML,/真实筛选暂不能开始/);missing.ui.leave();
 const failed=harness(()=>run({settings:{plan_error:'MODEL_AUTH_ERROR'}}));await failed.open();await failed.click('select','r1');
 assert.match(failed.root.innerHTML,/<details class="panel screening-connection" open>/);
 assert.match(failed.root.innerHTML,/服务请求需处理/);
 assert.ok(failed.calls.every(([a])=>['screening.status','screening.list','screening.get'].includes(a)));failed.ui.leave();
});

test('history formats labels but retains raw timestamps, task identity and read-only selection',async()=>{
 const raw='2026-11-24T03:24:14.931Z';
 const h=harness(undefined,{items:[{id:'r1',status:'complete',created_at:raw}]});await h.open();
 const match=h.root.innerHTML.match(/<button[^>]*data-screening-action="select"[^>]*>[^<]*<\/button>/)?.[0];
 assert.ok(match);assert.ok(match.includes('data-candidate="r1"'));assert.ok(match.includes(`title="${raw}"`));
 assert.match(match,/>任务完成 · 11-\d{2} \d{2}:\d{2}<\/button>/);
 assert.ok(!match.split('>')[1].includes(raw));
 await h.click('select','r1');assert.deepEqual(h.calls.find(([a])=>a==='screening.get')[1],{run_id:'r1',sort:'recommendation',offset:0});
 assert.ok(h.calls.every(([a])=>['screening.status','screening.list','screening.get'].includes(a)));h.ui.leave();
});
