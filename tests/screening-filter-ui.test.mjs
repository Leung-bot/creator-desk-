import test from 'node:test';
import assert from 'node:assert/strict';
import { discoveryMetrics, completedDiscoverySummary, filterProgress, formatFilterNumber, formatCompactFilterNumber, hardFilterTags, handleFilterClick, handleFilterKeydown, captureFilterViews, restoreFilterViews } from '../public/screening-criteria.mjs';

const id=n=>'UC'+String(n).padStart(22,'0');
const row=(n,status,checks=[])=>({channelId:id(n),status,checks});
const check=(key,actual,expected,status='pass')=>({key,actual,expected,status});
const filtering=()=>({rules:{min_subscribers:100000,max_subscribers:500000,min_average_views:10000,declared_countries:['US']},passed:1,failed:1,unknown:1,pending:1,checkedViews:1,decisions:[
  row(1,'fail',[check('min_subscribers',4580000,100000),check('max_subscribers',4580000,500000,'fail'),check('declared_countries','US',['US'])]),
  row(2,'pass',[check('min_subscribers',100000,100000),check('max_subscribers',100000,500000),check('min_average_views',13974.7,10000),check('declared_countries','US',['US'])]),
  row(3,'unknown',[check('min_subscribers',144000,100000),check('declared_countries',null,['US'],'unknown')]),
  row(4,'pending',[check('min_subscribers',120000,100000),check('declared_countries','US',['US'])]),
]});

test('the six KPI cells and compact rules preserve saved counts without inventing legacy values',()=>{
  const html=discoveryMetrics({searchCalls:{reserved:5,limit:5,completed:5,unknown:0,remaining:0},statistics:{uniqueChannels:155,admitted:10},targetCount:10,filtering:{...filtering(),passed:10,failed:122,unknown:8,pending:15}});
  assert.equal((html.match(/class="filter-kpi"/g)||[]).length,6);
  for(const label of ['搜索次数','独立频道','硬条件通过','不达标排除','缺数据','未查播放'])assert.ok(html.includes(`<dt>${label}</dt>`));
  for(const number of [155,10,122,8,15])assert.ok(html.includes(`<dd>${number}</dd>`));
  assert.equal((html.match(/class="filter-rule"/g)||[]).length,3);
  assert.match(html,/100,000–500,000/);assert.match(html,/近 10 条均播 ≥ 10,000/);
  const legacy=discoveryMetrics({searchCalls:{reserved:0,limit:5},statistics:{uniqueChannels:0},targetCount:10});
  assert.match(legacy,/<dt>硬条件通过<\/dt><dd>—<\/dd>/);
  assert.match(discoveryMetrics({searchCalls:{unknown:1}}),/搜索结果未知 1/);
  assert.equal(hardFilterTags({}), '');assert.match(hardFilterTags({min_subscribers:0}),/≥ 0/);
});

test('the evidence is a bounded table with four accessible state tabs and specific failed reasons',()=>{
  const data=filtering(),before=structuredClone(data),html=filterProgress(data,{viewKey:'saved-run',candidates:[{channel_id:id(2),body:{channel:{title:'Patty <Alonso>'}}}]});
  assert.deepEqual(data,before);assert.doesNotMatch(html,/<ul|<li/);
  assert.equal((html.match(/role="tab"/g)||[]).length,4);
  assert.equal((html.match(/data-filter-row=/g)||[]).length,4);
  assert.match(html,/全部<span class="filter-tab-count">4/);assert.match(html,/不达标<span class="filter-tab-count">1/);
  assert.match(html,/data-filter-scroll role="tabpanel"/);assert.match(html,/scope="col"/);
  assert.match(html,/Patty &lt;Alonso&gt;/);assert.match(html,/title="4,580,000">4.58M/);assert.match(html,/title="13,974.7">14.0K/);
  assert.match(html,/订阅 &gt; 500,000/);assert.doesNotMatch(html,/实测|订阅数下限：|要求 100000/);
  assert.match(html,/地区未公开/);assert.match(html,/播放尚未核验/);
  assert.match(html,/data-status="pass"/);assert.match(html,/data-status="fail"/);assert.match(html,/data-status="unknown"/);
  assert.match(html,/target="_blank" rel="noopener noreferrer"/);
  assert.ok(html.indexOf(id(1))<html.indexOf(id(2)),'Presentation keeps the saved order');
});

