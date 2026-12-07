import { createIntegrationsUI } from '../public/crm-integrations.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { projectRows,projectMetrics,renderProjectWorkspace,parseProjectRoute,parseCreatorRoute,projectTabs } from '../public/crm-projects.mjs';
import { createDiscoveryWorkspace,parseDiscoveryRoute,discoveryHash } from '../public/discovery-workspace.mjs';
function state(){return {me:{id:'me',name:'Me',role:'admin'},members:[{id:'me',name:'Me',role:'admin',active:1},{id:'other',name:'Other',role:'member',active:1}],
  projects:[{id:'pa',name:'Campaign A',brief:'Brief A',owner_id:'me',status:'进行中'},{id:'pb',name:'Campaign B',brief:'Private B brief',owner_id:'other'}],
  creators:[{id:'c',name:'Shared creator',platform:'YouTube',handle:'shared',country:'US',owner_id:'other',email:'public@example.test',note:'Shared note'}, {id:'dnc',name:'Do not contact',platform:'YouTube',handle:'blocked',owner_id:'me',do_not_contact:1}],
  links:[{id:'la',creator_id:'c',project_id:'pa',owner_id:'other',status:'待联系',quote:'800',currency:'USD',note:'A note',next_followup:'2026-11-09',version:1},
    {id:'lb',creator_id:'c',project_id:'pb',owner_id:'me',status:'已合作',quote:'1200',currency:'USD',note:'B only note',next_followup:'2026-11-08',version:1},
    {id:'ld',creator_id:'dnc',project_id:'pa',owner_id:'me',status:'待联系',next_followup:'2026-11-01',version:1}],archivedLinks:[],serverTime:new Date().toISOString()};}
