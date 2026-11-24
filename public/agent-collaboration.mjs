import { screeningErrorMessage } from './screening-errors.mjs?v=feishu1';
import { candidateFreshness, citationMarkup, youtubeSource } from './screening-results.mjs?v=feishu1';
import { hardFilterSummary, filterProgress, discoveryMetrics, handleFilterClick, handleFilterKeydown, captureFilterViews, restoreFilterViews } from './screening-criteria.mjs?v=feishu1';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const names = {planner: '需求策划', researcher: '证据研究', analyst: '匹配分析', reviewer: '独立审查'};
const actions = {
  ready_for_human: '交给人工复核', request_evidence: '退回补查资料', revise_assessment: '退回修订分析',
  reserved: '预约搜索', completed: '搜索结果已保存', confirmed: '方案已确认', hydrated: '频道摘要已保存',
  enqueued: '进入深筛队列', empty: '本轮没有可入队频道', failed: '步骤未完成', retry: '已确认重试',
  skip: '已跳过当前搜索', partial: '采用已核验部分', finish_searches: '结束搜索并核验', resume: '继续执行',
  queue_frozen: '候选清单已冻结', queue_write_guard: '队列写入核验', hold: '人工暂缓', reject: '本轮跳过', attached: '已加入项目',
  prefilter_pass: '硬条件预检通过', prefilter_fail: '硬条件预检排除', prefilter_unknown: '硬条件数据不足'
};
const verdicts = {priority: '优先复核', consider: '备选', not_fit: '暂不符合', insufficient: '资料不足'};
const count = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? esc(value) : '未知';
const items = (values,empty='暂无已保存的输出') => Array.isArray(values) && values.length ? `<ul>${values.map(v => `<li>${esc(v)}</li>`).join('')}</ul>` : `<p class="agent-muted">${Array.isArray(values)?esc(empty):'暂无已保存的输出'}</p>`;
const sourceType = run => run.sourceType ?? run.settings?.sourceType ?? (run.discovery ? 'discover' : 'manual');

function card(role, status, input, output, extra = '') {
  return `<article class="agent-card" data-agent="${role}" data-state="${status}"><div class="agent-card-head"><h4>${names[role]}</h4><span class="agent-state">${status}</span></div><p class="agent-input"><span>接收</span>${esc(input)}</p><div class="agent-output">${output}</div>${extra}</article>`;
}

function eventList(events, run, {expired = false} = {}) {
  if (!events.length) return '<p class="agent-muted">当前返回窗口没有执行记录；这不能证明此前未执行。</p>';
  const queries = new Map((run.discovery?.queries ?? []).map(q => [q.id, q.spec?.q]));
  return `<ol class="agent-timeline">${[...events].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id))).map(e => {
    const s = e.summary && typeof e.summary === 'object' ? e.summary : {};
    const label = names[e.role] ?? (e.kind === 'search' ? 'YouTube 程序召回' : e.kind === 'discovery' ? '召回流程' : '工作流');
    const action = e.action ?? s.action;
    return `<li><time>${esc(e.created_at ?? '时间未记录')}</time><strong>${esc(label)}</strong><span>${esc(actions[action] ?? action ?? (e.kind === 'model' ? '模型响应记录' : e.kind))}</span>${s.queryId ? `<span>搜索词：${esc(queries.get(s.queryId) ?? s.queryId)}</span>` : ''}${s.attemptId ? `<span class="agent-event-id">请求 ${esc(s.attemptId)}</span>` : ''}${s.tool ? `<span>工具：${esc(s.tool)}</span>` : ''}${s.model ? `<span>实际报告模型：${esc(s.model)}</span>` : ''}${s.prompt_version ? `<span>提示词：${esc(s.prompt_version)}</span>` : ''}${s.returnedVideos != null ? `<span>返回视频 ${count(s.returnedVideos)}</span>` : ''}${s.count != null ? `<span>本次记录数 ${count(s.count)}</span>` : ''}${s.searchCalls != null ? `<span>累计预约 ${count(s.searchCalls)}</span>` : ''}${s.code ? `<span class="agent-error">${esc(screeningErrorMessage(s.code))}</span>` : ''}${!expired && s.reason ? `<p>${esc(s.reason)}</p>` : ''}${e.kind === 'model' ? `<span>返回总 tokens：${count(s.usage?.total_tokens)}；响应记录不等同于角色完成</span>` : ''}</li>`;
  }).join('')}</ol>`;
}