test('completed tasks default to a single summary with all six counts and no nested KPI boxes',()=>{
  const data=filtering(),discovery={searchCalls:{reserved:5,limit:5},statistics:{uniqueChannels:155},filtering:{...data,passed:10,failed:122,unknown:8,pending:15}};
  const html=filterProgress(discovery.filtering,{compact:true,discovery,viewKey:'page-run-complete'});
  assert.match(html,/class="discovery-summary-strip"/);assert.match(html,/展开过滤明细/);assert.match(html,/收起过滤明细/);
  assert.doesNotMatch(html,/<details[^>]*\bopen\b|filter-kpi/);
  assert.equal((completedDiscoverySummary(discovery).match(/role="listitem"/g)||[]).length,6);
  for(const value of ['5/5','155 频道','10 位','122','8','15'])assert.ok(html.includes(value));
  assert.match(html,/过滤依据 · 4 个频道/);assert.match(html,/data-filter-scroll role="tabpanel"/);
  assert.match(filterProgress(null,{compact:true,discovery}),/未保存可展示的过滤明细/);
});

test('compact values keep exact source values in hover titles and use stable K/M rounding',()=>{
  for(const [input,expected] of [[0,'0'],[999,'999'],[1000,'1K'],[100000,'100K'],[13974.7,'14.0K'],[4580000,'4.58M'],[1000000,'1M'],[999949,'999.9K'],[999950,'1M'],[1000000000,'1B']])assert.equal(formatCompactFilterNumber(input),expected);
  for(const value of [null,undefined,NaN,-1,'10000'])assert.equal(formatCompactFilterNumber(value),'—');
  const html=filterProgress(filtering());assert.match(html,/title="100,000">100K/);assert.match(html,/title="13,974.7">14.0K/);
});

test('channel labels use only available candidate names or handles and hide expired identities',()=>{
  const data=filtering();
  let html=filterProgress(data,{candidates:[{channel_id:id(1),body:{channel:{handle:'@known_handle'}}}]});assert.match(html,/>@known_handle<\/span>/);
  html=filterProgress(data,{candidates:[{channel_id:id(1),body:{channel:{title:'Verified title',handle:'@known_handle'}}}]});assert.match(html,/>Verified title<\/span>/);
  html=filterProgress(data,{candidates:[{channel_id:id(1),body:{expiresAt:'2020-01-01T00:00:00Z',channel:{title:'STALE_TITLE',handle:'@stale'}}}]});assert.doesNotMatch(html,/STALE_TITLE|@stale/);
  assert.doesNotMatch(filterProgress(data),/>YouTube 频道<\/span>/);
});

test('unknown counts remain absent, real zeros remain zero, links are canonical and expired names stay hidden',()=>{
  for(const value of [null,undefined,NaN,Infinity,-1,'1000'])assert.equal(formatFilterNumber(value),'—');
  assert.equal(formatFilterNumber(0),'0');assert.equal(formatFilterNumber(4580000),'4,580,000');assert.equal(formatFilterNumber(13974.7),'13,975');
  const data=filtering();data.decisions.push({channelId:'javascript:alert(1)',status:'fail'});
  const html=filterProgress(data,{viewKey:'task"><script>',candidates:[{channel_id:id(1),stage:'expired',body:{channel:{title:'EXPIRED_NAME'}}}]});
  assert.doesNotMatch(html,/javascript:|EXPIRED_NAME|<script>/);assert.match(html,/YouTube 频道/);assert.match(html,/filter-channel-id/);
  assert.match(filterProgress({...data,decisions:[]}),/<tr data-filter-empty>/);
  const empty=filterProgress(null);assert.equal(empty,'');
  const a=filterProgress(data,{viewKey:'page'}),b=filterProgress(data,{viewKey:'drawer'});
  assert.match(a,/id="filter-panel-page"/);assert.match(b,/id="filter-panel-drawer"/);
});

