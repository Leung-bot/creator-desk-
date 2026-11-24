import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentCollaboration, createAgentDrawer } from '../public/agent-collaboration.mjs';
import { installAgentDom } from './helpers/agent-dom.mjs';
const run=(extra={})=>({mode:'live',status:'running',settings:{rubric_confirmed:true},rubric:{product:'Speaker',content_goal:'Review',explicit_requirements:[]},candidates:[{id:'c',stage:'research',body:{channel:{title:'Creator'},videos:Array(10).fill({})}}],events:[],...extra});
test('shows an honest workflow before creation and no fabricated model output',()=>{const html=agentCollaboration(null);assert.match(html,/Agent 协作/);assert.match(html,/新建或选择/);assert.doesNotMatch(html,/已有结果/);});
test('recovered unknown outcome uses persisted failed stage even without role events',()=>{const html=agentCollaboration(run({candidates:[{id:'c',stage:'unknown_outcome',body:{failedStage:'research',errorCode:'MODEL_OUTCOME_UNKNOWN'}}],events:[{candidate_id:'c',kind:'lease_expired',role:null,summary:{}}]}));assert.match(html,/data-agent="researcher" data-state="结果未知"/);assert.match(html,/请求结果未知/);});
test('current stage does not imply completed output and paid events are not completion',()=>{const html=agentCollaboration(run({events:[{kind:'model',candidate_id:'c',role:'researcher',summary:{model:'test'}}]}));assert.match(html,/data-agent="researcher" data-state="当前步骤"/);assert.doesNotMatch(html,/data-state="已有结果"/);assert.match(html,/等待执行/);});
test('shows newest error on the failed role while later roles remain pending',()=>{const html=agentCollaboration(run({candidates:[{id:'c',stage:'failed',body:{research:{notes:['valid'],missing:[]},error:'invalid'}}],events:[{candidate_id:'c',role:'analyst',created_at:'2026-02-02',summary:{code:'MODEL_SCHEMA'}},{candidate_id:'c',role:'researcher',created_at:'2026-02-01',summary:{code:'MODEL_SCHEMA'}}]}));assert.match(html,/data-agent="analyst" data-state="失败"/);assert.match(html,/data-agent="researcher" data-state="已有结果"/);assert.match(html,/data-agent="reviewer" data-state="待执行"/);});
test('escapes public text, explains rework, and never exposes expired prose',()=>{const candidate={id:'c',stage:'human',rework:1,body:{channel:{title:'<script>x</script>'},review:{action:'request_evidence',reason:'More evidence',requests:['expand']}}};let html=agentCollaboration(run({mode:'demo',candidates:[candidate]}));assert.match(html,/合成脚本示例/);assert.match(html,/退回补查资料/);assert.match(html,/返工 1/);assert.doesNotMatch(html,/<script>/);html=agentCollaboration(run({candidates:[{...candidate,stage:'expired'}]}));assert.doesNotMatch(html,/More evidence/);assert.match(html,/资料已过期/);});
test('recovered candidate keeps historical errors in the timeline without showing a failed role',()=>{
 const html=agentCollaboration(run({candidates:[{id:'c',stage:'human',body:{research:{notes:['Known'],missing:[]},assessment:{verdict:'consider',reason:'Reviewed',missing:[]},review:{action:'ready_for_human',reason:'Checked',requests:[]}}}],events:[{candidate_id:'c',role:'analyst',kind:'step_error',summary:{code:'MODEL_SCHEMA'}}]}));
 assert.match(html,/data-agent="analyst" data-state="已有结果"/);assert.doesNotMatch(html,/data-state="失败"|data-state="结果未知"/);assert.match(html,/返回格式未通过校验/);
});
test('code-only provider errors explain failed roles and collection failures',()=>{
 for(const [code,message,failedStage,role] of [
  ['MODEL_OUTPUT_TRUNCATED','模型输出被截断，本次结果未采用','research','researcher'],
  ['MODEL_AUTH_ERROR','模型服务鉴权失败，请检查服务端密钥和访问权限','analyze','analyst'],
  ['YOUTUBE_TIMEOUT','YouTube 资料读取超时，可手动重试','collect',null],
 ]){
  const html=agentCollaboration(run({candidates:[{id:'c',stage:'failed',body:{failedStage,errorCode:code}}]}));
  assert.ok(html.includes(message));
  if(role)assert.ok(html.includes(`data-agent="${role}" data-state="失败"`));
  else assert.doesNotMatch(html,/data-state="失败"/);
 }
});
test('planner and historic errors use the same explanations and unknown codes stay escaped',()=>{
 const html=agentCollaboration(run({settings:{plan_error:'MODEL_OUTPUT_TRUNCATED'},events:[{candidate_id:'c',kind:'step_error',summary:{code:'MODEL_AUTH_ERROR'}}]}));
 assert.match(html,/data-agent="planner" data-state="失败"/);
 assert.match(html,/模型输出被截断，本次结果未采用/);
 assert.match(html,/模型服务鉴权失败/);
 const unknown=agentCollaboration(run({candidates:[{id:'c',stage:'failed',body:{failedStage:'research',errorCode:'<script>unknown</script>'}}]}));
 assert.match(unknown,/&lt;script&gt;unknown/);assert.doesNotMatch(unknown,/<script>/);
});