function taskSection(run) {
  const settings = run.settings ?? {}, d = run.discovery, events = (run.events ?? []).filter(e => !e.candidate_id);
  const plannerState = settings.plan_error === 'MODEL_OUTCOME_UNKNOWN' ? '结果未知' : settings.plan_error ? '失败' : settings.rubric_confirmed ? '已确认' : run.rubric ? '待人工确认' : run.status === 'paused' ? '已暂停' : '待执行';
  const planner = card('planner', plannerState, '本次项目 Brief', run.rubric ? `<p>${esc(run.rubric.product)}</p><p>${esc(run.rubric.content_goal)}</p>${items(run.rubric.explicit_requirements)}${hardFilterSummary(run.rubric.hard_filters)}` : '<p class="agent-muted">等待整理标准，或由人工填写。</p>', `${settings.plan_error ? `<p class="agent-error">${esc(screeningErrorMessage(settings.plan_error))}</p>` : ''}<p class="agent-muted">标准也可人工填写；是否有模型响应，以下方已保存事件为准。</p>`);
  let recall;
  if (run.mode === 'demo') recall = '<p>合成流程样例：未调用真实 YouTube 或模型。</p>';
  else if (sourceType(run) !== 'discover') recall = '<p>本任务使用手动导入的频道、视频链接或 @handle，不执行按 Brief 主动搜索。</p>';
  else if (!d) recall = '<p>这份旧记录未返回召回详情，无法还原搜索过程。</p>';
  else {
    const phases = {search: '搜索频道线索', hydrate: '核验频道摘要', prefilter:'检查播放样本并过滤硬条件', enqueue: '写入深筛队列', blocked: '等待人工恢复', empty: '本轮无可入队结果', completed: '召回已结束'};
    recall = `<p>当前：${esc(phases[d.phase] ?? '等待方案确认')} · ${esc(run.status === 'paused' ? '任务已暂停' : run.status === 'discovering' ? '逐步执行中' : '按已保存状态显示')}</p>${run.status==='complete'?'':discoveryMetrics(d)}${filterProgress(d.filtering,{candidates:run.candidates,viewKey:'agent-'+run.id+(run.status==='complete'?'-complete':''),compact:run.status==='complete',discovery:d})}${d.partial && d.phase === 'completed' ? '<p>本轮采用部分结果，未取得摘要的频道没有冒充已核验候选。</p>' : ''}${d.errorCode ? `<p class="agent-error">${esc(screeningErrorMessage(d.errorCode))}</p>` : ''}<ul class="agent-query-list">${(d.queries ?? []).map(q => `<li><strong>${esc(q.spec?.q)}</strong><span>${esc({pending: '待执行', done: '结果已保存', skipped: '已跳过'}[q.status] ?? q.status ?? '状态未记录')}</span><small>最近 ${count(q.spec?.publishedDays)} 天${q.spec?.relevanceLanguage ? ' · 相关语言 ' + esc(q.spec.relevanceLanguage) : ''}${q.spec?.regionCode ? ' · 可观看地区 ' + esc(q.spec.regionCode) : ''}</small></li>`).join('')}</ul><p class="agent-muted">搜索语言与地区是检索提示，不代表口播语言、国籍或受众分布。搜索预约跨失败、恢复和改词累计，最多 5 次。</p>`;
  }
  return `<section class="agent-task"><h3>任务级策划与召回</h3><div class="agent-task-cards">${planner}<section class="agent-card" data-workflow="youtube"><h4>YouTube 资料流程</h4><p class="agent-muted">程序调用，不是第五个模型 Agent。</p>${recall}</section></div><details class="agent-history" data-agent-section="task-events"${run.status==='complete'?'':' open'}><summary>任务级执行记录（当前返回 ${events.length} 条）</summary>${eventList(events, run)}</details><p class="agent-muted">任务接口仅返回最近最多 100 条混合事件。候选事件可能挤出较早的任务事件；未显示不等于未执行。</p></section>`;
}