function dom(key='run') {
  const doc={activeElement:null},details={open:true},panel={scrollTop:90,attrs:{},setAttribute(k,v){this.attrs[k]=v;}},empty={hidden:true};
  const rows=['pass','fail','unknown','pending'].map(status=>({dataset:{filterRow:status},hidden:false}));
  const view={dataset:{filterView:key},ownerDocument:doc,querySelector(selector){
    if(selector==='[data-filter-details]')return details;if(selector==='[data-filter-scroll]')return panel;if(selector==='[data-filter-empty]')return empty;
    if(selector==='[data-filter-status][aria-selected="true"]')return buttons.find(button=>button.attrs['aria-selected']==='true');
  },querySelectorAll(selector){return selector==='[data-filter-status]'?buttons:selector==='[data-filter-row]'?rows:[];}};
  const buttons=['all','pass','fail','unknown'].map((status,index)=>({dataset:{filterStatus:status},id:key+'-'+status,attrs:{'aria-selected':String(index===0)},tabIndex:index===0?0:-1,closest(selector){return selector==='[data-filter-status]'?this:selector==='[data-filter-view]'?view:null;},setAttribute(k,v){this.attrs[k]=v;},focus(){doc.activeElement=this;}}));
  const root={contains(node){return node===view;},querySelectorAll(){return [view];}};
  const event=(button,key)=>({target:button,key,prevented:false,preventDefault(){this.prevented=true;},stopPropagation(){}});
  return {root,view,buttons,rows,panel,details,empty,doc,event};
}

test('status filters only change visible rows; pending stays in All and unavailable results show an empty state',()=>{
  const h=dom();let e=h.event(h.buttons[2]);assert.equal(handleFilterClick(e,h.root),true);assert.ok(e.prevented);
  assert.deepEqual(h.rows.map(row=>row.hidden),[true,false,true,true]);assert.equal(h.panel.scrollTop,0);
  assert.equal(h.buttons[2].attrs['aria-selected'],'true');assert.equal(h.buttons[2].tabIndex,0);assert.equal(h.buttons[0].tabIndex,-1);
  assert.equal(h.panel.attrs['aria-labelledby'],'run-fail');
  handleFilterClick(h.event(h.buttons[0]),h.root);assert.ok(h.rows.every(row=>!row.hidden));
  h.rows.splice(1);handleFilterClick(h.event(h.buttons[2]),h.root);assert.equal(h.empty.hidden,false);
  assert.equal(handleFilterClick({target:{closest(){return null;}}},h.root),false);
});

test('keyboard tabs wrap, Home/End work, and ordinary keys keep their native behavior',()=>{
  const h=dom();assert.equal(handleFilterKeydown(h.event(h.buttons[0],'ArrowLeft'),h.root),true);
  assert.equal(h.doc.activeElement,h.buttons[3]);assert.deepEqual(h.rows.map(row=>row.hidden),[true,true,false,true]);
  handleFilterKeydown(h.event(h.buttons[3],'ArrowRight'),h.root);assert.equal(h.doc.activeElement,h.buttons[0]);
  handleFilterKeydown(h.event(h.buttons[0],'End'),h.root);assert.equal(h.doc.activeElement,h.buttons[3]);
  handleFilterKeydown(h.event(h.buttons[3],'Home'),h.root);assert.equal(h.doc.activeElement,h.buttons[0]);
  assert.equal(handleFilterKeydown(h.event(h.buttons[0],'Tab'),h.root),false);
});

test('repainting retains the open table, selected status, scroll and keyboard focus only for the same run',()=>{
  const before=dom();handleFilterClick(before.event(before.buttons[2]),before.root);before.panel.scrollTop=184;before.buttons[2].focus();
  const saved=captureFilterViews(before.root);const after=dom();after.details.open=false;
  restoreFilterViews(after.root,saved);
  assert.equal(after.details.open,true);assert.equal(after.panel.scrollTop,184);assert.equal(after.doc.activeElement,after.buttons[2]);
  assert.deepEqual(after.rows.map(row=>row.hidden),[true,false,true,true]);
  const other=dom('another-run');restoreFilterViews(other.root,saved);assert.ok(other.rows.every(row=>!row.hidden));assert.equal(other.doc.activeElement,null);
});
