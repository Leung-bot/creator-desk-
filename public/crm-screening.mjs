import { agentCollaboration } from './agent-collaboration.mjs?v=screening-v3';
import { screeningErrorMessage } from './screening-errors.mjs';
import { parseYouTubeList, parseYouTubeInput } from './screening-input.mjs';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
})[c]);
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
const button = (label, action, id = '', disabled = false) => `<button type="button" data-screening-action="${action}" data-candidate="${esc(id)}" ${disabled ? 'disabled' : ''}>${esc(label)}</button>`;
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
export function screeningForm(project) {
  return `<form class="screening-form" data-screening-form="create"><label>本次项目 brief<textarea name="brief_override" required maxlength="5000" rows="4">${esc(project?.brief)}</textarea><small>修改仅保存在本次任务快照，原项目说明不变。</small></label><label>YouTube 链接或 @handle<textarea name="input_text" required maxlength="300000" rows="6" placeholder="每行一个频道、视频链接或 @handle"></textarea><small>最多 1,000 行；无效行会单独列出，有效行可继续。</small></label><button class="primary" type="submit">建立任务并整理标准</button></form>`;
}
function evidence(c, run, events) {
  const b = c.body || {},
    docs = b.evidence?.docs || [],
    v = b.evidence?.views || {},
    expired = c.stage === 'expired';
  return `<div class="screening-evidence"><h4>资料与依据</h4>${expired ? '<p class="notice">资料已过期，仅保留摘要和历史来源。请从原标识新建筛选。</p>' : `<p>订阅数：${text(b.channel?.subscribers)} · 频道设置地区：${text(b.channel?.declaredCountry)} · 受众地区：未知</p><p>当前样本 ${text(v.sampleSize)} 条 · 平均播放 ${text(v.mean)} · 中位数 ${text(v.median)} · 最高单条占比 ${v.maxShare == null ? '未知' : esc((v.maxShare * 100).toFixed(1)) + '%'}</p><p>初始样本 ${text(b.initialSnapshot?.videos?.length ?? 10)} 条 / 当前 ${text(b.videos?.length)} 条（最多 20 条）。仅使用公开元数据，未完整观看视频。频道设置地区不代表受众地区。</p><p>采集：${text(b.fetchedAt)} · 有效至：${text(b.expiresAt)}</p><p>频道描述裁剪：${b.channel?.descriptionTruncated ? '是' : '否或未报告'}</p><div class="screening-table"><table><thead><tr><th>视频 / 日期</th><th>时长</th><th>播放</th><th>赞</th><th>评论</th><th>描述裁剪</th></tr></thead><tbody>${(b.videos || []).map(v => `<tr><td>${source('https://www.youtube.com/watch?v=' + encodeURIComponent(v.id), v.title, run.mode === 'demo')}<br>${text(v.publishedAt)}</td><td>${text(v.duration)}</td><td>${text(v.views)}</td><td>${text(v.likes)}</td><td>${text(v.comments)}</td><td>${v.descriptionTruncated ? '是' : '否或未报告'}</td></tr>`).join('')}</tbody></table></div>`}<p>原标识：${esc((b.inputAliases || [c.input_key]).join(' / '))}</p>${docs.map(d => `<details><summary>${source(d.url, d.id, run.mode === 'demo')}</summary><p class="screening-pre">${esc(d.text)}</p></details>`).join('')}<h4>资料研究</h4>${list(b.research?.notes)}<p>缺失事项</p>${list([...(b.research?.missing || []), ...(b.assessment?.missing || [])])}<h4>匹配依据</h4><p>${esc(b.assessment?.reason)}</p>${citations(b.assessment?.evidence, docs, run.mode === 'demo')}<h4>审查</h4><p>${esc(b.review?.action)} · ${esc(b.review?.reason)}</p>${list(b.review?.requests)}${citations(b.review?.evidence, docs, run.mode === 'demo')}<p>${esc(b.stopReason)}</p><h4>步骤记录（按时间顺序）</h4>${eventRows(events || [])}</div>`;
}
function eventRows(events) {
  return `<ol class="screening-events">${[...events].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id))).map(e => {
    const s = e.summary;
    return `<li><time>${text(e.created_at)}</time> · ${esc(e.role || e.kind)} · ${esc(e.action || s?.action || e.stage || s?.stage)}${e.model || s?.model ? ` · 实际报告模型 ${esc(e.model || s?.model)}` : ''}${s?.tool ? ` · 工具 ${esc(s.tool)}` : ''}<p>${esc(e.reason || s?.reason || '')}</p><p>${esc(typeof s === 'string' ? s : s?.summary || s?.requests?.join?.('；') || '')}</p>${e.code || s?.code ? `<p>${esc(screeningErrorMessage(e.code || s?.code))}</p>` : ''}</li>`;
  }).join('')}</ol>`;
}
export function screeningResults(run) {
  if (!run) return '';
  const counts = run.counts || {},
    usage = run.usage || {};
  return `${agentCollaboration(run)}<section class="panel screening-results">${run.mode === 'demo' ? '<p class="notice">合成脚本示例，未调用模型或YouTube，不能入库</p>' : ''}<h2 role="status" aria-live="polite">${esc(statuses[run.status] || run.status)}</h2><p>收到 ${text(run.total ?? run.input_count)} 个 · 当前开放 ${text(run.active_until)} 个 · 未开放 ${text(counts.unprocessed ?? Math.max(0, (run.total ?? run.input_count ?? 0) - (run.active_until ?? 0)))} 个 · 待人工 ${text(counts.human ?? 0)} 个</p><p>失败 ${text(counts.failed ?? 0)} · 结果未知 ${text(counts.unknown_outcome ?? 0)} · 过期 ${text(counts.expired ?? 0)} · 模型资料不足 ${text(counts.verdicts?.insufficient ?? 0)} · 模型暂不符合 ${text(counts.verdicts?.not_fit ?? 0)}</p><p>本批各阶段：${Object.entries(run.activeCounts || {}).map(([k, v]) => `${esc(stages[k] || k)} ${text(v)}`).join(' / ') || '暂无'}</p><details><summary>模型与用量记录</summary><p>请求配置模型：${text(run.settings?.model_name)} · ${run.mode === 'demo' ? '合成脚本调用（不是付费模型用量）' : '模型调用'} ${text(usage.model_events)} · 已知用量事件 ${text(usage.known_model_events)} · 未知用量事件 ${text(usage.unknown_model_events)} · 未返回调用 ${text(usage.unreturned_calls)} · 输入 tokens ${text(usage.prompt_tokens)} · 输出 tokens ${text(usage.completion_tokens)} · 总 tokens ${text(usage.total_tokens)} · ${usage.complete ? '记录完整' : '用量未知或不完整'}</p><p>本批已预留调用 ${text(run.batch_calls)} / 242 · 任务已预留 ${text(run.reserved_calls)} · 每频道最多 12 次 · 策划最多 2 次（含在批次上限内）。上限不是预计消耗。</p>${eventRows((run.events || []).filter(e => e.kind === 'model'))}</details>${(run.input_errors || []).map(e => `<p>第 ${text(e.row)} 行：${esc(e.message || e.error)}</p>`).join('')}${(run.candidates || []).map(c => `<article class="screening-candidate"><h3>${esc(c.body?.channel?.title || c.input_key || c.id)}</h3><p>处理阶段：${esc(stages[c.stage] || c.stage)} · 模型判断：${esc(verdicts[c.body?.assessment?.verdict] || '尚无判断')}</p><p>返工 ${text(c.rework ?? 0)} / 2 · 本频道预留调用 ${text(c.model_calls ?? 0)} / 12</p><p>${esc(c.body?.assessment?.reason || '尚未形成匹配建议，待处理后查看。')}</p><p>${esc(screeningErrorMessage(c.body?.errorCode,c.body?.error || c.body?.stopReason || ''))}</p>${c.body?.humanDecision ? `<p>人工决定：${esc({
    hold: '暂缓',
    reject: '不采纳',
    attach: '已关联'
  }[c.body.humanDecision.action] || c.body.humanDecision.action)} · ${esc(c.body.humanDecision.note)}</p>` : ''}${button('查看资料与步骤', 'evidence', c.id)}<div data-screening-detail="${esc(c.id)}"></div></article>`).join('')}</section>`;
}
export function createScreeningUI({
  getProject,
  getRole,
  api,
  refreshCRM,
  toast
}) {
  let projectId = '',
    run = null,
    items = [],
    connection = null,
    error = '',
    validation = '',
    draft = null,
    criteria = null,
    busy = false,
    auto = false,
    timer = null,
    generation = 0,
    runGeneration = 0,
    detailGeneration = 0,
    advancePromise = null,
    idKey = '',
    requestId = '',
    detail = null;
  const notes = new Map(),
    checks = new Map(),
    selections = new Map();
  const writable = () => {
    const me = getRole(),
      p = getProject(projectId);
    return !!p && me?.role !== 'viewer' && (me?.role === 'admin' || p.owner_id === me?.id) && (!run || me?.role === 'admin' || run.owner_id === me?.id);
  };
  // Project and run generations own every asynchronous repaint and follow-up.
  const current = (g, r) => g === generation && !!projectId && (r === undefined || r === runGeneration);
  const stop = () => {
    auto = false;
    clearTimeout(timer);
    timer = null;
  };
  const retireCreateRequest = () => {
    idKey = '';
    requestId = '';
  };
  const fail = (e, g, r) => {
    if (!current(g, r)) return;
    error = e.code === 'IDENTITY_CONFLICT' ? '频道身份不一致，请人工核对和修正已有达人档案后重试。' : e.message || '操作未完成，请重试。';
    paint();
  };
  const root = () => document.querySelector('#screening-root');
  function paint() {
    const el = root();
    if (el && projectId) {
      const active = document.activeElement;
      const editing = detail && active?.dataset?.screeningNote === detail.id && el.contains?.(active) ? {
        id: detail.id, value: active.value,
        start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection
      } : null;
      if (editing) notes.set(editing.id, editing.value);
      el.innerHTML = content();
      afterRender();
      if (editing && detail?.id === editing.id) {
        const restored = el.querySelector(`[data-screening-note="${editing.id}"]`);
        if (typeof restored?.focus === 'function') restored.focus({preventScroll: true});
        if (typeof restored?.setSelectionRange === 'function' && Number.isInteger(editing.start) && Number.isInteger(editing.end)) {
          restored.setSelectionRange(editing.start, editing.end, editing.direction);
        }
      }
    }
  }
  const readField = (form, name) => form.elements?.[name]?.value ?? '';
  function rubricForm() {
    const value = criteria || run.rubric || {};
    return `<form class="screening-form" data-screening-form="rubric"><h3>${run.rubric ? '核对本次筛选标准' : '手动填写筛选标准'}</h3>${Object.entries(rubricLabels).map(([k, label]) => `<label>${label}${listKeys.includes(k) ? '（每行一项）' : ''}<textarea name="${k}" ${['product', 'content_goal'].includes(k) ? 'required' : ''} maxlength="${listKeys.includes(k) ? 6500 : 1000}" rows="2">${esc(Array.isArray(value[k]) ? value[k].join('\n') : value[k])}</textarea></label>`).join('')}<button type="submit" class="primary" ${busy ? 'disabled' : ''}>确认标准并开始本批</button></form>`;
  }
  function content() {
    const p = getProject(projectId);
    if (!p) return '<p class="notice">项目不存在。</p>';
    const write = writable();
    return `<div class="screening-page"><div class="heading"><div><h1>YouTube 初筛</h1><p class="sub">${esc(p.name)} · 从公开资料形成待人工复核的建议</p></div><a href="#project/${encodeURIComponent(p.id)}">返回本项目</a></div>${!write ? '<p class="notice">仅查看：可浏览已有任务，项目负责人或管理员可操作。</p>' : ''}${error ? `<p class="notice" role="alert">${esc(error)}</p>` : ''}<section class="panel"><h2>服务与范围</h2><p role="status">${connection ? connection.youtubeConfigured && connection.modelConfigured ? 'YouTube 与模型服务已配置' : '真实筛选暂不能开始：YouTube 或模型服务尚未配置。' : '正在检查连接配置'}</p><p>当前配置模型：${text(connection?.modelName)} · 每批最多 ${text(connection?.batchSize ?? 20)} 个频道。先整理标准并人工确认；初始最近 10 条，可补查至 20 条公开元数据。每频道最多 12 次模型调用，每批最多 242 次（含最多 2 次策划）。</p><p>关闭页面或离开后停止发起新步骤；重开后点击继续处理。不会自动开放下一批。</p>${write ? button('查看合成流程样例', 'demo', '', busy) : ''}</section><section class="panel"><h2>已有任务</h2><div class="screening-actions">${items.map(i => button(`${i.mode === 'demo' ? '合成样例 / ' : ''}${statuses[i.status] || i.status} · ${i.created_at || i.id}`, 'select', i.id, busy)).join('') || '<p>暂无任务</p>'}${button('刷新任务列表', 'list', '', busy)}</div></section>${write && !run ? `<section class="panel"><h2>新建初筛</h2>${screeningForm({
      brief: draft?.brief_override ?? p.brief
    })}<div role="status">${validation}</div></section>` : ''}${!run ? agentCollaboration(null) : ''}${run ? `${screeningResults(run)}<div class="screening-actions">${run.offset ? button('上一页', 'previous', '', busy) : ''}${run.nextOffset != null ? button('下一页', 'next', '', busy) : ''}</div><section class="panel screening-controls"><div class="screening-actions">${button('返回新建任务', 'new', '', busy)}${button('刷新当前任务', 'reload', '', busy)}${write ? run.status === 'running' ? button(auto ? '本页正在处理' : '继续处理', 'continue', '', busy || auto) + button('暂停', 'pause') : run.status === 'paused' ? button('继续处理', 'resume', '', busy) : '' : ''}${write && run.status === 'batch_complete' && run.active_until < (run.total ?? run.input_count) ? button('确认开放下一批（最多20个）', 'next_batch', '', busy) : ''}</div>${write && !run.settings?.rubric_confirmed ? `${run.settings?.plan_error ? `<p class="notice">标准整理未完成：${esc(screeningErrorMessage(run.settings.plan_error))}。可手动填写标准。</p>` : ''}${run.settings?.plan_error === 'MODEL_OUTCOME_UNKNOWN' ? `<label><input type="checkbox" data-screening-check="planner" ${checks.get('planner') ? 'checked' : ''}>我确认上次请求可能已计费，允许恢复后重新整理标准</label>` : ''}${button('整理 / 重试标准（会调用模型）', 'plan', '', busy || (run.planner_calls ?? 0) >= 2)}${rubricForm()}` : run.rubric ? `<h3>本次已确认标准（版本 ${text(run.rubric_version)}）</h3>${Object.entries(rubricLabels).map(([k, l]) => `<p>${l}：${esc(Array.isArray(run.rubric[k]) ? run.rubric[k].join('；') : run.rubric[k]) || '未指定'}</p>`).join('')}` : ''}</section>` : ''}</div>`;
  }
  function render() {
    return `<div id="screening-root" class="screening-root">${content()}</div>`;
  }
  async function open(id) {
    leave();
    projectId = id;
    draft = null;
    connection = null;
    items = [];
    run = null;
    checks.clear();
    notes.clear();
    selections.clear();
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
    stop();
    generation++;
    runGeneration++;
    detailGeneration++;
    projectId = '';
    criteria = null;
    retireCreateRequest();
    run = null;
    busy = false;
    detail = null;
  }
  async function select(id) {
    stop();
    const g = generation,
      r = ++runGeneration;
    detail = null;
    criteria = null;
    retireCreateRequest();
    checks.clear();
    notes.clear();
    selections.clear();
    error = '';
    busy = true;
    paint();
    try {
      const value = await api('screening.get', {
        run_id: id
      });
      if (!current(g, r)) return;
      run = value;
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
    if (!id) return;
    const value = await api('screening.get', {
      run_id: id,
      offset: run.offset || 0
    });
    if (current(g, r) && run?.id === id) {
      run = value;
      paint();
    }
    return value;
  }
  // A response releases the single request slot before another step is scheduled.
  function schedule() {
    clearTimeout(timer);
    if (!auto || !writable() || run?.status !== 'running' || advancePromise || busy) return;
    const g = generation,
      r = runGeneration;
    timer = setTimeout(() => {
      if (current(g, r) && auto) advance(g, r);
    }, 150);
  }
  async function advance(g, r) {
    if (!current(g, r) || !auto || advancePromise || busy || run?.status !== 'running' || !writable()) return;
    const id = run.id;
    advancePromise = api('screening.advance', {
      run_id: id,
      version: run.version,
      offset: run.offset || 0
    });
    const pending = advancePromise;
    try {
      const value = await pending;
      if (!current(g, r) || run?.id !== id) return;
      if (detail) {
        const retained = value.candidates?.find(c => c.id === detail.id);
        const expiresAt = retained?.body?.expiresAt;
        if (!retained || retained.stage === 'expired' || retained.body?.expired || expiresAt && Date.parse(expiresAt) <= Date.now()) {
          detail = null;
          detailGeneration++;
        } else {
          // Keep older candidate history even when it has fallen outside the run's latest events.
          const events = new Map(detail.events.map(event => [event.id, event]));
          for (const event of value.events || []) {
            if (event.candidate_id === detail.id) events.set(event.id, event);
          }
          detail = {...detail, events: [...events.values()]};
        }
      }
      run = value;
      paint();
    } catch (e) {
      if (current(g, r)) {
        stop();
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
        offset: run.offset || 0,
        ...extra
      });
      if (!current(g, r)) return;
      run = value;
      detail = null;
      if (enable) auto = true;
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
          version: run.version
        });
        if (current(g, r)) run = value;
      } catch (e) {
        if (e.code !== 'CONFLICT') throw e;
        await reload(g, r);
        if (!current(g, r)) return;
        const value = await api('screening.pause', {
          run_id: run.id,
          version: run.version
        });
        if (current(g, r)) run = value;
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
    const g = generation,
      r = ++runGeneration;
    stop();
    criteria = null;
    checks.clear();
    notes.clear();
    selections.clear();
    error = '';
    validation = '';
    draft = values || draft;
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
      try {
        const parsed = parseYouTubeList(values.input_text);
        validation = `<p>有效 ${parsed.items.length} 个 · 重复 ${parsed.duplicates} 行</p>${parsed.errors.map(e => `<p>第 ${e.row} 行：${esc(e.message)}</p>`).join('')}`;
        if (!parsed.items.length) throw Error('没有有效的 YouTube 链接或 @handle。');
      } catch (e) {
        error = e.message;
        paint();
        return;
      }
      payload = {
        project_id: projectId,
        mode: 'live',
        ...values
      };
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
    return run?.candidates?.find(c => c.id === id);
  }
  function humanControls(c) {
    const b = c.body || {},
      write = writable(),
      expiry = c.stage === 'expired' || b.expiresAt && Date.parse(b.expiresAt) <= Date.now(),
      ack = ['insufficient', 'not_fit'].includes(b.assessment?.verdict) || !!b.stopReason || b.review?.action !== 'ready_for_human';
    return `<div class="screening-human">${!write ? '<p>仅查看</p>' : `<label>人工说明（必填，最多 2,000 字）<textarea data-screening-note="${esc(c.id)}" maxlength="2000">${esc(notes.get(c.id) || '')}</textarea></label>${ack ? `<label><input type="checkbox" data-screening-check="ack-${esc(c.id)}" ${checks.get('ack-' + c.id) ? 'checked' : ''}>我已核实资料缺口、模型不匹配建议或未完成的审查，仍确认关联</label>` : ''}${c.stage === 'unknown_outcome' ? `<label><input type="checkbox" data-screening-check="retry-${esc(c.id)}" ${checks.get('retry-' + c.id) ? 'checked' : ''}>上次请求可能已计费，我确认重新调用</label>` : ''}<div class="screening-actions">${['human', 'unknown_outcome'].includes(c.stage) ? button('暂缓', 'hold', c.id, busy) + button('不采纳', 'reject', c.id, busy) : ''}${button(run.mode === 'demo' ? '样例不能入库' : '人工确认并关联项目', 'attach', c.id, busy || run.mode !== 'live' || expiry || c.stage !== 'human' || !b.assessment)}${['failed', 'unknown_outcome'].includes(c.stage) && b.retryable !== false ? button('重试当前步骤', 'retry', c.id, busy) : ''}${expiry ? button('用原标识新建筛选', 'from_aliases', c.id, busy) : ''}</div>${selections.has(c.id) ? `<label>匹配到多个已有档案，请选择<select data-screening-selection="${esc(c.id)}"><option value="">请选择</option>${selections.get(c.id).map(m => `<option value="${esc(m.id)}">${esc(m.name)} / ${esc(m.handle || '未填写账号')} / ${esc(m.profile_url || '未填写主页')}</option>`).join('')}</select></label>` : ''}`}</div>`;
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
        candidate_id: id,
        offset: run.offset || 0
      });
      if (!current(g, r) || d !== detailGeneration || run?.version !== version) return;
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
    if (!note) {
      error = '请填写人工说明。';
      paint();
      return;
    }
    if (action !== 'attach') return mutate('decide', {
      ...extra,
      decision: action,
      note
    });
    if (run.mode !== 'live' || c.stage !== 'human' || !b.assessment || c.stage === 'expired' || !b.expiresAt || Date.parse(b.expiresAt) <= Date.now()) return;
    if ((['insufficient', 'not_fit'].includes(b.assessment.verdict) || b.stopReason || b.review?.action !== 'ready_for_human') && !ack) {
      error = '请确认资料缺口或未完成的审查。';
      paint();
      return;
    }
    const selected = root()?.querySelector(`[data-screening-selection="${id}"]`)?.value;
    if (selections.has(id) && !selected) {
      error = '请选择一个已有档案。';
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
        return;
      }
      await reload(g, r);
      if (!current(g, r)) return;
      await refreshCRM();
      if (current(g, r)) toast('已关联到项目');
    } catch (e) {
      fail(e, g, r);
    } finally {
      if (current(g, r)) {
        busy = false;
        paint();
      }
    }
  }
  function afterRender() {
    const el = root();
    if (!el || !projectId) return;
    const form = el.querySelector('[data-screening-form="create"]');
    if (form && draft && form.elements?.input_text) form.elements.input_text.value = draft.input_text || '';
    if (form) {
      const submit = form.querySelector?.('[type="submit"]');
      if (submit) submit.disabled = busy || !connection?.youtubeConfigured || !connection?.modelConfigured;
    }
    if (detail) {
      const c = candidate(detail.id),
        node = el.querySelector(`[data-screening-detail="${detail.id}"]`);
      if (c && node) node.innerHTML = evidence(c, run, detail.events) + humanControls(c);
    }
    el.oninput = e => {
      const t = e.target;
      if (t.dataset.screeningNote) notes.set(t.dataset.screeningNote, t.value);
      const f = t.closest?.('form');
      if (f?.dataset.screeningForm === 'create') draft = {
        brief_override: readField(f, 'brief_override'),
        input_text: readField(f, 'input_text')
      };
      if (f?.dataset.screeningForm === 'rubric') criteria = Object.fromEntries(Object.keys(rubricLabels).map(k => [k, listKeys.includes(k) ? readField(f, k).split('\n').map(v => v.trim()).filter(Boolean) : readField(f, k)]));
    };
    el.onchange = e => {
      if (e.target.dataset.screeningCheck) checks.set(e.target.dataset.screeningCheck, e.target.checked);
    };
    el.onsubmit = async e => {
      const f = e.target;
      if (!f.dataset.screeningForm) return;
      e.preventDefault();
      if (f.dataset.screeningForm === 'create') await create('live', {
        brief_override: readField(f, 'brief_override'),
        input_text: readField(f, 'input_text')
      });else {
        const rubric = Object.fromEntries(Object.keys(rubricLabels).map(k => [k, listKeys.includes(k) ? readField(f, k).split('\n').map(v => v.trim()).filter(Boolean) : readField(f, k).trim()]));
        await mutate('confirm_brief', {
          rubric
        }, true);
      }
    };
    el.onclick = async e => {
      const target = e.target.closest?.('[data-screening-action]');
      if (!target) return;
      const a = target.dataset.screeningAction,
        id = target.dataset.candidate;
      if (!a) return;
      e.preventDefault();
      if (a === 'pause') return pause();
      if (a === 'continue') {
        if (writable() && !busy) {
          auto = true;
          schedule();
          paint();
        }
        return;
      }
      if (busy) return;
      if (a === 'select') return select(id);
      if (a === 'evidence') return showEvidence(id);
      if (a === 'demo') return create('demo');
      if (a === 'plan') return plan(checks.get('planner') === true);
      if (a === 'resume') return mutate('resume', {}, true);
      if (a === 'next_batch') return mutate('next_batch', {}, true);
      if (['reload', 'previous', 'next'].includes(a)) {
        stop();
        const g = generation,
          r = runGeneration;
        busy = true;
        try {
          if (advancePromise) await advancePromise.catch(() => {});
          if (!current(g, r)) return;
          const offset = a === 'previous' ? Math.max(0, (run.offset || 0) - 50) : a === 'next' ? run.nextOffset : run.offset || 0;
          const v = await api('screening.get', {
            run_id: run.id,
            offset
          });
          if (current(g, r)) {
            run = v;
            detail = null;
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
        const c = candidate(id);
        stop();
        runGeneration++;
        if (c) draft = {
          brief_override: run.brief,
          input_text: (c.body?.inputAliases || [c.input_key]).join('\n')
        };
        run = null;
        detail = null;
        criteria = null;
        retireCreateRequest();
        checks.clear();
        notes.clear();
        selections.clear();
        error = '';
        paint();
        return;
      }
      if (['attach', 'hold', 'reject', 'retry'].includes(a)) return human(a, id);
    };
  }
  return {
    open,
    render,
    afterRender,
    leave
  };
}