function candidateSection(candidate, run, events, now) {
  const expired = candidateFreshness(candidate, now) === 'expired', b = expired ? {} : candidate.body ?? {};
  const ce = events.filter(e => e.candidate_id === candidate.id);
  const lastError = [...ce].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).find(e => e.summary?.code);
  const failedRole = {research: 'researcher', analyze: 'analyst', review: 'reviewer'}[b.failedStage] ?? lastError?.role;
  const errorCode = b.errorCode ?? lastError?.summary?.code;
  const status = (role, output, stage) => {
    if (expired) return '资料已过期';
    if (['failed', 'unknown_outcome'].includes(candidate.stage) && failedRole === role) return candidate.stage === 'failed' ? '失败' : '结果未知';
    if (run.settings?.evaluation_variant === 'single' && role !== 'analyst') return '对照模式跳过';
    if (candidate.stage === stage) return run.status === 'paused' ? '已暂停' : '当前步骤';
    return output ? '已有结果' : '待执行';
  };
  const error = role => ['failed', 'unknown_outcome'].includes(candidate.stage) && failedRole === role ? `<p class="agent-error">${esc(screeningErrorMessage(errorCode, b.error))}</p>` : '';
  const queries = new Map((run.discovery?.queries ?? []).map(q => [q.id, q.spec?.q]));
  const origin = run.mode === 'demo' ? '<p>来源：固定合成频道，不能当作真实达人。</p>' : b.discovery ? `<p>来源：YouTube 检索命中</p><ul>${(b.discovery.origins ?? []).map((o, i) => `<li>${youtubeSource(o.videoUrl, queries.get(o.queryId) ?? '检索来源 ' + (i + 1))}</li>`).join('')}</ul><p class="agent-muted">命中视频是发现线索，匹配判断仍需下面可定位的原文。</p>` : `<p>来源：${expired ? '仅保留原标识' : sourceType(run) === 'discover' ? '主动找人；当前记录缺少具体来源' : '手动导入'}</p>`;
  return `<section class="agent-candidate" data-agent-candidate="${esc(candidate.id)}"><h3>${esc(b.channel?.title ?? candidate.input_key ?? candidate.channel_id ?? '所选达人')}</h3><p>返工 ${count(candidate.rework)} / 2 · 当前阶段 ${esc({collect: '读取公开资料', research: '资料研究', analyze: '匹配分析', review: '独立审查', human: '待人工复核', attached: '已加入项目', expired: '资料已过期', failed: '处理失败', unknown_outcome: '请求结果未知', duplicate: '同频道重复', invalid: '输入无效'}[expired ? 'expired' : candidate.stage] ?? candidate.stage)}</p>${origin}${expired ? '<p class="agent-error">资料已过期，不显示旧标题、原文、理由与资料计数。请用原标识新建筛选。</p>' : `<p class="agent-handoff">公开资料传给研究与分析：当前 ${count(b.videos?.length)} 条视频，初始快照 ${count(b.initialSnapshot?.videos?.length)} 条；仅公开元数据，受众地区仍需核实。</p>`}<div class="agent-cards">${card('researcher', status('researcher', b.research, 'research'), '已确认标准 + 当前频道公开资料', items(b.research?.notes) + '<h5>待核实</h5>' + items(b.research?.missing,'未列出额外缺口'), error('researcher'))}${card('analyst', status('analyst', b.assessment, 'analyze'), '标准 + 公开资料 + 研究结果', b.assessment ? `<p class="agent-verdict">${esc(verdicts[b.assessment.verdict] ?? b.assessment.verdict)}</p><p>${esc(b.assessment.reason)}</p>${items(b.assessment.missing,'未列出额外缺口')}${citationMarkup(b.assessment.evidence, b.evidence?.docs, run.mode === 'demo')}` : '<p class="agent-muted">尚未形成判断</p>', error('analyst'))}${card('reviewer', status('reviewer', b.review, 'review'), '标准 + 原始证据 + 分析建议', b.review ? `<p class="agent-verdict">${esc(actions[b.review.action] ?? b.review.action)}</p><p>${esc(b.review.reason)}</p>${items(b.review.requests,'本轮没有追加补查请求')}${citationMarkup(b.review.evidence, b.evidence?.docs, run.mode === 'demo')}` : '<p class="agent-muted">尚未完成审查</p>', error('reviewer'))}</div>${b.review?.action && b.review.action !== 'ready_for_human' ? '<p class="agent-feedback">审查意见会交回研究或分析步骤。已保存反馈不等于返工已完成；以当前阶段和后续事件为准。</p>' : ''}${b.error || b.errorCode ? `<p class="agent-error">${esc(screeningErrorMessage(b.errorCode, b.error))}</p>` : ''}<details class="agent-history" data-agent-section="candidate-events"${run.status==='complete'?'':' open'}><summary>所选达人执行记录（当前窗口 ${ce.length} 条）</summary>${eventList(ce, run, {expired})}</details><p class="agent-muted">候选详情接口返回该达人最近最多 100 条事件；本页可保留其中已读取的记录，仍不能保证完整历史。当前步骤包含等待执行，模型响应和工具记录不等同于角色完成。${ce.length >= 100 ? '已达到显示窗口上限，较早记录可能缺失。' : ''}</p><p class="agent-muted">完整公开资料可关闭抽屉后，从同一达人卡片的“查看资料与步骤”进入。</p></section>`;
}

