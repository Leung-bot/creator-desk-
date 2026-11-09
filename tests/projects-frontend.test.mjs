import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { projectRows,projectMetrics,renderProjectWorkspace,parseProjectRoute,parseCreatorRoute,projectTabs } from '../public/crm-projects.mjs';
function state(){return {me:{id:'me',name:'Me',role:'admin'},members:[{id:'me',name:'Me',role:'admin',active:1},{id:'other',name:'Other',role:'member',active:1}],
  projects:[{id:'pa',name:'Campaign A',brief:'Brief A',owner_id:'me',status:'进行中'},{id:'pb',name:'Campaign B',brief:'Private B brief',owner_id:'other'}],
  creators:[{id:'c',name:'Shared creator',platform:'YouTube',handle:'shared',country:'US',owner_id:'other',email:'public@example.test',note:'Shared note'}, {id:'dnc',name:'Do not contact',platform:'YouTube',handle:'blocked',owner_id:'me',do_not_contact:1}],
  links:[{id:'la',creator_id:'c',project_id:'pa',owner_id:'other',status:'待联系',quote:'800',currency:'USD',note:'A note',next_followup:'2026-11-09',version:1},
    {id:'lb',creator_id:'c',project_id:'pb',owner_id:'me',status:'已合作',quote:'1200',currency:'USD',note:'B only note',next_followup:'2026-11-08',version:1},
    {id:'ld',creator_id:'dnc',project_id:'pa',owner_id:'me',status:'待联系',next_followup:'2026-11-01',version:1}],archivedLinks:[],serverTime:new Date().toISOString()};}
function harness(fetchActivity=async pid=>({items:[{id:pid+'-event',creator_id:'c',project_id:pid,actor_id:'me',body:pid+' timeline',kind:'note'}],nextOffset:null})){
  const nodes=new Map(),handlers=new Map(),windows=new Map(),requests=[],data=state();
  const node=selector=>{if(!nodes.has(selector))nodes.set(selector,{innerHTML:'',textContent:'',disabled:false,classList:{add(){},remove(){}},addEventListener(){},showModal(){},close(){},querySelector(){return null;},focus(){},setSelectionRange(){}});return nodes.get(selector);};
  const document={querySelector:node,addEventListener(type,fn){handlers.set(type,fn);}};
  const location={value:'#overview',get hash(){return this.value;},set hash(v){this.value=v.startsWith('#')?v:'#'+v;}};
  const context=vm.createContext({document,location,window:{addEventListener:(n,fn)=>windows.set(n,fn),matchMedia:()=>({matches:false}),scrollTo(){}},
    setTimeout:()=>1,clearTimeout(){},Date,Intl,URL,Response,
    renderProjectWorkspace,parseProjectRoute,parseCreatorRoute,projectTabs,
    createMailUI:()=>({loadStatus:async()=>{},afterRender(){},loadCreator(){},handleReturn(){},creatorPanel:()=>''}),
    createScreeningUI:()=>({leave(){},open(){},render:()=>'',afterRender(){}}),
    fetch:async(url,options)=>{requests.push({url,options});const q=new URL(url,'http://local.test').searchParams;if(q.get('action')==='activities')return Response.json({items:[],nextOffset:null});if(q.get('action')==='project.activities')return Response.json(await fetchActivity(q.get('project_id'),q.get('offset')));return Response.json(data);}
  });
  const source=readFileSync(new URL('../public/crm.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'').replace(/\nstart\(\);\s*$/,'');
  vm.runInContext(source+`\n globalThis.frontend={start,go,render,showProjectTab,loadProjectActivities,projectAddForm,archiveLinkForm,recordForm,setData:value=>{data=value;},get:()=>({view,selectedId,projectTab,projectActivity})};`,context);
  context.frontend.setData(data);
  const click=async dataset=>handlers.get('click')({target:{dataset,id:'',closest(){return this;},hasAttribute(){return false;}}});
  return {api:context.frontend,data,node,requests,location,click,input:target=>handlers.get('input')({target}),change:target=>handlers.get('change')({target}),hashchange:()=>windows.get('hashchange')()};
}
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