const discover = (extra = {}) => run({sourceType: 'discover', candidates: [], discovery: {
  phase: 'completed', targetCount: 20, partial: false,
  searchCalls: {reserved: 2, limit: 5, completed: 2, unknown: 0, remaining: 3},
  progress: {hydratedChannels: 3}, statistics: {uniqueChannels: 3, admitted: 3},
  queries: [{id: 'q1', status: 'done', spec: {q: 'camping speaker review', publishedDays: 180, relevanceLanguage: 'en', regionCode: 'US'}}]
}, ...extra});

test('task-only records expose actual search and handoff events before any candidates exist', () => {
  const html = agentCollaboration(discover({events: [
    {id: 'e3', kind: 'discovery', candidate_id: null, created_at: '2026-11-03', summary: {action: 'enqueued', count: 3}},
    {id: 'e1', kind: 'search', candidate_id: null, created_at: '2026-11-01', summary: {action: 'reserved', queryId: 'q1', attemptId: 'attempt-one', searchCalls: 1}},
    {id: 'e2', kind: 'search', candidate_id: null, created_at: '2026-11-02', summary: {action: 'completed', queryId: 'q1', count: 3, returnedVideos: 4}}
  ]}), {scope: 'task'});
  assert.match(html, /YouTube 程序召回/); assert.match(html, /不是第五个模型 Agent/);
  assert.match(html, /搜索已预约 2 \/ 5 次/); assert.match(html, /camping speaker review/);
  assert.match(html, /返回视频 4/); assert.match(html, /进入深筛队列/);
  assert.ok(html.indexOf('预约搜索') < html.indexOf('搜索结果已保存'));
  assert.ok(html.indexOf('搜索结果已保存') < html.indexOf('进入深筛队列'));
  assert.match(html, /还没有进入深筛的达人/);
  assert.doesNotMatch(html, /data-agent="youtube"|data-agent="researcher"/);
});

test('task search history is not replaced by a selected candidate event window', () => {
  const r = discover({events: [{id: 'task', kind: 'search', candidate_id: null, summary: {action: 'completed', queryId: 'q1'}}]});
  const candidate = {id: 'selected', stage: 'human', body: {assessment: {verdict: 'consider'}, review: {action: 'ready_for_human'}}};
  const html = agentCollaboration(r, {scope: 'candidate', candidate, candidateEvents: [{id: 'candidate', candidate_id: 'selected', role: 'analyst', kind: 'model', summary: {model: 'reported-model', usage: {total_tokens: 0}}}]});
  assert.match(html, /搜索结果已保存/); assert.match(html, /reported-model/); assert.match(html, /返回总 tokens：0/);
  assert.equal((html.match(/data-agent-candidate="selected"/g) ?? []).length, 1);
});

