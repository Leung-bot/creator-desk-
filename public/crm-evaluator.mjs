import { esc } from './shared/html.mjs';
import { evaluate, QUOTE_CURRENCIES } from './shared/evaluator-math.mjs';

const demoInput = '@creatordesk-demo';
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium' });
const dateTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });
const finite = value => typeof value === 'number' && Number.isFinite(value);
const count = value => finite(value) ? number.format(value) : '—';
const formattedDate = (value, formatter) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? formatter.format(new Date(value)) : '—';
const duration = seconds => finite(seconds) ? Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0') : '—';
const disabled = value => value ? 'disabled' : '';
const readAmount = field => field.value && field.validity.valid && finite(field.valueAsNumber) ? field.valueAsNumber : null;

async function requestSample(input) {
  const response = await fetch('/api/evaluator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.message || '暂时无法读取样本，请稍后重试。'), { code: result.code, requiredProviders: result.requiredProviders });
  return result;
}

function metric(label, value, detail, id) {
  return `<div class="evaluator-metric"><dt>${label}</dt><dd data-evaluator-metric="${id}">${value}</dd><small>${detail}</small></div>`;
}

function videoLink(video, source) {
  const title = esc(video.title || video.id);
  if (source !== 'youtube' || video.available === false) return title;
  return `<a class="record-link" href="https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}" target="_blank" rel="noopener noreferrer">${title}</a>`;
}

export function createEvaluatorUI({ getRoot, getProjects, canWrite, saveResult, refreshCRM, fetchSample = requestSample }) {
  let input = '';
  let mode = 'long';
  let currency = 'USD';
  let quoteAmount = null;
  let targetCpm = null;
  let projectId = '';
  let loaded = null;
  let loading = false;
  let saving = false;
  let error = '';
  let requiredProviders = [];
  let saved = '';
  let lastBoundRoot = null;
  const excluded = new Set();

  function money(amount) {
    if (!finite(amount)) return '—';
    return new Intl.NumberFormat('zh-CN', {
      style: 'currency', currency, currencyDisplay: 'code', minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(amount);
  }

  function measure() {
    return evaluate(loaded.snapshot, { mode, quoteAmount, targetCpm, excludedVideoIds: [...excluded] });
  }

  function metrics(report) {
    const medianRatio = report.medianViews > 0 ? '均值 ÷ 中位 ' + (report.meanViews / report.medianViews).toFixed(2) + '×' : '已纳入视频的算术平均';
    const ceilingDetail = report.quotePremium === null ? '按目标 CPM 与中位播放计算'
      : report.quotePremium === 0 ? '报价等于上限'
        : (report.quotePremium > 0 ? '高于上限 ' : '低于上限 ') + Math.abs(report.quotePremium * 100).toFixed(1) + '%';
    return [
      metric('中位播放', count(report.medianViews), 'P25 保守参考 ' + count(report.p25Views), 'median'),
      metric('平均播放', count(report.meanViews), medianRatio, 'mean'),
      metric('预估 CPM', money(report.estimatedCpm), '按中位播放估算', 'cpm'),
      metric('报价上限', money(report.maxQuote), ceilingDetail, 'max-quote'),
    ].join('');
  }

  function review(report) {
    if (!report.reviewReasons.length) return '';
    return `<div class="notice evaluator-review" role="status"><strong>待复核</strong><ul>${report.reviewReasons.map(reason => `<li>${esc(reason.message)}</li>`).join('')}</ul></div>`;
  }

  function notice() {
    if (error) return `<div class="notice error" role="alert">${esc(error)}${requiredProviders.includes('youtube') ? '<p><button type="button" data-integration-open="youtube">连接我的 YouTube</button></p>' : ''}</div>`;
    if (saved) return `<div class="notice" role="status">${esc(saved)}</div>`;
    return '';
  }

  function sampleTable(report, source) {
    if (!report.samples.length) return '<p class="evaluator-text">当前口径下没有可计算的视频。</p>';
    return `<div class="tablewrap"><table class="evaluator-table">
      <thead><tr><th scope="col">纳入</th><th scope="col">视频</th><th scope="col">发布日期</th><th scope="col">时长</th><th scope="col">播放量</th><th scope="col">标签</th></tr></thead>
      <tbody>${report.samples.map(video => `<tr>
        <td><input type="checkbox" data-evaluator-video="${esc(video.id)}" aria-label="纳入 ${esc(video.title || video.id)}" ${video.included ? 'checked' : ''}></td>
        <td>${videoLink(video, source)}</td>
        <td>${formattedDate(video.publishedAt, date)}</td>
        <td>${duration(video.durationSeconds)}</td>
        <td class="evaluator-num">${count(video.views)}</td>
        <td><span class="badge warn" data-evaluator-outlier="${esc(video.id)}" ${video.outlier ? '' : 'hidden'}>爆款</span> ${video.trailer ? '<span class="badge neutral">频道预告片</span>' : ''}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  }

  function filteredTable(report, source, open) {
    if (!report.filtered.length) return '';
    return `<details class="evaluator-filtered" data-evaluator-filtered ${open ? 'open' : ''}>
      <summary>查看已过滤的上传（${report.filtered.length} 条）</summary>
      <ul>${report.filtered.map(({ video, label }) => `<li>${videoLink(video, source)}<span>${esc(label)}</span></li>`).join('')}</ul>
    </details>`;
  }

  function crmActions() {
    const { crm, snapshot, cache } = loaded;
    const link = crm.creatorId ? `<a class="textbtn" href="#creator/${encodeURIComponent(crm.creatorId)}">查看达人档案</a>` : '';
    if (snapshot.source === 'mock' || cache === 'stale' || !canWrite() || !['new', 'matched'].includes(crm.status)) return link;
    const projects = getProjects();
    const choices = projects.map(project => `<option value="${esc(project.id)}" ${projectId === project.id ? 'selected' : ''}>${esc(project.name)}</option>`).join('');
    return `<form class="evaluator-save" data-evaluator-save>
      ${link}
      ${projects.length ? `<label>关联项目<select name="projectId" data-evaluator-field="projectId"><option value="">选择项目（可选）</option>${choices}</select></label>` : ''}
      <button type="submit" class="primary" data-evaluator-save-button ${disabled(loading || saving || (crm.status === 'matched' && !projectId))}>${saving ? '正在保存…' : projectId ? '关联项目' : '加入达人库'}</button>
    </form>`;
  }

  function result(open = false) {
    if (!loaded) return '<section class="panel evaluator-empty"><h2>暂无视频样本</h2><p class="evaluator-text">输入 YouTube 账号链接，或加载模拟样本查看测算过程。</p></section>';
    const { snapshot, crm, cache, refreshError } = loaded;
    const report = measure();
    const { channel, source, fetchedAt } = snapshot;
    const labels = { new: '达人库未匹配', matched: '已有共享档案', do_not_contact: '不再联系', conflict: '档案待核对', demo: '模拟样本' };
    const snapshotLabel = { fresh: '取样于', cached: '缓存于', stale: '上次取样于' }[cache];
    const channelLabel = channel.handle ? ' · ' + esc(channel.handle) : '';
    return `<section class="panel evaluator-report">
      <div class="evaluator-report-head">
        <div><div class="evaluator-channel"><h2>${esc(channel.title)}</h2><span class="badge ${crm.status === 'do_not_contact' ? 'danger' : 'neutral'}">${esc(labels[crm.status])}</span></div>
        <p class="evaluator-text">YouTube${channelLabel} · ${count(channel.subscribers)} 位订阅者 · ${snapshotLabel} ${formattedDate(fetchedAt, dateTime)}</p></div>
        <button type="button" data-evaluator-action="refresh" ${disabled(loading || saving || !canWrite())}>刷新样本</button>
      </div>
      ${refreshError ? `<div class="notice evaluator-review" role="status">${esc(refreshError)} 当前显示上一次样本。</div>` : ''}
      <dl class="evaluator-metrics" data-evaluator-metrics>${metrics(report)}</dl>
      <p class="evaluator-text evaluator-notes">预估 CPM 与报价上限为基于公开播放量的第三方独立计算，非 YouTube / Google 官方指标；使用真实取数请遵守所属 YouTube API 项目的服务条款。</p>
      <div data-evaluator-review>${review(report)}</div>
    </section>
    <section class="panel evaluator-details">
      <h2>视频样本明细</h2>
      <p class="evaluator-text" data-evaluator-count>${sampleText(report)}</p>
      ${sampleTable(report, source)}
      <p class="evaluator-text evaluator-notes">已确认的直播与回放已过滤。主页置顶和首映可查看原视频后手动取消勾选。</p>
      ${filteredTable(report, source, open)}
      <div class="evaluator-crm">${crmActions()}</div>
    </section>`;
  }

  function sampleText(report) {
    return '已扫描 ' + report.scannedCount + ' 条公开上传 · 当前 ' + report.sampleCount + ' 条纳入计算';
  }

  function render() {
    const locked = loading || saving || !canWrite();
    const options = QUOTE_CURRENCIES.map(value => `<option value="${value}" ${currency === value ? 'selected' : ''}>${value}</option>`).join('');
    return `<div class="evaluator-page" id="evaluator-root">
      <div class="heading"><div><h1>合作测算</h1><p class="sub">用近期 YouTube 视频估算单条合作的播放成本。</p></div></div>
      <section class="panel evaluator-controls">
        <form class="evaluator-load" data-evaluator-load>
          <label for="evaluator-input">YouTube 账号或视频
            <input id="evaluator-input" name="input" type="text" maxlength="500" required placeholder="主页链接、@账号、频道 ID 或视频链接" value="${esc(input)}" ${disabled(locked)}>
          </label>
          <div class="evaluator-buttons">
            <button type="submit" class="primary" data-evaluator-load-button ${disabled(locked)}>${loading ? '正在拉取…' : '拉取样本'}</button>
            <button type="button" data-evaluator-action="demo" ${disabled(locked)}>加载模拟样本</button>
          </div>
        </form>
        <div class="evaluator-options">
          <label>统计口径<select data-evaluator-field="mode"><option value="long" ${mode === 'long' ? 'selected' : ''}>超过 3 分钟的普通视频</option><option value="all" ${mode === 'all' ? 'selected' : ''}>各时长普通视频</option></select></label>
          <label>单条合作报价<input type="number" min="0" max="10000000000" step="0.01" inputmode="decimal" placeholder="可留空" data-evaluator-field="quoteAmount" value="${quoteAmount ?? ''}"></label>
          <label>币种<select data-evaluator-field="currency">${options}</select></label>
          <label>目标 CPM<input type="number" min="0" max="10000000000" step="0.01" inputmode="decimal" placeholder="可留空" data-evaluator-field="targetCpm" value="${targetCpm ?? ''}"></label>
        </div>
        ${canWrite() ? '' : '<p class="evaluator-text">仅查看角色可以浏览此页，取样需由团队成员操作。</p>'}
      </section>
      <div data-evaluator-notice>${notice()}</div>
      <div data-evaluator-result>${result()}</div>
    </div>`;
  }

  function updateResult() {
    const node = getRoot()?.querySelector('[data-evaluator-result]');
    if (!node) return;
    node.innerHTML = result(node.querySelector('[data-evaluator-filtered]')?.open);
  }

  function updateControls() {
    const root = getRoot();
    if (!root) return;
    const locked = loading || saving || !canWrite();
    root.querySelector('[data-evaluator-notice]').innerHTML = notice();
    root.querySelector('#evaluator-input').disabled = locked;
    root.querySelector('[data-evaluator-action="demo"]').disabled = locked;
    const load = root.querySelector('[data-evaluator-load-button]');
    load.disabled = locked;
    load.textContent = loading ? '正在拉取…' : '拉取样本';
  }

  function updateMetrics() {
    if (!loaded) return;
    const root = getRoot();
    if (!root) return;
    const report = measure();
    root.querySelector('[data-evaluator-metrics]').innerHTML = metrics(report);
    root.querySelector('[data-evaluator-review]').innerHTML = review(report);
    root.querySelector('[data-evaluator-count]').textContent = sampleText(report);
    const outliers = new Set(report.samples.filter(video => video.outlier).map(video => video.id));
    for (const tag of root.querySelectorAll('[data-evaluator-outlier]')) tag.hidden = !outliers.has(tag.dataset.evaluatorOutlier);
  }

  async function load(query, source, refresh = false) {
    if (loading || saving || !canWrite()) return;
    loading = true;
    error = '';
    requiredProviders = [];
    saved = '';
    updateControls();
    updateResult();
    try {
      const next = await fetchSample({ input: query, source, refresh });
      if (loaded && (loaded.snapshot.channel.id !== next.snapshot.channel.id || loaded.snapshot.source !== next.snapshot.source)) {
        excluded.clear();
        quoteAmount = null;
        projectId = '';
        const field = getRoot()?.querySelector('[data-evaluator-field="quoteAmount"]');
        if (field) field.value = '';
      }
      loaded = { ...next, query };
    } catch (failure) {
      error = failure.message;
      requiredProviders = failure.requiredProviders || [];
    } finally {
      loading = false;
      updateControls();
      updateResult();
    }
  }

  async function save() {
    if (!loaded || loading || saving || !canWrite() || loaded.snapshot.source !== 'youtube'
        || loaded.cache === 'stale' || !['new', 'matched'].includes(loaded.crm.status)
        || (loaded.crm.status === 'matched' && !projectId)) return;
    const report = measure();
    saving = true;
    saved = '';
    error = '';
    updateControls();
    updateResult();
    try {
      const value = await saveResult({
        channelId: loaded.snapshot.channel.id, fetchedAt: loaded.snapshot.fetchedAt, mode, currency, quoteAmount, targetCpm,
        excludedVideoIds: report.samples.filter(video => !video.included).map(video => video.id),
        ...(projectId ? { projectId } : {}),
      });
      loaded.crm = { status: 'matched', creatorId: value.creatorId };
      saved = value.alreadyLinked ? '该达人已关联此项目，可到项目中查看报价。' : value.linkId ? '已关联项目。' : '已加入达人库。';
      try { await refreshCRM(); } catch { saved += ' 团队列表暂未更新，请稍后刷新。'; }
    } catch (failure) {
      if (failure.code === 'DO_NOT_CONTACT') loaded.crm = { ...loaded.crm, status: 'do_not_contact' };
      if (failure.code === 'SAMPLE_CHANGED') loaded.cache = 'stale';
      error = failure.message;
      requiredProviders = failure.requiredProviders || [];
    } finally {
      saving = false;
      updateControls();
      updateResult();
    }
  }

  function afterRender() {
    const root = getRoot();
    if (!root || root === lastBoundRoot) return;
    lastBoundRoot = root;
    root.addEventListener('submit', event => {
      if (event.target.matches('[data-evaluator-load]')) {
        event.preventDefault();
        input = root.querySelector('#evaluator-input').value;
        void load(input.trim(), 'youtube');
      }
      if (event.target.matches('[data-evaluator-save]')) {
        event.preventDefault();
        void save();
      }
    });
    root.addEventListener('click', event => {
      const action = event.target.closest('[data-evaluator-action]')?.dataset.evaluatorAction;
      if (action === 'demo') void load(demoInput, 'mock');
      if (action === 'refresh' && loaded) void load(loaded.query, loaded.snapshot.source, true);
    });
    root.addEventListener('input', event => {
      const field = event.target;
      if (field.id === 'evaluator-input') input = field.value;
      if (field.dataset.evaluatorField === 'quoteAmount') quoteAmount = readAmount(field);
      else if (field.dataset.evaluatorField === 'targetCpm') targetCpm = readAmount(field);
      else return;
      updateMetrics();
    });
    root.addEventListener('change', event => {
      const field = event.target;
      if (field.dataset.evaluatorVideo) {
        if (field.checked) excluded.delete(field.dataset.evaluatorVideo);
        else excluded.add(field.dataset.evaluatorVideo);
        updateMetrics();
      }
      if (field.dataset.evaluatorField === 'mode') {
        mode = field.value;
        updateResult();
      }
      if (field.dataset.evaluatorField === 'currency') {
        currency = field.value;
        updateMetrics();
      }
      if (field.dataset.evaluatorField === 'projectId') {
        projectId = field.value;
        const button = root.querySelector('[data-evaluator-save-button]');
        button.disabled = loading || saving || (loaded.crm.status === 'matched' && !projectId);
        button.textContent = saving ? '正在保存…' : projectId ? '关联项目' : '加入达人库';
      }
    });
  }

  return { render, afterRender };
}
