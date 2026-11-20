import { screeningErrorMessage } from './screening-errors.mjs';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names = {planner:'需求策划',researcher:'证据研究',analyst:'匹配分析',reviewer:'独立审查'};
const actions = {ready_for_human:'交给人工复核',request_evidence:'退回补查资料',revise_assessment:'退回修订分析'};
const items = values => values?.length ? `<ul>${values.map(v=>`<li>${esc(v)}</li>`).join('')}</ul>` : '<p class="agent-muted">暂无已保存的输出</p>';
function card(role, status, input, output, extra='') {
  return `<article class="agent-card" data-agent="${role}" data-state="${status}"><div class="agent-card-head"><h4>${names[role]}</h4><span class="agent-state">${status}</span></div><p class="agent-input"><span>接收</span> ${esc(input)}</p><div class="agent-output">${output}</div>${extra}</article>`;
}
function eventList(events) {
  if(!events.length)return '<p class="agent-muted">尚无执行记录。调用记录不等同于角色完成。</p>';
  return `<ol class="agent-timeline">${[...events].sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at))).map(e=>{const s=e.summary||{};return `<li><time>${esc(e.created_at)}</time><strong>${names[e.role]||'工作流'}</strong><span>${esc(actions[s.action]||s.action||e.kind)}</span>${s.tool?`<span>工具：${esc(s.tool)}</span>`:''}${s.model?`<span>模型：${esc(s.model)}</span>`:''}${s.code?`<span class="agent-error">${esc(screeningErrorMessage(s.code))}</span>`:''}${s.reason?`<p>${esc(s.reason)}</p>`:''}</li>`;}).join('')}</ol>`;
}
export function agentCollaboration(run) {
  const intro='<div class="agent-heading"><div><p class="agent-eyebrow">WORKFLOW / 可检查的交接</p><h2>Agent 协作</h2></div><span class="agent-state">人工确认后入库</span></div><ol class="agent-route"><li>需求策划</li><li>确认标准</li><li>证据研究</li><li>匹配分析</li><li>独立审查</li><li>人工复核</li></ol>';
  if(!run)return `<section class="panel agent-collaboration">${intro}<p class="agent-muted">新建或选择初筛任务后，可在这里查看每位达人的执行阶段、交接结果与返工记录。</p></section>`;
  const events=run.events||[], settings=run.settings||{};
  const plannerError=settings.plan_error;
  let html=card('planner',plannerError?'失败':settings.rubric_confirmed?'已确认':run.rubric?'待人工确认':'待执行','本次项目 brief',run.rubric?`<p>${esc(run.rubric.product)}</p><p>${esc(run.rubric.content_goal)}</p>${items(run.rubric.explicit_requirements)}`:'<p class="agent-muted">等待整理标准，或由人工填写。</p>',plannerError?`<p class="agent-error">${esc(screeningErrorMessage(plannerError))}</p>`:'');
  html+= (run.candidates||[]).map((c,index)=>{
    const b=c.stage==='expired'?{}:(c.body||{}), ce=events.filter(e=>e.candidate_id===c.id), lastError=[...ce].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).find(e=>e.summary?.code);
    const failedRole={research:'researcher',analyze:'analyst',review:'reviewer'}[b.failedStage]||lastError?.role;
    const errorCode=b.errorCode||lastError?.summary?.code;
    const status=(role,output,stage)=>{
      if(c.stage==='expired')return '资料已过期';
      if(['failed','unknown_outcome'].includes(c.stage)&&failedRole===role)return c.stage==='failed'?'失败':'结果未知';
      if(output)return '已有结果';
      if(run.settings?.evaluation_variant==='single'&&role!=='analyst')return '对照模式跳过';
      if(c.stage===stage)return run.status==='paused'?'已暂停':'当前步骤';
      return '待执行';
    };
    const err=role=>['failed','unknown_outcome'].includes(c.stage)&&failedRole===role?`<p class="agent-error">${esc(screeningErrorMessage(errorCode,b.error))}</p>`:'';
    return `<details class="agent-candidate" ${index===0?'open':''}><summary><span>${esc(b.channel?.title||c.input_key)}</span><span>返工 ${esc(c.rework||0)} / 2 · ${esc(c.stage)}</span></summary><div class="agent-handoff">已保存 ${esc(b.videos?.length||0)} 条视频资料 · 初始 ${esc(b.initialSnapshot?.videos?.length||0)} 条 · 受众地区仍需核实</div><div class="agent-cards">${card('researcher',status('researcher',b.research,'research'),'已确认标准 + 当前频道公开资料',items(b.research?.notes)+ '<h5>待核实</h5>'+items(b.research?.missing),err('researcher'))}${card('analyst',status('analyst',b.assessment,'analyze'),'标准 + 公开资料 + 研究结果',b.assessment?`<p class="agent-verdict">${esc({priority:'优先复核',consider:'备选',not_fit:'暂不符合',insufficient:'资料不足'}[b.assessment.verdict]||b.assessment.verdict)}</p><p>${esc(b.assessment.reason)}</p>${items(b.assessment.missing)}`:'<p class="agent-muted">尚未形成判断</p>',err('analyst'))}${card('reviewer',status('reviewer',b.review,'review'),'标准 + 原始证据 + 分析建议',b.review?`<p class="agent-verdict">${esc(actions[b.review.action]||b.review.action)}</p><p>${esc(b.review.reason)}</p>${items(b.review.requests)}`:'<p class="agent-muted">尚未完成审查</p>',err('reviewer'))}</div>${b.review?.action&&b.review.action!=='ready_for_human'?'<p class="agent-feedback">审查意见会交回研究或分析步骤；新增资料和下一轮结果可在上方及执行记录中核对。</p>':''}${b.error||b.errorCode?`<p class="agent-error">${esc(screeningErrorMessage(b.errorCode,b.error))}</p>`:''}<h4>实际执行记录</h4>${eventList(ce)}<p class="agent-muted">原文引用与完整公开资料见下方“查看资料与步骤”。</p></details>`;
  }).join('');
  return `<section class="panel agent-collaboration">${intro}<p class="agent-muted">${run.mode==='demo'?'合成脚本示例：没有调用真实模型或 YouTube。':'真实任务：仅显示服务端已保存的结果，不展示模型内部思考。'}页面发起步骤后更新；“当前步骤”包含等待执行。${run.status==='complete'?' 本轮处理已结束，请同时检查失败数和待人工数。':''}</p>${html}<p class="agent-muted">显示当前候选页及最近最多 100 条任务事件；早期事件可能不在此范围。预留调用数以原任务记录为准。</p></section>`;
}
