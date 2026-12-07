import { esc } from './shared/html.mjs';
import { agentCollaboration, createAgentDrawer } from './agent-collaboration.mjs?v=ui3';
import { screeningErrorMessage } from './screening-errors.mjs?v=feishu1';
import { parseYouTubeList, parseYouTubeInput } from './screening-input.mjs';
import { renderScreeningResults, candidateFreshness, needsGapAcknowledgement } from './screening-results.mjs?v=ui3';
import { hardFilterFields, readHardFilters, hardFiltersError, hardFilterSummary, filterProgress, discoveryMetrics, handleFilterClick, handleFilterKeydown, captureFilterViews, restoreFilterViews } from './screening-criteria.mjs?v=ui3';
import { formatTaskTime, connectionPresentation } from './screening-presentation.mjs?v=feishu1';
import { createNoxSearchUI } from './nox-search.mjs?v=six-fixes-20261127';
const text = value => value == null ? '未知' : esc(value);
const stages = {
  collect: '未处理',
  research: '资料研究',
  analyze: '匹配分析',
  review: '审查',
  human: '待人工复核',
  invalid: '无效',
  duplicate: '同频道重复',
  expired: '资料过期',
  failed: '读取或处理失败',
  unknown_outcome: '请求结果未知',
  attached: '已关联'
};
const verdicts = {
  priority: '优先复核',
  consider: '备选',
  not_fit: '暂不符合',
  insufficient: '资料不足'
};
const statuses = {
  needs_plan: '待整理标准',
  needs_confirmation: '待确认标准',
  running: '处理中',
  discovering: '正在寻找达人',
  paused: '已暂停',
  batch_complete: '本批完成',
  complete: '任务完成',
  initializing: '正在建立',
  config_required: '需要配置服务'
};
const rubricLabels = {
  product: '产品',
  content_goal: '内容目标',
  target_markets: '目标市场',
  target_languages: '目标语言',
  explicit_requirements: '明确要求',
  unknowns: '待核实事项'
};
const listKeys = ['target_markets', 'target_languages', 'explicit_requirements', 'unknowns'];
const button = (label, action, id = '', disabled = false, title = '') => `<button type="button" data-screening-action="${action}" data-candidate="${esc(id)}" ${action.startsWith('agent_')?'aria-haspopup="dialog"':''} ${title?`title="${esc(title)}"`:''} ${disabled ? 'disabled' : ''}>${esc(label)}</button>`;
const list = items => `<ul>${(items || []).map(v => `<li>${esc(v)}</li>`).join('')}</ul>`;
function source(url, label, demo = false) {
  try {
    if (demo) return `<span>${esc(label)}（虚构来源，不可跳转）</span>`;
    const u = new URL(url);
    parseYouTubeInput(url);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || !['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(u.hostname.toLowerCase())) return `<span>${esc(label)}（来源链接不可用）</span>`;
    return demo ? `<span>${esc(label)}（虚构来源，不可跳转）</span>` : `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
  } catch {
    return `<span>${esc(label)}（来源链接不可用）</span>`;
  }
}
function citations(items, docs, demo) {
  return (items || []).map(c => {
    const d = (docs || []).find(d => d.id === c.source_id);
    return `<blockquote>${esc(c.quote)}<br>${d ? source(d.url, c.source_id, demo) : esc(c.source_id)}</blockquote>`;
  }).join('');
}
export function screeningForm(project,{sourceType='manual',draft={},limits={},disabled=false,pending=false}={}) {
  const discover=sourceType==='discover';
  return `<form class="screening-form" data-screening-form="create"><label>${discover?'产品与合作 Brief':'本次项目 brief'}<textarea name="brief_override" ${pending?'disabled':''} required maxlength="5000" rows="4" placeholder="例如：为便携音箱寻找英语户外评测达人，重点看露营场景和产品实测内容。">${esc(draft.brief_override??project?.brief)}</textarea></label>${discover?`<label class="discovery-target">深筛人数上限（1–${esc(limits.maxCandidates??50)} 位）<input name="targetCount" ${pending?'disabled':''} type="number" required min="1" max="${esc(limits.maxCandidates??50)}" step="1" value="${esc(draft.targetCount??limits.defaultTargetCount??20)}"></label>`:`<label>YouTube 链接或 @handle<textarea name="input_text" ${pending?'disabled':''} required maxlength="300000" rows="6" placeholder="每行一个频道、视频链接或 @handle（最多 1,000 行）">${esc(draft.input_text)}</textarea></label>`}<button class="primary" type="submit" ${disabled?'disabled':''}>${discover?'生成找人方案':'建立任务并整理标准'}</button></form>`;
}
function evidence(c, run, events) {
  if(candidateFreshness(c)==='expired')return `<div class="screening-evidence"><h4>资料与依据</h4><p class="notice">资料已过期，不再展示旧原文、引用或建议。请用原标识新建筛选。</p><p>原标识：${esc((c.body?.inputAliases??[c.input_key]).join(' / '))}</p></div>`;
  const b = c.body || {},
    docs = b.evidence?.docs || [],
    v = b.evidence?.views || {},
    expired = c.stage === 'expired';
  return `<div class="screening-evidence"><h4>资料与依据</h4>${expired ? '<p class="notice">资料已过期，仅保留摘要和历史来源。请从原标识新建筛选。</p>' : `<p>订阅数：${text(b.channel?.subscribers)} · 频道自设地区：${text(b.channel?.declaredCountry)}</p><p>当前样本 ${text(v.sampleSize)} 条 · 平均播放 ${text(v.mean)} · 中位数 ${text(v.median)} · 最高单条占比 ${v.maxShare == null ? '未知' : esc((v.maxShare * 100).toFixed(1)) + '%'}</p><p>初始样本 ${text(b.initialSnapshot?.videos?.length ?? 10)} 条 / 当前 ${text(b.videos?.length)} 条</p><p>采集：${text(b.fetchedAt)} · 有效至：${text(b.expiresAt)}</p><p>频道描述裁剪：${b.channel?.descriptionTruncated ? '是' : '否或未报告'}</p><div class="screening-table"><table><thead><tr><th>视频 / 日期</th><th>时长</th><th>播放</th><th>赞</th><th>评论</th><th>描述裁剪</th></tr></thead><tbody>${(b.videos || []).map(v => `<tr><td>${source('https://www.youtube.com/watch?v=' + encodeURIComponent(v.id), v.title, run.mode === 'demo')}<br>${text(v.publishedAt)}</td><td>${text(v.duration)}</td><td>${text(v.views)}</td><td>${text(v.likes)}</td><td>${text(v.comments)}</td><td>${v.descriptionTruncated ? '是' : '否或未报告'}</td></tr>`).join('')}</tbody></table></div>`}<p>原标识：${esc((b.inputAliases || [c.input_key]).join(' / '))}</p>${docs.map(d => `<details><summary>${source(d.url, d.id, run.mode === 'demo')}</summary><p class="screening-pre">${esc(d.text)}</p></details>`).join('')}<h4>资料研究</h4>${list(b.research?.notes)}<p>缺失事项</p>${list([...(b.research?.missing || []), ...(b.assessment?.missing || [])])}<h4>匹配依据</h4><p>${esc(b.assessment?.reason)}</p>${citations(b.assessment?.evidence, docs, run.mode === 'demo')}<h4>审查</h4><p>${esc(b.review?.action)} · ${esc(b.review?.reason)}</p>${list(b.review?.requests)}${citations(b.review?.evidence, docs, run.mode === 'demo')}<p>${esc(b.stopReason)}</p><h4>步骤记录（按时间顺序）</h4>${eventRows(events || [])}</div>`;
}
function eventRows(events) {
  return `<ol class="screening-events">${[...events].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id))).map(e => {
    const s = e.summary;
    return `<li><time>${text(e.created_at)}</time> · ${esc(e.role || e.kind)} · ${esc(e.action || s?.action || e.stage || s?.stage)}${e.model || s?.model ? ` · 实际报告模型 ${esc(e.model || s?.model)}` : ''}${s?.tool ? ` · 工具 ${esc(s.tool)}` : ''}<p>${esc(e.reason || s?.reason || '')}</p><p>${esc(typeof s === 'string' ? s : s?.summary || s?.requests?.join?.('；') || '')}</p>${e.code || s?.code ? `<p>${esc(screeningErrorMessage(e.code || s?.code))}</p>` : ''}</li>`;
  }).join('')}</ol>`;
}
export function screeningResults(run,options={}) {
  if(!run)return '';
  const usage=run.usage??{};
  // The page can remain open across the evidence TTL. Apply the same expiry
  // boundary to the legacy collaboration view without changing stored records.
  const expiredIds=new Set((run.candidates??[]).filter(c=>candidateFreshness(c,options.now)==='expired').map(c=>c.id));
  const displayRun={...run,candidates:(run.candidates??[]).map(c=>expiredIds.has(c.id)?{...c,stage:'expired'}:c),events:(run.events??[]).map(e=>expiredIds.has(e.candidate_id)?{...e,reason:undefined,summary:{action:e.summary?.action,tool:e.summary?.tool,model:e.summary?.model,code:e.summary?.code,usage:e.summary?.usage}}:e)};
  return `<p class="result-run-state" role="status">${esc(statuses[run.status]??run.status)}</p>${renderScreeningResults(run,options)}<details class="panel screening-operations"><summary>运行记录与用量</summary><p>当前开放 ${text(run.active_until)} 位，未开放 ${text(run.counts?.unprocessed??Math.max(0,(run.total??0)-(run.active_until??0)))} 位。</p><p>配置模型：${text(run.settings?.model_name)} · ${run.mode==='demo'?'合成脚本调用':'模型调用'} ${text(usage.model_events)} · 未返回调用 ${text(usage.unreturned_calls)} · 输入 tokens ${text(usage.prompt_tokens)} · 输出 tokens ${text(usage.completion_tokens)} · 总 tokens ${text(usage.total_tokens)} · ${usage.complete?'记录完整':'用量未知或不完整'}</p><p>本批已预留 ${text(run.batch_calls)} / 242，任务已预留 ${text(run.reserved_calls)}。</p>${(run.input_errors??[]).map(e=>`<p>第 ${text(e.row)} 行：${esc(e.message??e.error)}</p>`).join('')}${eventRows(displayRun.events.filter(e=>e.kind==='model'))}</details>`;
}
export function createScreeningUI({
  getProject,
  getRole,
  api,
  refreshCRM,
  toast,
  setTimer=setTimeout,
  clearTimer=clearTimeout
}) {
  let projectId = '',
    run = null,
    items = [],
    connection = null,
    error = '',
    requiredProviders = [],
    validation = '',
    draft = null,
    criteria = null,
    sourceType = 'manual',
    embedded = false,
    sourceChanged = null,
    searchDraft = null,
    searchDraftKey = '',
    recoveryKey = '',
    busy = false,
    auto = false,
    timer = null,
    generation = 0,
    runGeneration = 0,
    detailGeneration = 0,
    displayGeneration = 0,
    resultSort = 'recommendation',
    focusedCandidate = null,
    confirmation = null,
    agentView = null,
    agentGeneration = 0,
    focusAfterPaint = null,
    listNotice = '',
    advancePromise = null,
    idKey = '',
    requestId = '',
    detail = null;
  const notes = new Map(),
    checks = new Map(),
    selections = new Map(),
    chosenMatches = new Map(),
    creationDrafts = new Map(),
    planDrafts = new Map(),
    recoveryQueries = new Set();
  const isDiscover = () => (run?.sourceType??run?.settings?.sourceType)==='discover';
  const processing = () => ['running','discovering'].includes(run?.status);
  const saveDraft = () => {if(projectId&&draft)creationDrafts.set(projectId+':'+sourceType,{...draft});};
  const creationReady = () => connection?.youtubeConfigured&&connection?.modelConfigured&&(sourceType!=='discover'||!!connection?.discovery);
  const writable = () => {
    const me = getRole(),
      p = getProject(projectId);
    return !!p && ['admin','member'].includes(me?.role) && (me?.role === 'admin' || p.owner_id === me?.id) && (!run || me?.role === 'admin' || run.owner_id === me?.id);
  };
  // Project and run generations own every asynchronous repaint and follow-up.
  const current = (g, r) => g === generation && !!projectId && (r === undefined || r === runGeneration);
  const stop = () => {
    auto = false;
    clearTimer(timer);
    timer = null;
  };
  const retireCreateRequest = () => {
    idKey = '';
    requestId = '';
  };
  const fail = (e, g, r) => {
    if (!current(g, r)) return;
    error = e.code === 'IDENTITY_CONFLICT' ? '频道身份不一致，请人工核对和修正已有达人档案后重试。' : e.message || '操作未完成，请重试。';
    requiredProviders = e.requiredProviders || [];
    paint();
  };
  const root = () => document.querySelector('#screening-root');
  const selectorValue=value=>String(value).replace(/[\\"]/g,'\\$&');
  const actionSelector=(action,id='')=>`[data-screening-action="${action}"][data-candidate="${selectorValue(id)}"]`;
  const focusControl=selector=>{
    const el=root(),node=el?.querySelector(selector);
    (node&&!node.disabled?node:el?.querySelector('[data-screening-action="agent_task"]'))?.focus?.({preventScroll:true});
  };
  const drawer = createAgentDrawer({
    onClose(restore){
      const previous=agentView;agentView=null;agentGeneration++;
      if(!detail&&!confirmation)focusedCandidate=null;
      if(restore&&previous&&current(previous.g,previous.r)){paint();focusControl(previous.returnTo);}
    },
    onCandidate:id=>openAgent('candidate',id),
    onTask:()=>openAgent('task'),
    onRefresh:()=>openAgent(agentView?.scope??'task',agentView?.id??'',true)
  });
  const focusedId = () => confirmation?.id??detail?.id??agentView?.id??focusedCandidate?.id;
  function mergeAgentEvents(old,incoming,id){
    const events=new Map();
    [...old,...incoming].filter(e=>e.candidate_id===id).forEach((e,i)=>events.set(e.id??'legacy-'+i,e));
    return [...events.values()].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(b.id).localeCompare(String(a.id))).slice(0,100);
  }
  function syncDrawer(){
    if(!agentView||!drawer.isOpen())return;
    drawer.update(agentCollaboration(run,{scope:agentView.scope,candidate:candidate(agentView.id),candidateEvents:agentView.events,loading:agentView.loading,error:agentView.error}));
  }
  async function openAgent(scope,id='',refresh=false){
    if(!run||!['task','candidate'].includes(scope)||scope==='candidate'&&!id)return;
    const previous=agentView,g=generation,r=runGeneration,d=++agentGeneration;
    const returnTo=previous?.returnTo??actionSelector(scope==='task'?'agent_task':'agent_candidate',id);
    if(scope==='candidate'){
      const row=candidate(id);detail=null;confirmation=null;detailGeneration++;
      focusedCandidate=row??null;
    }else if(previous?.scope==='candidate'&&!detail&&!confirmation)focusedCandidate=null;
    agentView={scope,id:scope==='candidate'?id:'',g,r,returnTo,events:previous?.id===id?previous.events:[],loading:scope==='candidate'||refresh,error:''};
    drawer.open(agentCollaboration(run,{scope,candidate:candidate(id),candidateEvents:agentView.events,loading:agentView.loading}),{resetScroll:!previous||previous.scope!==scope||previous.id!==id});
    if(scope==='task'&&!refresh)return;
    const runId=run.id;
    try{
      const value=await api('screening.get',{run_id:runId,...pagination(),...(scope==='candidate'?{candidate_id:id}:{})});
      if(!current(g,r)||d!==agentGeneration||run?.id!==runId)return;
      if(scope==='candidate'){
        const row=value.candidate?.id===id?value.candidate:value.candidates?.find(c=>c.id===id);
        if(!row)throw Error('未读取到所选达人，请关闭后刷新任务。');
        if(!focusedCandidate||row.version>=focusedCandidate.version)focusedCandidate=row;
        agentView.events=mergeAgentEvents(agentView.events,value.candidateEvents??[],id);
      }
      applyResult(value);agentView.loading=false;paint();
    }catch(e){
      if(current(g,r)&&d===agentGeneration){agentView.loading=false;agentView.error=screeningErrorMessage(e.code,e.message);syncDrawer();}
    }
  }
  function pagination(offset=run?.offset||0){
    return {offset,sort:resultSort,...(resultSort==='recommendation'&&run?.sortVersion?{sort_version:run.sortVersion}:{}),...(focusedId()?{candidate_id:focusedId()}:{})};
  }
  function applyResult(value){
    const previous=run,id=focusedId();if(previous?.id===value.id&&Number.isFinite(value.version)&&value.version<previous.version)return false;run=value;
    if(previous?.id===value.id&&value.listUpdated)listNotice='结果已更新，列表已回到第一页。复核操作按达人 ID 定位。';
    if(!id)return;
    const current=value.candidate?.id===id?value.candidate:value.candidates?.find(c=>c.id===id);
    if(!current){if(agentView?.scope==='candidate')return;focusedCandidate=null;confirmation=null;detail=null;detailGeneration++;return;}
    focusedCandidate=current;
    if(agentView?.id===id)agentView.events=mergeAgentEvents(agentView.events,[...(value.candidateEvents??[]),...(value.events??[])],id);
    if(candidateFreshness(current)==='expired'){
      confirmation=null;detail=null;detailGeneration++;listNotice='当前复核的资料已过期，已关闭确认。请重新获取资料后再决定。';return;
    }
    if(detail){
      const events=new Map((detail.events??[]).map(e=>[e.id,e]));
      for(const event of [...(value.candidateEvents??[]),...(value.events??[])])if(event.candidate_id===id)events.set(event.id,event);
      detail={...detail,events:[...events.values()]};
    }
  }
  function paint() {
    const el = root();
    if (el && projectId) {
      const active = document.activeElement;
      const activeSelector=active?.dataset?.screeningAction?actionSelector(active.dataset.screeningAction,active.dataset.candidate):active?.dataset&&Object.hasOwn(active.dataset,'screeningSort')?'[data-screening-sort]':null;
      const editingId=confirmation?.id??detail?.id;
      const editing = editingId && active?.dataset?.screeningNote === editingId && el.contains?.(active) ? {
        id: editingId, value: active.value,
        start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection
      } : null;
      if (editing) notes.set(editing.id, editing.value);
      const filterViews=captureFilterViews(el);
      el.innerHTML = content();
      restoreFilterViews(el,filterViews);
      afterRender();
      if (editing && (confirmation?.id??detail?.id) === editing.id) {
        const restored = el.querySelector(`[data-screening-note="${editing.id}"]`);
        if (typeof restored?.focus === 'function') restored.focus({preventScroll: true});
        if (typeof restored?.setSelectionRange === 'function' && Number.isInteger(editing.start) && Number.isInteger(editing.end)) {
          restored.setSelectionRange(editing.start, editing.end, editing.direction);
        }
      }
      if(focusAfterPaint){const selector=focusAfterPaint;focusAfterPaint=null;focusControl(selector);}
      else if(activeSelector&&el.contains?.(active)===false)focusControl(activeSelector);
    }
  }
  const readField = (form, name) => form.elements?.[name]?.value ?? '';
  function rubricForm() {
    const value = criteria || run.rubric || {};
    return `<form class="screening-form" data-screening-form="rubric"><h3>${run.rubric ? '核对本次筛选标准' : '手动填写筛选标准'}</h3>${Object.entries(rubricLabels).map(([k, label]) => `<label>${label}${listKeys.includes(k) ? '（每行一项）' : ''}<textarea name="${k}" ${['product', 'content_goal'].includes(k) ? 'required' : ''} maxlength="${listKeys.includes(k) ? 6500 : 1000}" rows="2">${esc(Array.isArray(value[k]) ? value[k].join('\n') : value[k])}</textarea></label>`).join('')}${hardFilterFields(value.hard_filters)}<button type="submit" class="primary" ${busy ? 'disabled' : ''}>确认标准并开始本批</button></form>`;
  }
  function proposalForm(){
    if(busy)return '<p role="status" class="discovery-wait">正在整理或保存方案，请稍候。此时还不会发起 YouTube 搜索。</p>';
    return isDiscover()?discoveryForm():rubricForm();
  }
  const proposalKey = () => `${run.id}:${run.discovery?.planRevision??0}:${run.discovery?.phase==='empty'?'empty':'plan'}`;
  function seedProposal(){
    const key=proposalKey();if(searchDraftKey===key&&searchDraft)return;
    const saved=planDrafts.get(key);searchDraftKey=key;
    searchDraft=JSON.parse(JSON.stringify(saved?.searchPlan??run.discovery?.searchPlan??{queries:[{q:'',publishedDays:connection?.discovery?.queryLimits?.defaultDays??180}],rationale:''}));
    if(!run.settings?.rubric_confirmed)criteria=saved?.rubric??null;
  }
  const readRubric = form => ({...Object.fromEntries(Object.keys(rubricLabels).map(k=>[k,listKeys.includes(k)?readField(form,k).split('\n').map(v=>v.trim()).filter(Boolean):readField(form,k).trim()])),...readHardFilters(name=>readField(form,name))});
  function readSearch(form){
    return {queries:searchDraft.queries.map((_,i)=>({q:readField(form,`query_q_${i}`),publishedDays:Number(readField(form,`query_days_${i}`)),...(readField(form,`query_language_${i}`)?{relevanceLanguage:readField(form,`query_language_${i}`)}:{}),...(readField(form,`query_region_${i}`)?{regionCode:readField(form,`query_region_${i}`)}:{})})),rationale:readField(form,'search_rationale')};
  }
  function captureProposal(form){
    if(!form||!searchDraft)return;
    searchDraft=readSearch(form);if(!run.settings?.rubric_confirmed)criteria=readRubric(form);
    planDrafts.set(searchDraftKey,{rubric:criteria,searchPlan:JSON.parse(JSON.stringify(searchDraft))});
  }
  function checkedSearch(){
    const limits=connection?.discovery,remaining=run.discovery?.searchCalls?.remaining??limits?.maxSearchCalls??0,queries=searchDraft?.queries??[];
    if(!limits)return {error:'当前服务尚未就绪，请刷新连接状态。'};
    if(!queries.length||queries.length>Math.min(limits.maxSearchCalls,remaining))return {error:`本次还可搜索 ${remaining} 次，请保留 1 至 ${Math.min(limits.maxSearchCalls,remaining)} 条搜索词。`};
    const seen=new Set(),normalized=[];
    for(const row of queries){
      const q=row.q.trim(),days=row.publishedDays;
      if(!q||q.length>limits.queryLimits.maxChars)return {error:`每条搜索词需填写 1 至 ${limits.queryLimits.maxChars} 个字符。`};
      if(!Number.isInteger(days)||days<limits.queryLimits.minDays||days>limits.queryLimits.maxDays)return {error:`时间范围需为 ${limits.queryLimits.minDays} 至 ${limits.queryLimits.maxDays} 天的整数。`};
      if(row.relevanceLanguage&&!limits.languageCodes.includes(row.relevanceLanguage)||row.regionCode&&!limits.regionCodes.includes(row.regionCode))return {error:'请从支持的搜索语言和地区中选择。'};
      const value={q,publishedDays:days,...(row.relevanceLanguage?{relevanceLanguage:row.relevanceLanguage}:{}),...(row.regionCode?{regionCode:row.regionCode}:{})};
      const key=JSON.stringify({...value,q:q.normalize('NFKC').replace(/\s+/gu,' ').toLowerCase()});if(seen.has(key))return {error:'搜索词与范围重复，请修改或删除重复项。'};seen.add(key);normalized.push(value);
    }
    if(!searchDraft.rationale.trim()||searchDraft.rationale.trim().length>600)return {error:'请填写不超过 600 字的搜索思路。'};
    return {plan:{queries:normalized,rationale:searchDraft.rationale.trim()}};
  }
  function codeOptions(codes,value,type){
    let names;try{names=new Intl.DisplayNames(['zh-CN'],{type});}catch{}
    return '<option value="">不限定</option>'+(codes??[]).map(code=>{let name=code;try{name=names?.of(code)??code;}catch{}return `<option value="${esc(code)}" ${value===code?'selected':''}>${esc(name)}（${esc(code)}）</option>`;}).join('');
  }
  function discoveryForm(){
    seedProposal();const value=criteria||run.rubric||{},locked=run.settings?.rubric_confirmed,limits=connection?.discovery,remaining=run.discovery?.searchCalls?.remaining??limits?.maxSearchCalls??0;
    if(run.discovery?.dataExpired||!remaining)return '<p class="notice">本任务无法继续搜索。请保留历史记录，并新建找人任务。</p>';
    return `<form class="screening-form discovery-plan" data-screening-form="discovery"><h3>${locked?'调整剩余搜索词':'确认标准与找人方案'}</h3>${locked?'':'<div class="discovery-rubric-fields">'+Object.entries(rubricLabels).map(([k,label])=>`<label>${label}${listKeys.includes(k)?'（每行一项）':''}<textarea name="${k}" ${['product','content_goal'].includes(k)?'required':''} maxlength="${listKeys.includes(k)?6500:1000}" rows="2">${esc(Array.isArray(value[k])?value[k].join('\n'):value[k])}</textarea></label>`).join('')+hardFilterFields(value.hard_filters)+'</div>'}<h4>YouTube 搜索词</h4><div class="discovery-query-list">${searchDraft.queries.map((q,i)=>`<fieldset class="discovery-query"><legend>搜索词 ${i+1}</legend><label>搜索内容<input name="query_q_${i}" required maxlength="${esc(limits?.queryLimits?.maxChars??120)}" value="${esc(q.q)}" placeholder="例如 camping speaker review"></label><details><summary>搜索范围：最近 ${esc(q.publishedDays)} 天${q.relevanceLanguage?' · '+esc(q.relevanceLanguage):''}${q.regionCode?' · '+esc(q.regionCode):''}</summary><div class="discovery-query-scope"><label>最近多少天<input name="query_days_${i}" type="number" min="${esc(limits?.queryLimits?.minDays??30)}" max="${esc(limits?.queryLimits?.maxDays??365)}" step="1" required value="${esc(q.publishedDays)}"></label><label>相关语言<select name="query_language_${i}">${codeOptions(limits?.languageCodes,q.relevanceLanguage,'language')}</select></label><label>可观看地区<select name="query_region_${i}">${codeOptions(limits?.regionCodes,q.regionCode,'region')}</select></label></div></details>${button('删除这条搜索词','remove_query',String(i),busy||searchDraft.queries.length===1)}</fieldset>`).join('')}</div>${button('添加搜索词','add_query','',busy||searchDraft.queries.length>=Math.min(limits?.maxSearchCalls??0,remaining))}<label>搜索思路<textarea name="search_rationale" required maxlength="600" rows="2">${esc(searchDraft.rationale)}</textarea></label><p class="discovery-budget" data-discovery-budget>本次将预约 ${searchDraft.queries.length} 次搜索（剩余可预约 ${remaining} 次，已预约 ${text(run.discovery?.searchCalls?.reserved??0)} 次）。</p><p role="status" data-discovery-validation>${esc(checkedSearch().error??'')}</p><button class="primary" type="submit" ${busy||!creationReady()||checkedSearch().error?'disabled':''}>确认方案并开始找人</button></form>`;
  }
  function discoveryProgress(){
    if(!isDiscover())return '';
    const d=run.discovery??{},calls=d.searchCalls??{},p=d.progress??{},actions=d.recovery?.resolutions??[];
    if(run.status==='complete')return `<section class="panel discovery-progress discovery-progress--complete" aria-label="找人已完成">${filterProgress(d.filtering,{candidates:run.candidates,viewKey:'page-'+run.id+'-complete',compact:true,discovery:d})}</section>`;
    const key=`${run.id}:${d.planRevision}:${calls.reserved}:${d.phase}`;
    if(recoveryKey!==key){recoveryKey=key;recoveryQueries.clear();for(const q of d.queries??[])if(q.status==='pending')recoveryQueries.add(q.id);checks.delete('discovery');}
    const labels={resume:'继续召回',retry:d.recovery?.requiresQuerySelection?'继续所选搜索':'重试这条搜索',skip:'跳过这条搜索',finish_searches:'停止搜索，核验已找到的频道',partial:d.filtering?`只采用硬条件已通过的 ${d.filtering.passed??0} 位候选`:`只采用已核验的 ${p.hydratedChannels??0} 位达人`};
    return `<section class="panel discovery-progress"><h2>${d.phase==='empty'?'暂时没有可进入深筛的达人':d.phase==='completed'?'找人已完成':'搜索与核验进度'}</h2>${discoveryMetrics(d)}${filterProgress(d.filtering,{candidates:run.candidates,viewKey:'page-'+run.id})}${d.errorCode?`<p class="notice">${esc(screeningErrorMessage(d.errorCode))}</p>`:''}${d.phase==='empty'?'<p>可在剩余搜索预算内调整搜索词。</p>':''}${actions.length&&writable()?`<div class="discovery-recovery">${d.recovery.requiresUnknownConfirmation?`<label><input type="checkbox" data-screening-check="discovery" ${checks.get('discovery')?'checked':''}>我理解上次搜索可能已经消耗配额，继续搜索会占用新的预约</label>`:''}${d.recovery.requiresQuerySelection?`<fieldset><legend>选择继续执行的搜索词（最多 ${text(calls.remaining)} 条）</legend>${(d.queries??[]).filter(q=>q.status==='pending').map(q=>`<label><input type="checkbox" data-discovery-query="${esc(q.id)}" ${recoveryQueries.has(q.id)?'checked':''}>${esc(q.spec?.q)}</label>`).join('')}<p data-discovery-selection>已选择 ${recoveryQueries.size} 条</p></fieldset>`:''}<div class="screening-actions">${actions.map(a=>button(labels[a]??a,'resolve_'+a,'',busy||!connection?.youtubeConfigured||!connection?.modelConfigured||a==='retry'&&(d.recovery.requiresUnknownConfirmation&&!checks.get('discovery')||d.recovery.requiresQuerySelection&&(!recoveryQueries.size||recoveryQueries.size>calls.remaining)))).join('')}</div></div>`:''}${d.dataExpired||d.phase==='empty'&&!calls.remaining?button('新建找人任务','new','',busy):''}</section>`;
  }
  const noxUI = createNoxSearchUI({
    api,
    refreshCRM,
    toast,
    onRepaint: () => paint(),
  });
  function content() {
    const p=getProject(projectId);if(!p)return '<p class="notice">项目不存在。</p>';
    const write=writable(),discover=isDiscover(),locked=run?.settings?.rubric_confirmed;
    const service=connectionPresentation(connection,run,error);
    const missing = [...new Set([...requiredProviders, ...(connection && sourceType !== 'nox' ? [!connection.youtubeConfigured && 'youtube', !connection.modelConfigured && 'deepseek'].filter(Boolean) : [])])];
    const connect = write && missing.length ? `<div class="notice" role="status">先连接本次任务需要的服务。<div class="actions">${missing.filter(p=>['youtube','deepseek','nox'].includes(p)).map(p=>`<button type="button" data-integration-open="${p}">连接我的 ${{youtube:'YouTube',deepseek:'DeepSeek',nox:'聚星'}[p]}</button>`).join('')}</div></div>` : '';
    const creation=write&&!run?`<section class="panel discovery-create"><div class="screening-mode" role="group" aria-label="找人方式"><button type="button" data-screening-action="source_nox" aria-pressed="${sourceType==='nox'}" ${busy?'disabled':''}>聚星多平台找人</button><button type="button" data-screening-action="source_discover" aria-pressed="${sourceType==='discover'}" ${busy?'disabled':''}>YouTube AI 主动找人</button></div>${sourceType==='nox'?noxUI.render({project:p,writable:write}):`<h2>这次要为谁、找什么样的达人？</h2>${screeningForm(p,{sourceType,draft:draft??{},limits:connection?.discovery,disabled:busy||!creationReady(),pending:busy})}<div role="status">${validation}</div>`}</section>`:'';
    const controls=run?`<section class="panel screening-controls${run.status==='complete'?' screening-controls--complete':''}"><div class="screening-actions">${button('查看协作记录','agent_task')}${button('返回新建任务','new','',busy)}${button('刷新当前任务','reload','',busy)}${write&&processing()?button(auto?'本页正在处理':'继续处理','continue','',busy||auto||run.hasActiveStep||!!confirmation)+button('暂停','pause'):write&&run.status==='paused'&&(!discover||!locked||run.discovery?.phase==='completed')?button('继续处理','resume','',busy||!!confirmation):''}${write&&run.status==='batch_complete'&&run.active_until<(run.total??run.input_count)?button('确认开放下一批（最多20个）','next_batch','',busy||!!confirmation):''}</div>${write&&!locked?`${run.settings?.plan_error?`<p class="notice">标准整理未完成：${esc(screeningErrorMessage(run.settings.plan_error))}。可手动填写${discover?'标准和搜索方案':'标准'}。</p>`:''}${run.settings?.plan_error==='MODEL_OUTCOME_UNKNOWN'?`<label><input type="checkbox" data-screening-check="planner" ${checks.get('planner')?'checked':''}>我确认上次请求可能已计费，允许恢复后重新整理标准</label>`:''}${button('整理 / 重试标准（会调用模型）','plan','',busy||(run.planner_calls??0)>=2)}${proposalForm()}`:write&&discover&&run.discovery?.phase==='empty'?discoveryForm():''}${locked&&run.rubric?`<details class="screening-confirmed"><summary>本次已确认标准（版本 ${text(run.rubric_version)}）</summary>${Object.entries(rubricLabels).map(([k,label])=>`<p>${label}：${esc(Array.isArray(run.rubric[k])?run.rubric[k].join('；'):run.rubric[k])||'未指定'}</p>`).join('')}${hardFilterSummary(run.rubric.hard_filters)}</details>`:''}</section>`:'';
    return `<div class="screening-page">${embedded?`<div class="screening-project-context"><span>${esc(p.name)}</span><a href="#project/${encodeURIComponent(p.id)}">查看本项目</a></div>`:`<div class="heading"><div><h1>YouTube 初筛</h1><p class="sub">${esc(p.name)}</p></div><a href="#project/${encodeURIComponent(p.id)}">返回本项目</a></div>`}${!write?'<p class="notice">仅查看：可浏览已有任务，项目负责人或管理员可操作。</p>':''}${error?`<p class="notice" role="alert" tabindex="-1">${esc(error)}</p>`:''}${connect}${creation}${run?discoveryProgress()+controls:''}${run&&(!discover||run.candidates?.length||run.discovery?.phase==='completed')?`${screeningResults(run,{sort:resultSort,readOnly:!write,busy,focusCandidate:focusedCandidate,listNotice})}<div class="screening-actions">${run.offset?button('上一页','previous','',busy):''}${run.nextOffset!=null?button('下一页','next','',busy):''}</div>`:''}<details class="panel screening-connection" ${service.open?'open':''}><summary><span>连接状态与处理范围</span><span class="connection-status" data-tone="${service.tone}"><span class="connection-dot" aria-hidden="true"></span>${esc(service.label)}${service.tone==='success'&&connection?.modelName?` · ${esc(connection.modelName)}`:''}</span></summary>${service.code?`<p class="notice error">${esc(screeningErrorMessage(service.code))}</p>`:''}<p role="status">${connection?connection.youtubeConfigured&&connection.modelConfigured?'YouTube 与 DeepSeek 服务已配置':'真实筛选暂不能开始：YouTube 或模型服务尚未配置。':'正在检查连接配置'}</p>${connection&&!connection.discovery&&sourceType==='discover'?'<p class="notice">当前服务暂不支持 YouTube 主动找人，请刷新连接状态或使用聚星多平台找人。</p>':''}<p>当前模型：${text(connection?.modelName)} · 每批最多 ${text(connection?.batchSize??20)} 位</p>${write?button('查看合成流程样例','demo','',busy):''}</details><details class="panel screening-history"><summary>已有任务（${items.length}）</summary><div class="screening-actions">${items.map(i=>button(`${i.mode==='demo'?'合成样例 / ':''}${statuses[i.status]||i.status} · ${formatTaskTime(i.created_at)}`,'select',i.id,busy,i.created_at||'时间未记录')).join('')||'<p>暂无任务</p>'}${button('刷新任务列表','list','',busy)}</div></details></div>`;
  }
  function render() {
    return `<div id="screening-root" class="screening-root">${content()}</div>`;
  }
  async function refreshConnections() {
    if (!projectId) return;
    const g = generation;
    try {
      const next = await api('screening.status', {});
      if (!current(g)) return;
      connection = next; requiredProviders = []; error = '';
      paint();
      if (sourceType === 'nox') await noxUI.refreshStatus();
    } catch (failure) { fail(failure, g); }
  }
  async function open(id,options={}) {
    leave();
    projectId = id;
    embedded=options.embedded===true;sourceChanged=options.onSourceChange??null;
    sourceType=['discover','nox'].includes(options.sourceType)?options.sourceType:(embedded?'discover':'manual');
    if(sourceType==='nox')noxUI.activate();
    resultSort='recommendation';listNotice='';
    draft = creationDrafts.get(projectId+':'+sourceType)??null;
    connection = null;
    requiredProviders = [];
    items = [];
    run = null;
    checks.clear();
    notes.clear();
    selections.clear();chosenMatches.clear();
    error = '';
    validation = '';
    const g = generation;
    paint();
    try {
      const [s, l] = await Promise.all([api('screening.status', {}), api('screening.list', {
        project_id: id
      })]);
      if (!current(g)) return;
      connection = s;
      items = l.items || [];
      paint();
    } catch (e) {
      fail(e, g);
    }
  }
  function leave() {
    drawer.close(false);agentGeneration++;agentView=null;focusAfterPaint=null;
    noxUI.leave();
    saveDraft();
    stop();
    generation++;
    runGeneration++;
    detailGeneration++;
    displayGeneration++;
    projectId = '';
    criteria = null;
    searchDraft=null;searchDraftKey='';recoveryKey='';recoveryQueries.clear();sourceChanged=null;
    retireCreateRequest();
    run = null;
    busy = false;
    detail = null;
    focusedCandidate=null;confirmation=null;listNotice='';
  }
  async function select(id) {
    drawer.close(false);agentGeneration++;agentView=null;focusAfterPaint=null;
    stop();
    const g = generation,
      r = ++runGeneration;
    displayGeneration++;
    detail = null;
    focusedCandidate=null;confirmation=null;listNotice='';
    criteria = null;
    searchDraft=null;searchDraftKey='';recoveryKey='';
    retireCreateRequest();
    checks.clear();
    notes.clear();
    selections.clear();chosenMatches.clear();
    error = '';
    busy = true;
    paint();
    try {
      const value = await api('screening.get', {
        run_id: id,sort:resultSort,offset:0
      });
      if (!current(g, r)) return;
      applyResult(value);
    } catch (e) {
      fail(e, g, r);
    } finally {
      if (current(g, r)) {
        busy = false;
        paint();
      }
    }
  }
  async function reload(g = generation, r = runGeneration) {
    const id = run?.id;
    const display=displayGeneration;
    if (!id) return;
    const value = await api('screening.get', {
      run_id: id,
      ...pagination()
    });
    if (current(g, r) && run?.id === id && display===displayGeneration) {
      applyResult(value);
      paint();
    }
    return value;
  }
  // A response releases the single request slot before another step is scheduled.
  function schedule() {
    clearTimer(timer);
    if (!auto || !writable() || !processing() || advancePromise || busy || run.hasActiveStep || confirmation) return;
    const g = generation,
      r = runGeneration;
    timer = setTimer(() => {
      if (current(g, r) && auto) advance(g, r);
    }, 150);
  }
  async function advance(g, r) {
    if (!current(g, r) || !auto || advancePromise || busy || !processing() || !writable() || run.hasActiveStep || confirmation) return;
    const id = run.id;
    const display=displayGeneration;
    advancePromise = api('screening.advance', {
      run_id: id,
      version: run.version,
      ...pagination()
    });
    const pending = advancePromise;
    try {
      const value = await pending;
      if (!current(g, r) || run?.id !== id || display!==displayGeneration) return;
      applyResult(value);
      paint();
    } catch (e) {
      if (current(g, r)&&display===displayGeneration) {
        stop();
        if(['CONFLICT','DISCOVERY_OUTCOME_UNKNOWN','DISCOVERY_ACTION_REQUIRED','MODEL_OUTCOME_UNKNOWN','EVIDENCE_EXPIRED'].includes(e.code)){
          try{await reload(g,r);}catch{}
        }
        fail(e, g, r);
      }
    } finally {
      if (advancePromise === pending) {
        advancePromise = null;
        schedule();
      }
    }
  }
  async function mutate(action, extra = {}, enable = false) {
    if (busy || !writable() || !run) return;
    stop();
    busy = true;
    const g = generation,
      r = runGeneration;
    error = '';
    paint();
    try {
      const value = await api('screening.' + action, {
        run_id: run.id,
        version: run.version,
        ...(['confirm_discovery','resolve_discovery'].includes(action)?{}:pagination()),
        ...extra
      });
      if (!current(g, r)) return;
      applyResult(value);
      if(action==='plan'&&!value.settings?.plan_error){criteria=null;searchDraft=null;searchDraftKey='';if(value.id)planDrafts.delete(proposalKey());}
      if (enable) auto = true;
      return value;
    } catch (e) {
      fail(e, g, r);
    } finally {
      if (current(g, r)) {
        busy = false;
        paint();
        schedule();
      }
    }
  }
  // An advance claim bumps the version. Read its checkpoint before pausing by CAS.
  async function pause() {
    stop();
    if (!run || !writable() || busy) return;
    const g = generation,
      r = runGeneration;
    busy = true;
    paint();
    try {
      if (advancePromise) await advancePromise.catch(() => {});
      if (!current(g, r)) return;
      await reload(g, r);
      if (!current(g, r)) return;
      try {
        const value = await api('screening.pause', {
          run_id: run.id,
          version: run.version,
          ...pagination()
        });
        if (current(g, r)) applyResult(value);
      } catch (e) {
        if (e.code !== 'CONFLICT') throw e;
        await reload(g, r);
        if (!current(g, r)) return;
        const value = await api('screening.pause', {
          run_id: run.id,
          version: run.version,
          ...pagination()
        });
        if (current(g, r)) applyResult(value);
      }
    } catch (e) {
      fail(e, g, r);
    } finally {
      if (current(g, r)) {
        busy = false;
        paint();
      }
    }
  }
  async function create(mode, values) {
    if (busy || !writable()) return;
    if(mode!=='demo'&&!creationReady()){error='真实筛选暂不能开始，请先恢复 YouTube 与模型服务连接。';paint();return;}
    const g = generation,
      r = ++runGeneration;
    stop();
    criteria = null;
    focusedCandidate=null;confirmation=null;detail=null;listNotice='';
    searchDraft=null;searchDraftKey='';
    checks.clear();
    notes.clear();
    selections.clear();chosenMatches.clear();
    error = '';
    validation = '';
    draft = values || draft;
    if(mode!=='demo')saveDraft();
    let payload;
    if (mode === 'demo') payload = {
      project_id: projectId,
      mode: 'demo',
      brief_override: '虚构演示：便携音箱，希望获得户外测试内容。所有频道及结论均为脚本示例。',
      input_text: '@fictionaltrailaudio\n@fictionalcooking\n@fictionalunknown'
    };else {
      if (!values?.brief_override?.trim() || values.brief_override.length > 5000) {
        error = '请填写不超过 5,000 字的 brief。';
        paint();
        return;
      }
      if(sourceType==='discover'){
        const target=Number(values.targetCount??connection.discovery.defaultTargetCount);
        if(!Number.isInteger(target)||target<1||target>connection.discovery.maxCandidates){error=`深筛人数需为 1 至 ${connection.discovery.maxCandidates} 的整数。`;paint();return;}
        payload={project_id:projectId,mode:'live',sourceType:'discover',brief_override:values.brief_override,targetCount:target};
      }else try {
        const parsed = parseYouTubeList(values.input_text);
        validation = `<p>有效 ${parsed.items.length} 个 · 重复 ${parsed.duplicates} 行</p>${parsed.errors.map(e => `<p>第 ${e.row} 行：${esc(e.message)}</p>`).join('')}`;
        if (!parsed.items.length) throw Error('没有有效的 YouTube 链接或 @handle。');
      } catch (e) {
        error = e.message;
        paint();
        return;
      }
      if(sourceType!=='discover')payload = {project_id:projectId,mode:'live',brief_override:values.brief_override,input_text:values.input_text};
    }
    // Keep this ID across transport retries; any payload edit creates a new request.
    const key = JSON.stringify(payload);
    if (idKey !== key) {
      idKey = key;
      requestId = globalThis.crypto?.randomUUID?.() || `screening-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    busy = true;
    paint();
    try {
      const value = await api('screening.create', {
        ...payload,
        request_id: requestId
      });
      if (!current(g, r)) return;
      // A returned run completes this create attempt, even if planning later fails.
      retireCreateRequest();
      run = value;
      busy = false;
      await plan(false);
    } catch (e) {
      fail(e, g, r);
    } finally {
      if (current(g, r)) {
        busy = false;
        paint();
      }
    }
  }
  async function plan(confirm) {
    if (!run || busy || !writable() || (run.planner_calls ?? 0) >= 2) return;
    if(run.mode!=='demo'&&(!connection?.youtubeConfigured||!connection?.modelConfigured)){error='请先恢复 YouTube 与模型服务连接。';paint();return;}
    const g = generation,
      r = runGeneration;
    if (run.settings?.plan_error === 'MODEL_OUTCOME_UNKNOWN' && !confirm) {
      error = '请先确认未知请求可能已经计费，再恢复并重试。';
      paint();
      return;
    }
    if (run.status === 'paused') {
      await mutate('resume');
      if (!current(g, r) || !run || run.status === 'paused') return;
    }
    checks.delete('planner');
    await mutate('plan', confirm ? {
      confirm_unknown: true
    } : {});
  }
  function candidate(id) {
    return focusedCandidate?.id===id?focusedCandidate:run?.candidates?.find(c => c.id === id);
  }
  function humanControls(c) {
    const b = c.body || {},
      write = writable(),
      expiry = candidateFreshness(c)!=='fresh',
      ack = needsGapAcknowledgement(c);
    return `<div class="screening-human">${!write ? '<p>仅查看</p>' : `<label>人工说明（必填，最多 2,000 字）<textarea data-screening-note="${esc(c.id)}" maxlength="2000">${esc(notes.get(c.id) || '')}</textarea></label>${ack ? `<label><input type="checkbox" data-screening-check="ack-${esc(c.id)}" ${checks.get('ack-' + c.id) ? 'checked' : ''}>我已查看资料缺口与审查保留意见，仍确认先加入项目沟通</label>` : ''}${c.stage === 'unknown_outcome' ? `<label><input type="checkbox" data-screening-check="retry-${esc(c.id)}" ${checks.get('retry-' + c.id) ? 'checked' : ''}>上次请求可能已计费，我确认重新调用</label>` : ''}<div class="screening-actions">${['human', 'unknown_outcome'].includes(c.stage) ? button('暂缓', 'hold', c.id, busy) + button('不采纳', 'reject', c.id, busy) : ''}${button(run.mode === 'demo' ? '样例不能入库' : '人工确认并关联项目', 'attach', c.id, busy || run.mode !== 'live' || expiry || c.stage !== 'human' || !b.assessment)}${['failed', 'unknown_outcome'].includes(c.stage) && b.retryable !== false ? button('重试当前步骤', 'retry', c.id, busy) : ''}${expiry ? button('用原标识新建筛选', 'from_aliases', c.id, busy) : ''}</div>${selections.has(c.id) ? `<label>匹配到多个已有档案，请选择<select data-screening-selection="${esc(c.id)}"><option value="">请选择</option>${selections.get(c.id).map(m => `<option value="${esc(m.id)}" ${chosenMatches.get(c.id)===m.id?'selected':''}>${esc(m.name)} / ${esc(m.handle || '未填写账号')} / ${esc(m.profile_url || '未填写主页')}</option>`).join('')}</select></label>` : ''}`}</div>`;
  }
  async function showEvidence(id) {
    const c = candidate(id);
    if (!c) return;
    const g = generation,
      r = runGeneration,
      d = ++detailGeneration,
      version = run.version;
    try {
      const value = await api('screening.get', {
        run_id: run.id,
        ...pagination(),candidate_id:id
      });
      if (!current(g, r) || d !== detailGeneration || run?.version !== version) return;
      detail=null;confirmation=null;focusedCandidate=value.candidate??value.candidates?.find(c=>c.id===id)??c;
      applyResult(value);
      detail = {
        id,
        events: value.candidateEvents || []
      };
      paint();
    } catch (e) {
      if (d === detailGeneration && run?.version === version) fail(e, g, r);
    }
  }
  async function human(action, id) {
    const c = candidate(id);
    if (!c || !writable() || busy) return;
    const b = c.body || {},
      note = notes.get(id)?.trim(),
      ack = checks.get('ack-' + id),
      extra = {
        candidate_id: id,
        candidate_version: c.version
      };
    if (action === 'retry') {
      if (!['failed', 'unknown_outcome'].includes(c.stage) || b.retryable === false) return;
      if (c.stage === 'unknown_outcome' && !checks.get('retry-' + id)) {
        error = '请确认上次请求可能已经计费。';
        focusAfterPaint=`[data-screening-check="retry-${selectorValue(id)}"]`;
        paint();
        return;
      }
      checks.delete('retry-' + id);
      return mutate('retry', {
        ...extra,
        ...(c.stage === 'unknown_outcome' ? {
          confirm_unknown: true
        } : {})
      });
    }
    if (!note || note.length>2000) {
      error = '请填写不超过 2,000 字的人工说明。';
      focusAfterPaint=`[data-screening-note="${selectorValue(id)}"]`;
      paint();
      return;
    }
    if (action !== 'attach') return mutate('decide', {
      ...extra,
      decision: action,
      note
    });
    if (run.mode !== 'live' || c.stage !== 'human' || !b.assessment || candidateFreshness(c)!=='fresh') return;
    if (needsGapAcknowledgement(c) && !ack) {
      error = '请确认资料缺口或未完成的审查。';
      focusAfterPaint=`[data-screening-check="ack-${selectorValue(id)}"]`;
      paint();
      return;
    }
    const selected = root()?.querySelector(`[data-screening-selection="${id}"]`)?.value ?? chosenMatches.get(id);
    if (selections.has(id) && !selected) {
      error = '请选择一个已有档案。';
      focusAfterPaint=`[data-screening-selection="${selectorValue(id)}"]`;
      paint();
      return;
    }
    stop();
    busy = true;
    const g = generation,
      r = runGeneration;
    error = '';
    paint();
    try {
      // Source facts are server-owned; the human sends only IDs and their decision.
      const value = await api('screening.attach', {
        run_id: run.id,
        version: run.version,
        ...extra,
        note,
        ...(ack ? {
          acknowledge_gaps: true
        } : {}),
        ...(selected ? {
          existing_creator_id: selected
        } : {})
      });
      if (!current(g, r)) return;
      if (value.needs_selection) {
        selections.set(id, (value.matches || []).slice(0, 50));
        if(!value.matches?.some(m=>m.id===chosenMatches.get(id)))chosenMatches.delete(id);
        focusAfterPaint=`[data-screening-selection="${selectorValue(id)}"]`;
        return;
      }
      await reload(g, r);
      if (!current(g, r)) return;
      await refreshCRM();
      if (current(g, r)){confirmation=null;detail=null;focusedCandidate=null;focusAfterPaint=actionSelector('evidence',id);toast('已关联到项目');}
    } catch (e) {
      // An interrupted attachment may have saved a creator checkpoint. Refresh
      // versions and public state without replaying the human's approval.
      if (current(g, r)) {try {await reload(g, r);} catch {}}
      fail(e, g, r);
    } finally {
      if (current(g, r)) {
        busy = false;
        paint();
      }
    }
  }
  function compactConfirmation(c){
    const action=confirmation?.action,b=c.body??{},ack=action==='attach'&&needsGapAcknowledgement(c);
    const label={attach:'确认加入本项目',reject:'确认本轮跳过',hold:'确认暂缓',retry:'确认恢复此步骤'}[action];
    const selected=selections.get(c.id);
    return `<form class="screening-form result-confirmation" data-screening-form="human" data-candidate="${esc(c.id)}"><h4>${esc(label)}</h4><p>${action==='attach'?'加入项目只建立跟进关系，不会发送邮件。':action==='retry'?'恢复当前步骤并继续执行。':'仅作用于本次筛选，不设置全局“不再联系”。'}</p>${action==='retry'?(c.stage==='unknown_outcome'?`<label><input type="checkbox" data-screening-check="retry-${esc(c.id)}" ${checks.get('retry-'+c.id)?'checked':''}>上次请求可能已计费，我确认重新调用</label>`:''):`${action==='reject'||action==='hold'?`<label>选用一个原因（可再编辑）<select data-screening-reason="${esc(c.id)}"><option value="">自行填写，或选择原因</option>${['内容方向不匹配','当前合作范围不合适','缺少必要资料，暂缓联系','本轮不安排合作'].map(reason=>`<option value="${esc(reason)}">${esc(reason)}</option>`).join('')}</select></label>`:''}<label>人工说明（必填，最多 2,000 字）<textarea data-screening-note="${esc(c.id)}" required maxlength="2000" rows="2">${esc(notes.get(c.id)??'')}</textarea></label>`}${ack?`<label><input type="checkbox" data-screening-check="ack-${esc(c.id)}" ${checks.get('ack-'+c.id)?'checked':''}>我已查看资料缺口与审查保留意见，仍确认先加入项目沟通</label>`:''}${selected?`<label>选择本次核验匹配到的已有档案<select data-screening-selection="${esc(c.id)}" required><option value="">请选择</option>${selected.map(m=>`<option value="${esc(m.id)}" ${chosenMatches.get(c.id)===m.id?'selected':''}>${esc(m.name)} / ${esc(m.handle||'未填写账号')} / ${esc(m.profile_url||'未填写主页')}</option>`).join('')}</select></label>`:''}<div class="screening-actions"><button type="submit" class="primary" ${busy||!writable()||action==='attach'&&(candidateFreshness(c)!=='fresh'||c.stage!=='human'||run.mode!=='live')?'disabled':''}>${esc(label)}</button>${button('取消','close_review',c.id,busy)}</div></form>`;
  }
  async function prepareReview(id,action){
    if(busy||!writable()||!['attach','reject','hold','retry'].includes(action)||!candidate(id))return;
    stop();busy=true;displayGeneration++;const g=generation,r=runGeneration,d=++detailGeneration,runId=run.id;error='';paint();
    try{
      if(advancePromise)await advancePromise.catch(()=>{});if(!current(g,r)||run?.id!==runId)return;
      const value=await api('screening.get',{run_id:runId,...pagination(),candidate_id:id});
      if(!current(g,r)||d!==detailGeneration||run?.id!==runId)return;
      const fresh=value.candidate??value.candidates?.find(c=>c.id===id);if(!fresh)throw Error('这位达人已不可用，请刷新结果。');
      detail=null;confirmation=null;focusedCandidate=fresh;applyResult(value);
      if(action==='attach'&&(run.mode!=='live'||fresh.stage!=='human'||!fresh.body?.assessment||candidateFreshness(fresh)!=='fresh'))throw Error('请核对当前状态和资料有效期，暂不能加入项目。');
      if(['reject','hold'].includes(action)&&(!['human','unknown_outcome'].includes(fresh.stage)||candidateFreshness(fresh)==='expired'))throw Error('当前阶段暂不支持人工决定。');
      if(action==='retry'&&(!['failed','unknown_outcome'].includes(fresh.stage)||fresh.body?.retryable===false))throw Error('当前步骤不能直接恢复。');
      confirmation={id,action};
      focusAfterPaint=action==='retry'?(fresh.stage==='unknown_outcome'?`[data-screening-check="retry-${selectorValue(id)}"]`:`[data-screening-form="human"] [type="submit"]`):`[data-screening-note="${selectorValue(id)}"]`;
    }catch(e){fail(e,g,r);}finally{if(current(g,r)){busy=false;paint();}}
  }
  async function submitReview(id){
    if(confirmation?.id!==id||busy||!writable())return;
    const action=confirmation.action,g=generation,r=runGeneration,result=await human(action,id);
    if(!current(g,r)||!result||action==='attach')return;
    confirmation=null;detail=null;focusedCandidate=null;focusAfterPaint=actionSelector('evidence',id);paint();
    if(action==='retry'){
      if(run.status==='paused')await mutate('resume',{},true);
      else if(processing()){auto=true;schedule();}
    }
  }
  async function changeResultSort(value){
    if(busy||!run||!['position','recommendation'].includes(value)||value===resultSort)return;
    stop();busy=true;displayGeneration++;detailGeneration++;const g=generation,r=runGeneration,id=run.id;listNotice='';paint();
    try{
      if(advancePromise)await advancePromise.catch(()=>{});if(!current(g,r)||run?.id!==id)return;
      const response=await api('screening.get',{run_id:id,offset:0,sort:value,...(focusedId()?{candidate_id:focusedId()}:{})});
      if(!current(g,r)||run?.id!==id)return;resultSort=value;applyResult(response);listNotice='排序已切换，已返回第一页。';
    }catch(e){fail(e,g,r);}finally{if(current(g,r)){busy=false;paint();}}
  }
  function switchSource(value){
    if(busy||run||!['manual','discover','nox'].includes(value)||sourceType===value)return;
    if(sourceType!=='nox')saveDraft();stop();runGeneration++;sourceType=value;draft=sourceType==='nox'?null:creationDrafts.get(projectId+':'+sourceType)??null;
    criteria=null;searchDraft=null;searchDraftKey='';error='';validation='';retireCreateRequest();if(sourceType==='nox')noxUI.activate();paint();sourceChanged?.(value);
  }
  function syncPlanControls(){
    const form=root()?.querySelector('[data-screening-form="discovery"]');
    if(form&&searchDraft){const result=checkedSearch(),submit=form.querySelector?.('[type="submit"]'),message=form.querySelector?.('[data-discovery-validation]');
      if(submit)submit.disabled=busy||!writable()||!creationReady()||!!result.error;
      if(message)message.textContent=result.error??'';
      form.querySelectorAll?.('.discovery-query').forEach((node,i)=>{const q=searchDraft.queries[i],summary=node.querySelector('summary');if(q&&summary)summary.textContent=`搜索范围：最近 ${q.publishedDays} 天${q.relevanceLanguage?' · '+q.relevanceLanguage:''}${q.regionCode?' · '+q.regionCode:''}`;});
    }
    const retry=root()?.querySelector('[data-screening-action="resolve_retry"]'),d=run?.discovery;
    if(retry&&d)retry.disabled=busy||!writable()||!connection?.youtubeConfigured||!connection?.modelConfigured||d.recovery?.requiresUnknownConfirmation&&!checks.get('discovery')||d.recovery?.requiresQuerySelection&&(!recoveryQueries.size||recoveryQueries.size>d.searchCalls.remaining);
    const selection=root()?.querySelector('[data-discovery-selection]');if(selection)selection.textContent=`已选择 ${recoveryQueries.size} 条`;
  }
  async function resolveSearch(resolution){
    const d=run?.discovery;if(!isDiscover()||busy||!writable()||!d?.recovery?.resolutions?.includes(resolution))return;
    if(!connection?.youtubeConfigured||!connection?.modelConfigured){error='请先恢复 YouTube 与模型服务连接。';paint();return;}
    const extra={resolution};
    if(resolution==='retry'){
      if(d.recovery.requiresUnknownConfirmation&&!checks.get('discovery')){error='请先确认上次搜索可能已经消耗配额。';paint();return;}
      if(d.recovery.requiresUnknownConfirmation)extra.confirm_unknown=true;
      if(d.recovery.requiresQuerySelection){
        const pending=new Set(d.queries.filter(q=>q.status==='pending').map(q=>q.id));
        if(!recoveryQueries.size||recoveryQueries.size>d.searchCalls.remaining||[...recoveryQueries].some(id=>!pending.has(id))){error=`请保留 1 至 ${d.searchCalls.remaining} 条继续执行的搜索词。`;paint();return;}
        extra.query_ids=[...recoveryQueries];
      }
    }
    checks.delete('discovery');await mutate('resolve_discovery',extra,true);
  }
  function afterRender() {
    const el = root();
    if (!el || !projectId) return;
    const form = el.querySelector('[data-screening-form="create"]');
    if (form && draft && form.elements?.input_text) form.elements.input_text.value = draft.input_text || '';
    if (form) {
      const submit = form.querySelector?.('[type="submit"]');
      if (submit) submit.disabled = busy || !writable() || !creationReady();
    }
    if (detail) {
      const c = candidate(detail.id),
        node = el.querySelector(`[data-screening-detail="${detail.id}"]`);
      if (c && node) node.innerHTML = evidence(c, run, detail.events) + humanControls(c);
    }
    if(confirmation){const c=candidate(confirmation.id),node=el.querySelector(`[data-screening-confirm="${confirmation.id}"]`);if(c&&node)node.innerHTML=compactConfirmation(c);}
    syncDrawer();
    const closeReview=()=>{
      if(!confirmation||busy)return;
      const previous=confirmation;confirmation=null;focusedCandidate=null;detailGeneration++;
      focusAfterPaint=actionSelector('prepare_'+previous.action,previous.id);paint();
    };
    el.onkeydown=e=>{if(handleFilterKeydown(e,el))return;if(e.key==='Escape'&&confirmation&&!busy){e.preventDefault();e.stopPropagation?.();closeReview();}};
    el.oninput = e => {
      const p = getProject(projectId);
      if (p && sourceType === 'nox' && noxUI.handleInput(e, p)) return;
      const t = e.target;
      if (t.dataset.screeningNote) notes.set(t.dataset.screeningNote, t.value);
      const f = t.closest?.('form');
      if (f?.dataset.screeningForm === 'create') {draft = {brief_override:readField(f,'brief_override'),...(sourceType==='discover'?{targetCount:readField(f,'targetCount')}:{input_text:readField(f,'input_text')})};saveDraft();}
      if (f?.dataset.screeningForm === 'rubric') criteria = readRubric(f);
      if(f?.dataset.screeningForm==='discovery'){captureProposal(f);syncPlanControls();}
    };
    el.onchange = async e => {
      const p = getProject(projectId);
      if (p && sourceType === 'nox' && noxUI.handleChange(e, p)) return;
      if(Object.hasOwn(e.target.dataset,'screeningSort'))return changeResultSort(e.target.value);
      if(e.target.dataset.screeningReason&&e.target.value){notes.set(e.target.dataset.screeningReason,e.target.value);const field=el.querySelector(`[data-screening-note="${e.target.dataset.screeningReason}"]`);if(field)field.value=e.target.value;}
      if (e.target.dataset.screeningCheck) checks.set(e.target.dataset.screeningCheck, e.target.checked);
      if(e.target.dataset.screeningSelection)chosenMatches.set(e.target.dataset.screeningSelection,e.target.value);
      if(e.target.dataset.discoveryQuery){if(e.target.checked)recoveryQueries.add(e.target.dataset.discoveryQuery);else recoveryQueries.delete(e.target.dataset.discoveryQuery);}
      const f=e.target.closest?.('form');if(f?.dataset.screeningForm==='discovery')captureProposal(f);
      syncPlanControls();
    };
    el.onsubmit = async e => {
      const p = getProject(projectId);
      if (p && sourceType === 'nox' && await noxUI.handleSubmit(e, p)) return;
      const f = e.target;
      if (!f.dataset.screeningForm) return;
      e.preventDefault();
      if(f.dataset.screeningForm==='human')return submitReview(f.dataset.candidate);
      if (f.dataset.screeningForm === 'create') await create('live', {
        brief_override: readField(f, 'brief_override'),
        ...(sourceType==='discover'?{targetCount:readField(f,'targetCount')||connection?.discovery?.defaultTargetCount}:{input_text:readField(f,'input_text')})
      });else if(f.dataset.screeningForm==='discovery'){
        if(!isDiscover()||busy||!writable())return;
        captureProposal(f);const checked=checkedSearch();
        if(checked.error||!creationReady()){error=checked.error||'请先恢复服务连接。';paint();return;}
        const rubric=run.settings?.rubric_confirmed?run.rubric:readRubric(f);
        if(!rubric.product?.trim()||!rubric.content_goal?.trim()){error='请填写产品和内容目标。';paint();return;}
        if(hardFiltersError(rubric.hard_filters)){error=hardFiltersError(rubric.hard_filters);paint();return;}
        await mutate('confirm_discovery',{rubric,searchPlan:checked.plan},true);
      }else if(f.dataset.screeningForm==='rubric'&&!isDiscover()){
        const rubric = readRubric(f);
        if(hardFiltersError(rubric.hard_filters)){error=hardFiltersError(rubric.hard_filters);paint();return;}
        await mutate('confirm_brief', {
          rubric
        }, true);
      }
    };
    el.onclick = async e => {
      if(handleFilterClick(e,el))return;
      const p = getProject(projectId);
      if (p && sourceType === 'nox' && await noxUI.handleClick(e, p)) return;
      const target = e.target.closest?.('[data-screening-action]');
      if (!target) return;
      const a = target.dataset.screeningAction,
        id = target.dataset.candidate;
      if (!a) return;
      e.preventDefault();
      if(a==='agent_task'||a==='agent_candidate')return openAgent(a==='agent_task'?'task':'candidate',id);
      if (a === 'pause') return pause();
      if (a === 'continue') {
        if (writable() && !busy && processing() && !run.hasActiveStep && !confirmation) {
          auto = true;
          schedule();
          paint();
        }
        return;
      }
      if (busy) return;
      if(a.startsWith('prepare_'))return prepareReview(id,a.slice(8));
      if(a==='close_review')return closeReview();
      if(a==='source_discover'||a==='source_nox')return switchSource(a.slice(7));
      if(a==='add_query'||a==='remove_query'){
        if(!isDiscover()||!writable()||run.settings?.rubric_confirmed&&run.discovery?.phase!=='empty')return;
        seedProposal();captureProposal(root()?.querySelector('[data-screening-form="discovery"]'));
        const maximum=Math.min(connection?.discovery?.maxSearchCalls??0,run.discovery?.searchCalls?.remaining??0);
        if(a==='add_query'&&searchDraft.queries.length<maximum)searchDraft.queries.push({q:'',publishedDays:connection.discovery.queryLimits.defaultDays});
        if(a==='remove_query'&&searchDraft.queries.length>1&&Number.isInteger(Number(id))&&Number(id)>=0&&Number(id)<searchDraft.queries.length)searchDraft.queries.splice(Number(id),1);
        planDrafts.set(searchDraftKey,{rubric:criteria,searchPlan:JSON.parse(JSON.stringify(searchDraft))});paint();return;
      }
      if(a.startsWith('resolve_'))return resolveSearch(a.slice(8));
      if (a === 'select') return select(id);
      if (a === 'evidence') return showEvidence(id);
      if (a === 'demo') return create('demo');
      if (a === 'plan') return plan(checks.get('planner') === true);
      if (a === 'resume') return mutate('resume', {}, true);
      if (a === 'next_batch') return mutate('next_batch', {}, true);
      if (['reload', 'previous', 'next'].includes(a)) {
        stop();
        displayGeneration++;detailGeneration++;listNotice='';
        const g = generation,
          r = runGeneration;
        busy = true;
        try {
          if (advancePromise) await advancePromise.catch(() => {});
          if (!current(g, r)) return;
          const offset = a === 'previous' ? Math.max(0, (run.offset || 0) - 50) : a === 'next' ? run.nextOffset : run.offset || 0;
          const v = await api('screening.get', {
            run_id: run.id,
            ...pagination(offset)
          });
          if (current(g, r)) {
            applyResult(v);
          }
        } catch (e) {
          fail(e, g, r);
        } finally {
          if (current(g, r)) {
            busy = false;
            paint();
          }
        }
        return;
      }
      if (a === 'list') {
        const g = generation, r = runGeneration;
        try {
          const v = await api('screening.list', {
            project_id: projectId
          });
          if (current(g, r)) {
            items = v.items || [];
            paint();
          }
        } catch (e) {
          fail(e, g, r);
        }
        return;
      }
      if (a === 'new' || a === 'from_aliases') {
        drawer.close(false);agentGeneration++;agentView=null;focusAfterPaint=null;
        const c = candidate(id);
        const previousSource=sourceType,nextSource=a==='from_aliases'?'manual':isDiscover()?'discover':sourceType;
        saveDraft();sourceType=nextSource;draft=creationDrafts.get(projectId+':'+sourceType)??null;
        stop();
        runGeneration++;
        if (c) draft = {
          brief_override: run.brief,
          input_text: (c.body?.inputAliases || [c.input_key]).join('\n')
        };
        run = null;
        detail = null;
        focusedCandidate=null;confirmation=null;listNotice='';displayGeneration++;
        criteria = null;
        searchDraft=null;searchDraftKey='';recoveryKey='';
        retireCreateRequest();
        checks.clear();
        notes.clear();
        selections.clear();chosenMatches.clear();
        error = '';
        paint();
        if(previousSource!==sourceType){saveDraft();sourceChanged?.(sourceType);}
        return;
      }
      if (['attach', 'hold', 'reject', 'retry'].includes(a)) return human(a, id);
    };
    syncPlanControls();
  }
  return {
    open,
    render,
    afterRender,
    refreshConnections,
    leave
  };
}