function harness(fetchActivity=async pid=>({items:[{id:pid+'-event',creator_id:'c',project_id:pid,actor_id:'me',body:pid+' timeline',kind:'note'}],nextOffset:null})){
  const nodes=new Map(),handlers=new Map(),windows=new Map(),requests=[],screenCalls=[],data=state();
  const node=selector=>{if(!nodes.has(selector))nodes.set(selector,{innerHTML:'',textContent:'',disabled:false,classList:{add(){},remove(){}},addEventListener(){},showModal(){},close(){},querySelector(){return null;},focus(){},setSelectionRange(){}});return nodes.get(selector);};
  const document={querySelector:node,addEventListener(type,fn){handlers.set(type,fn);}};
  const location={value:'#overview',get hash(){return this.value;},set hash(v){this.value=v.startsWith('#')?v:'#'+v;}};
  const context=vm.createContext({document,location,window:{addEventListener:(n,fn)=>windows.set(n,fn),matchMedia:()=>({matches:false}),scrollTo(){}},
    setTimeout:()=>1,clearTimeout(){},Date,Intl,URL,Response,
    FormData:class{constructor(form){this.values=Object.entries(form.values??{});}*[Symbol.iterator](){yield* this.values;}},
    renderProjectWorkspace,parseProjectRoute,parseCreatorRoute,projectTabs,
    createDiscoveryWorkspace,parseDiscoveryRoute,discoveryHash,
    createIntegrationsUI, createMailUI:()=>({loadStatus:async()=>{},afterRender(){},loadCreator(){},handleReturn(){},creatorPanel:()=>''}),
    createScreeningUI:()=>({leave(){},open:(...args)=>screenCalls.push(args),render:()=>'',afterRender(){}}),
    fetch:async(url,options)=>{requests.push({url,options});if(options?.method==='POST'){const {action,input}=JSON.parse(options.body);if(action==='project.save'&&!input.id){const id='new-project-'+data.projects.length;data.projects.push({...input,id});return Response.json({id});}}const q=new URL(url,'http://local.test').searchParams;if(q.get('action')==='activities')return Response.json({items:[],nextOffset:null});if(q.get('action')==='project.activities')return Response.json(await fetchActivity(q.get('project_id'),q.get('offset')));return Response.json(data);}
  });
  const source=readFileSync(new URL('../public/crm.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'').replace(/\nstart\(\);\s*$/,'');
  vm.runInContext(source+`\n globalThis.frontend={start,go,render,showProjectTab,loadProjectActivities,projectAddForm,projectForm,archiveLinkForm,recordForm,setData:value=>{data=value;},get:()=>({view,selectedId,projectTab,projectActivity})};`,context);
  context.frontend.setData(data);
  const click=async dataset=>handlers.get('click')({target:{dataset,id:'',closest(){return this;},hasAttribute(){return false;}}});
  return {api:context.frontend,data,node,requests,screenCalls,location,click,input:target=>handlers.get('input')({target}),change:target=>handlers.get('change')({target}),submit:target=>handlers.get('submit')({target,preventDefault(){}}),hashchange:()=>windows.get('hashchange')()};
}
test('default entry and browser navigation retain discovery source and every legacy workspace destination',async()=>{
 const h=harness();for(const c of h.data.creators)c.updated_at='2026-11-23T00:00:00Z';h.location.hash='';await h.api.start();assert.equal(h.api.get().view,'discovery');
 const nav=h.node('#nav').innerHTML;assert.ok(nav.indexOf('data-nav="discovery"')<nav.indexOf('data-nav="overview"'));for(const key of ['overview','creators','projects','mail','followups','settings'])assert.ok(nav.includes(`data-nav="${key}"`));
 for(const [hash,pid,source] of [['#discovery/pa?source=nox','pa','nox'],['#discovery/pb','pb','nox'],['#discovery/pa?source=discover','pa','discover'],['#discovery/pa?source=nox','pa','nox']]){
  h.location.hash=hash;h.hashchange();assert.equal(h.api.get().view,'discovery');assert.equal(h.api.get().selectedId,pid);assert.equal(h.screenCalls.at(-1)[0],pid);assert.equal(h.screenCalls.at(-1)[1].sourceType,source);assert.equal(h.screenCalls.at(-1)[1].embedded,true);
 }
 await h.click({nav:'overview'});assert.equal(h.api.get().view,'overview');
 await h.click({nav:'discovery'});assert.equal(h.api.get().view,'discovery');assert.equal(h.screenCalls.at(-1)[1].sourceType,'nox');
 h.location.hash='#screening/pa';h.hashchange();assert.equal(h.api.get().view,'screening');assert.equal(h.screenCalls.at(-1)[1].sourceType,'discover');
 h.location.hash='#overview';h.hashchange();assert.equal(h.api.get().view,'overview');
 const broken=harness();broken.location.hash='#screening/%XX';await broken.api.start();assert.equal(broken.api.get().view,'discovery');assert.doesNotMatch(broken.node('#app').innerHTML,/先登录/);
});
test('creating a project from discovery returns to the selected source without leaking navigation fields to API',async()=>{
 const h=harness();h.api.go('discovery','pa','nox');h.api.projectForm('','nox');assert.match(h.node('#modal').innerHTML,/data-return-discovery="nox"/);
 const makeForm=extra=>({dataset:{action:'project.save',...extra},values:{name:'New synthetic project',owner_id:'me',brief:'New project brief'},querySelector:()=>({disabled:false,textContent:''})});
 await h.submit(makeForm({returnDiscovery:'nox'}));assert.equal(h.api.get().view,'discovery');assert.equal(h.api.get().selectedId,'new-project-2');assert.equal(h.screenCalls.at(-1)[1].sourceType,'nox');
 const payload=JSON.parse(h.requests.find(r=>r.options?.method==='POST').options.body);assert.equal(payload.input.returnDiscovery,undefined);assert.equal(payload.input.sourceType,undefined);
 await h.submit(makeForm({}));assert.equal(h.api.get().view,'project');assert.equal(h.api.get().selectedId,'new-project-3');
});
test('project detail back restores the original project filters and page',async()=>{
  const h=harness();h.data.links=Array.from({length:30},(_,i)=>({...h.data.links[0],id:'la-'+String(i).padStart(2,'0')}));
  await h.click({openProject:'pa'});await h.click({projectTab:'creators'});
  h.input({id:'projectSearch',value:'Shared',selectionStart:6});h.change({id:'projectStatus',value:'待联系'});h.change({id:'projectOwner',value:'other'});await h.click({projectPage:'2'});
  await h.click({detail:'c'});assert.match(h.node('#app').innerHTML,/data-return-project="pa"/);assert.match(h.location.hash,/project=pa/);
  await h.click({returnProject:'pa'});const html=h.node('#app').innerHTML;
  assert.equal(h.api.get().view,'project');assert.equal(h.api.get().selectedId,'pa');assert.equal(h.api.get().projectTab,'creators');
  assert.match(html,/value="Shared"/);assert.match(html,/other" selected/);assert.match(html,/2 \/ 2/);
});
test('browser back restores project filters and a direct shared detail keeps its source project',async()=>{
  const h=harness();await h.click({openProject:'pa'});await h.click({projectTab:'creators'});h.input({id:'projectSearch',value:'Shared',selectionStart:6});await h.click({detail:'c'});
  h.location.hash='#project/pa/creators';h.hashchange();assert.match(h.node('#app').innerHTML,/value="Shared"/);
  const fresh=harness();fresh.location.hash='#creator/c?project=pa';await fresh.api.start();assert.match(fresh.node('#app').innerHTML,/data-return-project="pa"/);
});
test('opening another project or a global detail does not reuse an unrelated source project',async()=>{
  const h=harness();await h.click({openProject:'pa'});await h.click({detail:'c'});await h.click({openProject:'pb'});await h.click({detail:'c'});
  assert.match(h.node('#app').innerHTML,/data-return-project="pb"/);assert.doesNotMatch(h.node('#app').innerHTML,/data-return-project="pa"/);
  h.api.go('creators');await h.click({detail:'c'});assert.doesNotMatch(h.node('#app').innerHTML,/data-return-project=/);
});
test('project route supports direct tabs and safely rejects malformed or foreign routes',()=>{
  assert.deepEqual(parseProjectRoute('project/abc/creators'),{id:'abc',tab:'creators'});
  assert.deepEqual(parseProjectRoute('project/abc'),{id:'abc',tab:'overview'});
  for(const h of ['project/%XX','project/a/missing','creator/a','project/a/creators/other'])assert.equal(parseProjectRoute(h),null);
  assert.deepEqual(parseCreatorRoute('creator/c?project=pa'),{id:'c',projectId:'pa'});assert.deepEqual(parseCreatorRoute('creator/c'),{id:'c',projectId:''});assert.equal(parseCreatorRoute('creator/%XX'),null);
});
test('project table displays only the selected project cooperation, including its actual owner and quote',async()=>{
  const h=harness();await h.click({openProject:'pa'});await h.click({projectTab:'creators'});
  const html=h.node('#app').innerHTML;assert.match(html,/Campaign A/);assert.match(html,/USD 800/);assert.match(html,/A note/);assert.match(html,/Other/);
  for(const absent of ['USD 1200','B only note','Private B brief','data-delete='])assert.ok(!html.includes(absent));
  assert.match(html,/移出本项目/);assert.match(html,/data-screening-project="pa"/);assert.equal(h.api.get().view,'project');
});
test('project search and status are evaluated on that project link rather than another project',()=>{
  const s=state();assert.equal(projectRows(s,'pa',{status:'已合作'}).length,0);assert.equal(projectRows(s,'pa',{query:'B only note'}).length,0);
  assert.equal(projectRows(s,'pa',{owner:'other'}).length,1);assert.equal(projectRows(s,'pa',{owner:'me'})[0].creator.id,'dnc');
  const m=projectMetrics(s,'pa','2026-11-09');assert.equal(m.total,2);assert.equal(m.cooperated,0);assert.equal(m.due,1);assert.equal(m.overdue,0);assert.equal(m.tasks.length,1);
});
test('project record form fixes the project and does not offer general or another project communication',async()=>{
  const h=harness();await h.click({openProject:'pa'});await h.click({projectRecord:'la'});
  const html=h.node('#modal').innerHTML;assert.match(html,/value="pa"/);assert.match(html,/仅记录到本项目/);assert.ok(!html.includes('value="pb"'));assert.ok(!html.includes('通用记录'));
});
test('remove confirmation submits only the selected project link; global deletion remains separate',async()=>{
  const h=harness();await h.click({openProject:'pa'});await h.click({archiveLink:'la'});
  const html=h.node('#modal').innerHTML;assert.match(html,/data-action="link.archive"/);assert.match(html,/data-id="la"/);assert.match(html,/name="project_id" value="pa"/);assert.ok(!html.includes('creator.delete'));assert.match(html,/历史报价与沟通记录都会保留/);
});
test('restore is available in the removed list while active counters and reminders exclude removed links',async()=>{
  const h=harness(),removed=h.data.links.shift();removed.archived_at='2026-11-09T00:00:00Z';removed.version=2;h.data.archivedLinks.push(removed);
  await h.click({openProject:'pa'});assert.equal(projectMetrics(h.data,'pa','2026-11-09').due,0);
  await h.click({projectTab:'removed'});assert.match(h.node('#app').innerHTML,/恢复到本项目/);assert.match(h.node('#app').innerHTML,/USD 800/);
  await h.click({restoreLink:'la'});assert.match(h.node('#modal').innerHTML,/data-action="link.restore"/);assert.match(h.node('#modal').innerHTML,/重新安排/);
});
test('direct project URL restores its tab on first load and browser navigation',async()=>{
  const h=harness();h.location.hash='#project/pb/followups';await h.api.start();assert.equal(h.api.get().selectedId,'pb');assert.equal(h.api.get().projectTab,'followups');
  h.location.hash='#project/pa/creators';h.hashchange();assert.equal(h.api.get().selectedId,'pa');assert.equal(h.api.get().projectTab,'creators');assert.match(h.node('#app').innerHTML,/USD 800/);
});
test('a late communication response from project A cannot overwrite project B timeline',async()=>{
  let finish;const h=harness(pid=>pid==='pa'?new Promise(resolve=>{finish=resolve;}):Promise.resolve({items:[{id:'b-event',body:'B timeline',creator_id:'c',actor_id:'me',kind:'note'}],nextOffset:null}));
  h.api.go('project','pa');const pending=h.api.loadProjectActivities();h.api.go('project','pb');await h.api.loadProjectActivities();
  finish({items:[{id:'old-event',body:'Old A data',creator_id:'c',actor_id:'me'}],nextOffset:50});await pending;
  assert.equal(h.api.get().projectActivity.items[0].body,'B timeline');assert.equal(h.api.get().projectActivity.nextOffset,null);
});
test('team viewers can read the project but do not see project write actions',async()=>{
  const h=harness();h.data.me.role='viewer';await h.click({openProject:'pa'});await h.click({projectTab:'creators'});
  const html=h.node('#app').innerHTML;for(const absent of ['data-archive-link','data-edit-link','data-project-add','data-project-record'])assert.ok(!html.includes(absent));
});
test('project names, brief and cooperation notes render as text',async()=>{
  const h=harness();h.data.projects[0].brief='<img src=x onerror=alert(1)>';h.data.links[0].note='<script>bad()</script>';
  await h.click({openProject:'pa'});assert.ok(!h.node('#app').innerHTML.includes('<img'));assert.match(h.node('#app').innerHTML,/&lt;img/);
  await h.click({projectTab:'creators'});assert.ok(!h.node('#app').innerHTML.includes('<script>'));assert.match(h.node('#app').innerHTML,/&lt;script/);
});
test('project owners see link and follow-up controls consistently across overview, followups and detail',async()=>{
  const h=harness();
  // me is a non-admin member who owns project pa, but does NOT own creator c or link la.
  h.data.me={id:'me',name:'Me',role:'member'};
  h.data.members=[{id:'me',name:'Me',role:'member',active:1},{id:'other',name:'Other',role:'member',active:1}];
  h.data.projects=[{id:'pa',name:'Campaign A',brief:'Brief A',owner_id:'me',status:'进行中'},{id:'pb',name:'Campaign B',brief:'Brief B',owner_id:'other',status:'进行中'}];
  h.data.creators=[
    {id:'c',name:'Shared creator',platform:'YouTube',handle:'shared',owner_id:'other',updated_at:'2026-11-23T00:00:00Z'},
    {id:'mine',name:'My creator',platform:'YouTube',handle:'mine',owner_id:'me',updated_at:'2026-11-23T00:00:00Z'}
  ];
  h.data.links=[
    {id:'la',creator_id:'c',project_id:'pa',owner_id:'other',status:'待联系',next_followup:'2026-01-01',version:1},
    {id:'lb',creator_id:'c',project_id:'pb',owner_id:'other',status:'待联系',next_followup:'2026-01-01',version:1},
    {id:'lc',creator_id:'mine',project_id:'pb',owner_id:'other',status:'待联系',next_followup:'2026-01-01',version:1}
  ];
  h.api.go('overview');
  const overviewHtml=h.node('#app').innerHTML;
  assert.match(overviewHtml,/data-record="c" data-project="pa"/);
  assert.doesNotMatch(overviewHtml,/data-record="c" data-project="pb"/);
  assert.match(overviewHtml,/data-record="mine" data-project="pb"/);

  h.api.go('followups');
  await h.click({taskFilter:'all'});
  const followupsHtml=h.node('#app').innerHTML;
  assert.match(followupsHtml,/data-edit-link="la"/);
  assert.match(followupsHtml,/data-record="c" data-project="pa"/);
  assert.doesNotMatch(followupsHtml,/data-edit-link="lb"/);
  assert.doesNotMatch(followupsHtml,/data-edit-link="lc"/);
  assert.match(followupsHtml,/data-record="mine" data-project="pb"/);

  h.api.go('detail','c');
  const detailHtml=h.node('#app').innerHTML;
  assert.match(detailHtml,/data-record="c"/);
  assert.match(detailHtml,/data-edit-link="la"/);
  assert.doesNotMatch(detailHtml,/data-edit-link="lb"/);
});
test('search inputs defer updates during IME composition and update only the results container when present',async()=>{
  const handlers=new Map(),windows=new Map(),requests=[];
  const resultsNode={innerHTML:''},countNode={textContent:''},projectResultsNode={innerHTML:''};
  const appNode={innerHTML:'',addEventListener(){},querySelector(sel){
    if(sel==='[data-creator-results]')return resultsNode;
    if(sel==='[data-creator-count]')return countNode;
    if(sel==='[data-project-roster-results]')return projectResultsNode;
    return null;
  }};
  const nodes=new Map([['#app',appNode]]);
  const node=selector=>{if(!nodes.has(selector))nodes.set(selector,{innerHTML:'',textContent:'',disabled:false,classList:{add(){},remove(){}},addEventListener(){},showModal(){},close(){},querySelector(){return null;},focus(){},setSelectionRange(){}});return nodes.get(selector);};
  const data=state();
  data.creators.forEach(c=>{c.updated_at='2026-11-23T00:00:00Z';});
  const context=vm.createContext({
    document:{querySelector:node,addEventListener(type,fn){handlers.set(type,fn);},createElement(){return {click(){}}; }},
    location:{hash:'#creators'},
    window:{addEventListener:(n,fn)=>windows.set(n,fn),matchMedia:()=>({matches:false}),scrollTo(){}},
    setTimeout:()=>1,clearTimeout(){},Date,Intl,URL,Response,Blob,
    renderProjectWorkspace,parseProjectRoute,parseCreatorRoute,projectTabs,
    createDiscoveryWorkspace,parseDiscoveryRoute,discoveryHash,
    csvText:rows=>rows.map(r=>r.join(',')).join('\n'),csvHeaders:['达人名称'],
    createIntegrationsUI, createMailUI:()=>({loadStatus:async()=>{},afterRender(){},loadCreator(){},handleReturn(){},creatorPanel:()=>''}),
    createScreeningUI:()=>({leave(){},open(){},render:()=>'',afterRender(){}}),
    fetch:async(url,options)=>{requests.push({url,options});return Response.json(data);}
  });
  const source=readFileSync(new URL('../public/crm.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'').replace(/\nstart\(\);\s*$/,'');
  vm.runInContext(source+`\n globalThis.frontend={go,render,setData:v=>{data=v;},get:()=>({query,projectQuery})};`,context);
  context.frontend.setData(data);

  // Global creators search: IME composition does not mutate results; compositionend updates only resultsNode.
  context.frontend.go('creators');
  const appBefore=appNode.innerHTML;
  handlers.get('compositionstart')({target:{id:'search'}});
  handlers.get('input')({target:{id:'search',value:'zh'},isComposing:true});
  assert.equal(context.frontend.get().query,'');
  assert.equal(resultsNode.innerHTML,'');
  handlers.get('compositionend')({target:{id:'search',value:'Shared'}});
  assert.equal(context.frontend.get().query,'Shared');
  assert.equal(appNode.innerHTML,appBefore,'full #app DOM must stay intact during search input');
  assert.match(resultsNode.innerHTML,/Shared creator/);
  assert.doesNotMatch(resultsNode.innerHTML,/Do not contact/);
  assert.equal(countNode.textContent,'1 位达人');

  // Project roster search: IME composition protected + partial update only.
  context.frontend.go('project','pa','creators');
  const projectAppBefore=appNode.innerHTML;
  handlers.get('compositionstart')({target:{id:'projectSearch'}});
  handlers.get('input')({target:{id:'projectSearch',value:'do'},isComposing:true});
  assert.equal(context.frontend.get().projectQuery,'');
  assert.equal(projectResultsNode.innerHTML,'');
  handlers.get('compositionend')({target:{id:'projectSearch',value:'A note'}});
  assert.equal(context.frontend.get().projectQuery,'A note');
  assert.equal(appNode.innerHTML,projectAppBefore,'full #app DOM must stay intact during project search');
  assert.match(projectResultsNode.innerHTML,/Shared creator/);
  assert.doesNotMatch(projectResultsNode.innerHTML,/Do not contact/);
});
test('exportCsv audits via lightweight export.csv_audit without calling full export',async()=>{
  const h=harness();
  const actions=[],downloads=[];
  const origFetch=h.api;
  assert.ok(origFetch);
  // Build a focused harness with download + POST spy.
  const handlers=new Map(),nodes=new Map();
  const node=selector=>{if(!nodes.has(selector))nodes.set(selector,{innerHTML:'',textContent:'',disabled:false,classList:{add(){},remove(){}},addEventListener(){},showModal(){},close(){},querySelector(){return null;}});return nodes.get(selector);};
  const data=state();
  const context=vm.createContext({
    document:{querySelector:node,addEventListener(type,fn){handlers.set(type,fn);},createElement(){return {click(){downloads.push(this.download);}}; }},
    location:{hash:'#creators'},
    window:{addEventListener(){},matchMedia:()=>({matches:false}),scrollTo(){}},
    setTimeout:()=>1,clearTimeout(){},Date,Intl,Response,Blob,
    URL:{createObjectURL:()=>'blob:csv',revokeObjectURL(){}},
    renderProjectWorkspace,parseProjectRoute,parseCreatorRoute,projectTabs,
    createDiscoveryWorkspace,parseDiscoveryRoute,discoveryHash,
    csvText:rows=>rows.map(r=>r.join(',')).join('\n'),csvHeaders:['达人名称','平台','平台账号','主页链接','邮箱','国家或地区','内容领域','粉丝量','联系方式来源','备注'],
    createIntegrationsUI, createMailUI:()=>({loadStatus:async()=>{},afterRender(){},loadCreator(){},handleReturn(){},creatorPanel:()=>''}),
    createScreeningUI:()=>({leave(){},open(){},render:()=>'',afterRender(){}}),
    fetch:async(_url,options)=>{if(options?.method==='POST'){const body=JSON.parse(options.body);actions.push(body.action);return Response.json({audited:true});}return Response.json(data);}
  });
  const source=readFileSync(new URL('../public/crm.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'').replace(/\nstart\(\);\s*$/,'');
  vm.runInContext(source+`\n globalThis.frontend={setData:v=>{data=v;}};`,context);
  context.frontend.setData(data);
  await handlers.get('click')({target:{id:'exportCsv',dataset:{},closest(){return this;},hasAttribute(){return false;}}});
  assert.deepEqual(actions,['export.csv_audit']);
  assert.equal(downloads.length,1);
  assert.match(downloads[0],/^达人名单-/);
});
