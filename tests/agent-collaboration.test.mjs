import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentCollaboration } from '../public/agent-collaboration.mjs';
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