export function agentCollaboration(run, {scope = 'all', candidate = null, candidateEvents = [], loading = false, error = '', now = Date.now(), collapseFlow = true} = {}) {
  const discover = run && sourceType(run) === 'discover';
  const flow = `<ol class="agent-route"><li>需求策划</li><li>确认标准</li><li>证据研究</li><li>匹配分析</li><li>独立审查</li><li>人工复核</li></ol>${discover?'<p class="agent-muted">确认方案后，由 YouTube 程序召回并核验频道，再交给证据研究；程序召回不是模型 Agent。</p>':''}`;
  const intro = `<div class="agent-heading"><div><p class="agent-eyebrow">工作流与角色交接</p><h2>Agent 协作</h2></div><span class="agent-state">人工确认后入库</span></div>${collapseFlow?`<details class="agent-flow" data-agent-section="flow"><summary>了解筛选流程<span>6 个环节</span></summary>${flow}</details>`:flow}`;
  if (!run) return `<section class="agent-collaboration">${intro}<p class="agent-muted">新建或选择初筛任务后，可在这里查看任务召回及每位达人的交接记录。仅展示已保存事实，不生成内部思考。</p></section>`;
  const candidates = scope === 'task' ? [] : scope === 'candidate' ? candidate ? [candidate] : [] : run.candidates ?? [];
  const events = new Map();
  [...(run.events ?? []), ...candidateEvents].forEach((e, i) => events.set(e.id ?? 'legacy-' + i, e));
  const candidateOutput = loading ? '<p class="agent-muted" role="status">正在读取所选达人的交接记录…</p>' : error ? `<p class="agent-error" role="alert">${esc(error)}；当前详情未更新，请重试刷新。</p>` : candidates.map(c => candidateSection(c, run, [...events.values()], now)).join('');
  const body=scope==='candidate'?`${candidateOutput}<details class="agent-history" data-agent-section="task-context"><summary>查看本任务策划与召回</summary>${taskSection(run)}</details>`:taskSection(run)+candidateOutput;
  return `<section class="agent-collaboration">${intro}<p class="agent-muted">${run.mode === 'demo' ? '合成脚本示例：没有调用真实模型或 YouTube。' : '仅展示服务端已保存的结果与调用记录，不展示模型内部思考。'}页面发起步骤后更新；关闭页面停止发起新步骤，打开此抽屉不会额外运行模型或搜索。</p>${body}${scope === 'task' ? `<section class="agent-candidate-picker"><h3>当前页达人的角色交接</h3><p class="agent-muted">共 ${count(run.total)} 位；这里列出当前候选页。其他页也可从达人卡片打开。</p><div>${(run.candidates ?? []).map(c => `<button type="button" data-agent-select="${esc(c.id)}" data-agent-focus="candidate-${esc(c.id)}">查看 ${esc(candidateFreshness(c, now) === 'expired' ? c.input_key ?? '过期候选' : c.body?.channel?.title ?? c.input_key ?? c.id)} 的交接</button>`).join('') || '<p>还没有进入深筛的达人。先查看上方任务级策划与召回记录。</p>'}</div></section>` : ''}</section>`;
}