test('candidate provenance keeps separate safe search sources, original quotes and review feedback', () => {
  const url = 'https://www.youtube.com/watch?v=abcdefghijk';
  const candidate = {id: 'c', stage: 'research', rework: 1, body: {
    expiresAt: '2099-01-01', channel: {title: '<Creator>'}, videos: [],
    discovery: {origins: [{queryId: 'q1', videoUrl: url}, {queryId: 'other', videoUrl: 'https://youtube.com/redirect?q=https://evil.test'}]},
    research: {notes: ['previous notes'], missing: []},
    evidence: {docs: [{id: 'doc', text: 'An outdoor speaker test.', url}]},
    assessment: {verdict: 'consider', reason: 'Review reason', evidence: [{source_id: 'doc', quote: 'outdoor speaker'}]},
    review: {action: 'request_evidence', reason: 'Need more evidence', requests: ['Expand sample']}
  }};
  const html = agentCollaboration(discover(), {scope: 'candidate', candidate});
  assert.match(html, /来源：YouTube 检索命中/); assert.match(html, /camping speaker review<\/a>/);
  assert.match(html, /<blockquote>outdoor speaker/); assert.match(html, /退回补查资料/); assert.match(html, /返工 1/);
  assert.match(html, /data-agent="researcher" data-state="当前步骤"/);
  assert.match(html, /已保存反馈不等于返工已完成/);
  assert.doesNotMatch(html, /href="https:\/\/youtube.com\/redirect|<Creator>/);
});

test('unknown search and adopted partial results explain actual state without claiming success', () => {
  const r = discover(); r.status = 'paused'; r.discovery.phase = 'blocked'; r.discovery.partial = true;
  r.discovery.errorCode = 'YOUTUBE_TIMEOUT'; r.discovery.searchCalls = {reserved: 5, limit: 5, completed: 1, unknown: 1, remaining: 0};
  const html = agentCollaboration(r, {scope: 'task'});
  assert.match(html, /等待人工恢复/); assert.match(html, /任务已暂停/); assert.match(html, /搜索已预约 5 \/ 5 次/);
  assert.doesNotMatch(html, /本轮采用部分结果/); assert.match(html, /未知 1，剩余 0/);
  assert.doesNotMatch(html, /data-state="已有结果"/);
  r.discovery.phase='completed';const adopted=agentCollaboration(r,{scope:'task'});
  assert.match(adopted,/本轮采用部分结果/);assert.match(adopted,/未取得摘要的频道/);
});

test('manual, old and demo tasks never fabricate active search activity', () => {
  const manual = agentCollaboration(run(), {scope: 'task'});
  assert.match(manual, /手动导入/); assert.doesNotMatch(manual, /搜索已预约 0/);
  const old = agentCollaboration(run({sourceType: 'discover'}), {scope: 'task'});
  assert.match(old, /旧记录未返回召回详情/);
  const demo = agentCollaboration(run({mode: 'demo'}));
  assert.match(demo, /合成脚本示例/); assert.doesNotMatch(demo, /href="https:/);
});

test('history windows and unknown metrics stay explicit even if no task event was returned', () => {
  const html = agentCollaboration(discover({events: []}), {scope: 'candidate', candidate: {id: 'selected', stage: 'research', body: {}}, candidateEvents: Array.from({length: 100}, (_, i) => ({id: 'e' + i, candidate_id: 'selected', kind: 'model', role: 'researcher', summary: {model: 'reported'}}))});
  assert.match(html, /当前返回窗口没有执行记录/);
  assert.match(html, /候选事件可能挤出较早的任务事件/);
  assert.match(html, /已达到显示窗口上限/);
  assert.match(html, /返回总 tokens：未知/); assert.match(html, /当前 未知 条视频/);
});

test('snapshot expiry hides stale outputs, source text and historic reasons inside the drawer', () => {
  for (const field of ['expiresAt', 'snapshot', 'initialSnapshot']) {
    const body = {expiresAt: '2099-01-01', channel: {title: 'STALE_TITLE'}, assessment: {reason: 'STALE_REASON'}, review: {reason: 'STALE_REVIEW'}, research: {notes: ['STALE_NOTES']}};
    body[field] = field === 'expiresAt' ? '2000-01-01' : {expiresAt: '2000-01-01'};
    const html = agentCollaboration(discover(), {scope: 'candidate', candidate: {id: 'c', input_key: '@original', stage: 'human', body}, candidateEvents: [{candidate_id: 'c', kind: 'model', summary: {reason: 'STALE_EVENT', model: 'safe-model'}}]});
    assert.doesNotMatch(html, /STALE_TITLE|STALE_REASON|STALE_REVIEW|STALE_NOTES|STALE_EVENT/);
    assert.match(html, /资料已过期/); assert.match(html, /@original/); assert.match(html, /safe-model/);
  }
});

test('completed task and candidate histories are folded while their saved events remain available',()=>{
 const candidate={id:'c',stage:'human',body:{assessment:{verdict:'consider'},review:{action:'ready_for_human'}}};
 const html=agentCollaboration(discover({status:'complete',candidates:[candidate],events:[{candidate_id:'c',kind:'step',role:'analyst',summary:{reason:'Saved evidence'}}]}));
 assert.match(html,/data-agent-section="task-events"><summary/);assert.match(html,/data-agent-section="candidate-events"><summary/);
 assert.doesNotMatch(html,/data-agent-section="(?:task|candidate)-events" open/);assert.match(html,/Saved evidence/);
});

test('native drawer updates content without replacing its modal, scroll or close-button focus', () => {
  const h = installAgentDom(), closed = [];
  const drawer = createAgentDrawer({getDocument: () => h.document, onClose: restore => closed.push(restore)});
  drawer.open('<details data-agent-section="task-events" open>one</details>');
  const dialog = h.current; assert.equal(dialog.open, true);
  assert.equal(h.document.activeElement, dialog.closeButton);
  assert.equal(dialog.attributes['aria-modal'], 'true');
  dialog.scroll.scrollTop = 72; dialog.content.details[0].open = false;
  drawer.update('<details data-agent-section="task-events" open>two</details>');
  assert.equal(h.current, dialog); assert.equal(dialog.scroll.scrollTop, 72);
  assert.equal(dialog.content.details[0].open, false); assert.equal(h.document.activeElement, dialog.closeButton);
  drawer.close(); assert.equal(drawer.isOpen(), false); assert.deepEqual(closed, [true]);
});

test('drawer keeps a focused content control across updates and safely falls back when it disappears', () => {
  const h = installAgentDom(), drawer = createAgentDrawer({getDocument: () => h.document});
  drawer.open('<button data-agent-focus="candidate-c">c</button>');
  h.current.content.controls[0].focus();
  drawer.update('<button data-agent-focus="candidate-c">updated</button>');
  assert.equal(h.document.activeElement, h.current.content.controls[0]);
  drawer.update('<p>No selectable candidate</p>');
  assert.equal(h.document.activeElement, h.current.title); drawer.close(false);
});

test('Escape closes once, project teardown does not restore focus, and an old close event cannot close a new drawer', () => {
  const h = installAgentDom(), closed = [], drawer = createAgentDrawer({getDocument: () => h.document, onClose: restore => closed.push(restore)});
  drawer.open('first'); const first = h.current; let prevented = false;
  first.oncancel({preventDefault() {prevented = true;}});
  assert.equal(prevented, true); assert.deepEqual(closed, [true]);
  drawer.open('second'); first.onclose(); assert.equal(drawer.isOpen(), true);
  drawer.close(false); assert.deepEqual(closed, [true, false]);
});

test('Tab and Shift+Tab wrap inside the drawer instead of moving focus out of the document',()=>{
  const h=installAgentDom(),drawer=createAgentDrawer({getDocument:()=>h.document});drawer.open('<p>Saved task</p>');
  const modal=h.current;let prevented=0;
  modal.closeButton.focus();modal.onkeydown({key:'Tab',shiftKey:false,preventDefault(){prevented++;}});
  assert.equal(h.document.activeElement,modal.taskButton);
  modal.onkeydown({key:'Tab',shiftKey:true,preventDefault(){prevented++;}});
  assert.equal(h.document.activeElement,modal.closeButton);assert.equal(prevented,2);
  drawer.close(false);
});

test('changing drawer view resets scroll while ordinary refresh keeps its position',()=>{
 const h=installAgentDom(),drawer=createAgentDrawer({getDocument:()=>h.document});drawer.open('task');h.current.scroll.scrollTop=230;
 drawer.open('candidate',{resetScroll:true});assert.equal(h.current.scroll.scrollTop,0);
 h.current.scroll.scrollTop=90;drawer.open('candidate refreshed');assert.equal(h.current.scroll.scrollTop,90);drawer.close(false);
});

test('closed nested details do not add invisible controls to the modal Tab boundary',()=>{
 const h=installAgentDom(),drawer=createAgentDrawer({getDocument:()=>h.document});drawer.open('candidate');
 const hidden=h.node({agentFocus:'hidden'}),summary=h.node();summary.tagName='SUMMARY';
 hidden.parentElement={tagName:'DETAILS',open:false,children:[summary],parentElement:h.current};
 h.current.content.controls.push(hidden);h.current.closeButton.focus();let prevented=false;
 h.current.onkeydown({key:'Tab',shiftKey:false,preventDefault(){prevented=true;}});
 assert.equal(prevented,true);assert.equal(h.document.activeElement,h.current.taskButton);drawer.close(false);
});

test('six-step guide is folded by default and keeps program recall distinct from model roles',()=>{
 const html=agentCollaboration(discover());
 assert.match(html,/<details class="agent-flow" data-agent-section="flow"><summary>/);
 assert.doesNotMatch(html,/data-agent-section="flow" open/);
 const guide=html.match(/<ol class="agent-route">([\s\S]*?)<\/ol>/)?.[1];
 assert.equal((guide.match(/<li>/g)??[]).length,6);
 assert.match(html,/YouTube 程序召回并核验频道/);
 assert.match(html,/不是模型 Agent/);assert.match(html,/data-workflow="youtube"/);
});