// A body-owned native dialog survives workspace repaints during step polling.
// showModal makes the underlying page inert; the key handler also wraps Tab so
// keyboard focus does not pass through browser chrome at the modal boundary.
export function createAgentDrawer({onClose = () => {}, onCandidate = () => {}, onTask = () => {}, onRefresh = () => {}, getDocument = () => document} = {}) {
  let dialog = null, markup = '';
  function update(value) {
    if (!dialog || value === markup) return;
    const doc = getDocument(), content = dialog.querySelector('[data-agent-content]'), scroll = dialog.querySelector('[data-agent-scroll]');
    const details = new Map([...content.querySelectorAll('details[data-agent-section]')].map(el => [el.dataset.agentSection, el.open]));
    const active = doc.activeElement, focused = content.contains(active) ? active.dataset?.agentFocus : null;
    const top = scroll.scrollTop;
    const filterViews=captureFilterViews(content);
    content.innerHTML = value; markup = value;
    restoreFilterViews(content,filterViews);
    for (const el of content.querySelectorAll('details[data-agent-section]')) if (details.has(el.dataset.agentSection)) el.open = details.get(el.dataset.agentSection);
    if (focused) ([...content.querySelectorAll('[data-agent-focus]')].find(el => el.dataset.agentFocus === focused) ?? dialog.querySelector('[data-agent-title]')).focus({preventScroll: true});
    scroll.scrollTop = top;
  }
  function close(restore = true) {
    if (!dialog) return;
    const old = dialog; dialog = null; markup = '';
    old.close(); old.remove(); onClose(restore);
  }
  function open(value, {resetScroll = false} = {}) {
    if (!dialog) {
      const doc = getDocument();
      dialog = doc.createElement('dialog'); dialog.className = 'agent-drawer';
      dialog.setAttribute('aria-labelledby', 'screening-agent-title'); dialog.setAttribute('aria-modal', 'true');
      dialog.innerHTML = '<div class="agent-drawer-heading"><h2 id="screening-agent-title" data-agent-title tabindex="-1">协作记录</h2><div><button type="button" data-agent-task>任务总览</button><button type="button" data-agent-refresh>刷新记录</button><button type="button" data-agent-close autofocus aria-label="关闭协作记录">关闭</button></div></div><div class="agent-drawer-scroll" data-agent-scroll><div data-agent-content></div></div>';
      const owned = dialog;
      dialog.oncancel = event => {event.preventDefault(); close();};
      dialog.onclose = () => {if (dialog === owned) close();};
      dialog.onkeydown = event => {
        if(handleFilterKeydown(event,owned))return;
        if(event.key!=='Tab')return;
        const visible=el=>{
          if(el.disabled||el.tabIndex<0||!el.getClientRects().length)return false;
          // Descendants of a closed details element can still report rectangles.
          // Only its first summary participates in the visible Tab sequence.
          for(let parent=el.parentElement;parent&&parent!==owned;parent=parent.parentElement){
            if(parent.tagName==='DETAILS'&&!parent.open){const summary=[...parent.children].find(child=>child.tagName==='SUMMARY');if(!summary?.contains(el))return false;}
          }
          return true;
        };
        const controls=[...owned.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]')].filter(visible);
        const active=doc.activeElement,first=controls[0],last=controls.at(-1);
        if(!first){event.preventDefault();owned.querySelector('[data-agent-title]').focus();}
        else if(event.shiftKey&&(active===first||!owned.contains(active)||active===owned.querySelector('[data-agent-title]'))){event.preventDefault();last.focus();}
        else if(!event.shiftKey&&(active===last||!owned.contains(active))){event.preventDefault();first.focus();}
      };
      dialog.onclick = event => {
        if(handleFilterClick(event,dialog))return;
        const target = event.target.closest?.('button');
        if (event.target === dialog || target?.hasAttribute('data-agent-close')) close();
        else if (target?.hasAttribute('data-agent-task')) onTask();
        else if (target?.hasAttribute('data-agent-refresh')) onRefresh();
        else if (target?.dataset.agentSelect) onCandidate(target.dataset.agentSelect);
      };
      doc.body.append(dialog);
    }
    update(value);
    if(resetScroll)dialog.querySelector('[data-agent-scroll]').scrollTop=0;
    if (!dialog.open) dialog.showModal();
  }
  return {open, update, close, isOpen: () => !!dialog?.open};
}
