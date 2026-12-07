import { esc } from './shared/html.mjs';
import {
  DEFAULT_PROBE_BUDGET,
  applyFallbackPatch,
  buildFallbackSteps,
  diagnosePoolHealth,
  estimateActionCredits,
  evaluateCreatorTier,
  sortTieredItems,
} from './shared/nox-tiering.mjs?v=fixes2-5-20261126';

const PLATFORMS = ['YouTube', 'Instagram', 'TikTok'];
const COUNTRIES = [
  '不限', '美国', '英国', '加拿大', '澳大利亚', '德国', '法国', '日本',
  '韩国', '新加坡', '马来西亚', '泰国', '印尼', '菲律宾', '巴西', '墨西哥',
  '西班牙', '意大利', '荷兰', '波兰', '比利时', '奥地利', '瑞典', '丹麦',
];
const LANGUAGES = [
  '不限', '英语', '德语', '西班牙语', '法语', '日语', '韩语', '中文', '葡萄牙语', '意大利语', '荷兰语', '泰语', '印尼语', '越南语',
];
const SORT_LABELS = [
  ['related', '最相似（默认）'],
  ['last10VideoAvgViews', '近 10 条均播优先'],
  ['followers', '粉丝数优先'],
  ['lastActiveTime', '最近活跃优先'],
  ['estExposure', '预估曝光优先'],
];

const PLATFORM_META = {
  YouTube: {
    cls: 'is-yt',
    short: 'YT',
    icon: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1c.5-1.9.5-5.8.5-5.8s0-3.9-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z"/></svg>',
  },
  Instagram: {
    cls: 'is-ig',
    short: 'IG',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>',
  },
  TikTok: {
    cls: 'is-tt',
    short: 'TT',
    icon: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.6 6.7a4.8 4.8 0 0 1-3.8-4.7h-3.4v13.2a2.9 2.9 0 1 1-2-2.7V9a6.3 6.3 0 1 0 5.4 6.2V8.6a8.2 8.2 0 0 0 4.8 1.5V6.7h-1Z"/></svg>',
  },
};

const ICON_SEARCH = '<svg class="nox-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const ICON_SPARK = '<svg class="nox-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z"/></svg>';
const ICON_SLIDERS = '<svg class="nox-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>';
const ICON_LINK = '<svg class="nox-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 4h6v6M10 14 20 4M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/></svg>';
const ICON_LOCK = '<svg class="nox-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="11" width="16" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const ICON_REFRESH = '<svg class="nox-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-2L20 8M4 16l2.3 3A7 7 0 0 0 18 17"/></svg>';
const ICON_SHIELD = '<svg class="nox-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>';

const formatNum = n => typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : '未知';
const formatCompact = n => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '未知';
  if (n >= 1000000) return `${(n / 1000000).toFixed(n >= 10000000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K`;
  return String(Math.round(n));
};
const formatRate = n => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '未知';
  const pct = n <= 1 ? n * 100 : n;
  return `${pct.toFixed(2)}%`;
};
const formatVf = (avgViews, followers) => {
  if (typeof avgViews !== 'number' || typeof followers !== 'number' || followers <= 0) return '';
  return `${(avgViews / followers).toFixed(2)}x`;
};
const optionList = (values, current) => values.map(v => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(v)}</option>`).join('');
const pairOptions = (pairs, current) => pairs.map(([v, label]) => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(label)}</option>`).join('');

function initialsFor(item) {
  if (!item?.profileUrl && !item?.handle && (!item?.name || item.name === '未公开名称')) return '?';
  const clean = String(item.name || item.handle || '').replace(/^@/, '').trim();
  return clean ? clean.slice(0, 2).toUpperCase() : '?';
}

function youtubeInputFor(item) {
  if (item?.platform !== 'YouTube') return '';
  if (item.profileUrl) return item.profileUrl;
  if (item.handle) return item.handle.startsWith('@') ? item.handle : '@' + item.handle;
  return '';
}

function defaultForm() {
  return {
    platform: 'YouTube',
    keywords: '',
    keywordMatch: 'any',
    excludeKeywords: '',
    accurate: '0.6',
    followerCountry: '不限',
    followerFemalePctMin: '',
    followerLanguage: '不限',
    country: '不限',
    gender: '不限',
    followerMin: '',
    followerMax: '',
    avgViewMin: '',
    viewPerFollowersMin: '',
    publishedWithinDays: '不限',
    youtubeLength: 'all',
    count: '10',
    hasEmail: false,
    excludeOfficial: true,
    excludeDisputed: true,
  };
}

function defaultLookalikeForm() {
  return {
    sourceUrl: '',
    sourceCreatorId: '',
    sourceLabel: '',
    targetPlatform: 'TikTok',
    count: '10',
    sortField: 'related',
    country: '不限',
    language: '不限',
    followerMin: '',
    followerMax: '',
    avgViewMin: '',
  };
}

export function createNoxSearchUI({ api, refreshCRM, toast, onSendToScreening, onRepaint, fetcher = (...args) => fetch(...args) }) {
  let status = null;
  let statusLoading = false;
  let statusError = '';
  let planning = false;
  let searching = false;
  let loadingMore = false;
  let unlockingId = '';
  let verifyingAudienceId = '';
  let bulkUnlocking = false;
  let joiningId = '';
  let searchError = '';
  let generation = 0;
  let statusGeneration = 0;
  let paidSequence = 0;
  let unlockOperation = null;
  let audienceOperation = null;
  let bulkOperation = null;

  const projectModes = new Map();
  const projectBriefs = new Map();
  const projectPlans = new Map();
  const projectPlannerOpen = new Map();
  const projectMoreOpen = new Map();
  const projectDrawerId = new Map();
  const projectForms = new Map();
  const projectLookalikeForms = new Map();
  const projectResults = new Map();
  const projectBudgets = new Map();
  const projectBaselines = new Map();
  const projectActiveFallbacks = new Map();
  const projectTierFilters = new Map();
  const selectedIds = new Map();
  const rejectedMaps = new Map();
  // Paid public details live only in this page session; CRM permissions are never cached here.
  const paidDetails = new Map();

  const getMode = projectId => projectModes.get(projectId) || 'search';
  const getBrief = project => {
    if (!projectBriefs.has(project.id)) projectBriefs.set(project.id, String(project.brief || project.description || '').trim());
    return projectBriefs.get(project.id);
  };
  const getForm = projectId => {
    if (!projectForms.has(projectId)) projectForms.set(projectId, defaultForm());
    return projectForms.get(projectId);
  };
  const getBaselineForm = projectId => projectBaselines.get(projectId) || getForm(projectId);
  const getBudget = projectId => {
    if (!projectBudgets.has(projectId)) {
      projectBudgets.set(projectId, { cap: DEFAULT_PROBE_BUDGET, spent: 0, customCap: false, blockedHint: null });
    }
    return projectBudgets.get(projectId);
  };
  const getTierFilter = projectId => projectTierFilters.get(projectId) || 'all';
  const getLookalikeForm = projectId => {
    if (!projectLookalikeForms.has(projectId)) projectLookalikeForms.set(projectId, defaultLookalikeForm());
    return projectLookalikeForms.get(projectId);
  };
  const getSelection = projectId => {
    if (!selectedIds.has(projectId)) selectedIds.set(projectId, new Set());
    return selectedIds.get(projectId);
  };
  const getRejected = projectId => {
    if (!rejectedMaps.has(projectId)) rejectedMaps.set(projectId, new Map());
    return rejectedMaps.get(projectId);
  };
  const isPlannerOpen = projectId => {
    if (projectPlannerOpen.has(projectId)) return projectPlannerOpen.get(projectId);
    return Boolean(projectPlans.get(projectId)) || !projectResults.has(projectId);
  };
  const needsProfileUnlock = item => !item.profileUrl && !item.handle && !item.profileLoaded;

  function checkBudget(projectId, estCost, actionLabel) {
    const b = getBudget(projectId);
    if (b.cap > 0 && b.spent + estCost > b.cap + 0.001) {
      b.blockedHint = {
        estCost: Math.round(estCost * 100) / 100,
        actionLabel,
        spent: Math.round(b.spent * 100) / 100,
        cap: b.cap,
      };
      onRepaint();
      return false;
    }
    b.blockedHint = null;
    return true;
  }

  function recordCredits(projectId, credits) {
    if (typeof credits?.used === 'number' && credits.used > 0) {
      const b = getBudget(projectId);
      b.spent = Math.round((b.spent + credits.used) * 100) / 100;
      b.blockedHint = null;
    }
    if (typeof credits?.remaining === 'number' && status) {
      status = { ...status, remaining: credits.remaining };
    }
  }

  function paidKey(projectId, item) {
    return JSON.stringify([projectId, item.platform, item.noxId]);
  }

  function mergePaidProfile(item, profile, preserveMetrics = false) {
    for (const field of ['name', 'handle', 'profileUrl', 'bio']) {
      if (typeof profile[field] === 'string' && profile[field].trim()) item[field] = profile[field];
    }
    for (const field of ['followers', 'avgViews', 'engagementRate']) {
      if (Number.isFinite(profile[field]) && (!preserveMetrics || !Number.isFinite(item[field]))) item[field] = profile[field];
    }
    for (const field of ['country', 'countryCode']) {
      if (profile[field] && (!preserveMetrics || !item[field] || ['未知地区', 'OTHERS'].includes(item[field]))) item[field] = profile[field];
    }
  }

  function restorePaidDetails(projectId, items = []) {
    for (const item of items) {
      const saved = paidDetails.get(paidKey(projectId, item));
      if (!saved) continue;
      mergePaidProfile(item, saved.profile, true);
      item.profileLoaded = true;
      if (saved.audienceSequence) item.audience = saved.audience;
    }
    return items;
  }

  function settlePaidResult(projectId, item, result, sequence, requestGeneration) {
    const key = paidKey(projectId, item);
    const saved = paidDetails.get(key) || { profile: {}, profileSequence: 0, audienceSequence: 0 };
    if (sequence > saved.profileSequence) {
      mergePaidProfile(saved.profile, result.profile || {});
      saved.profileSequence = sequence;
    }
    if (Object.hasOwn(result, 'audience') && sequence > saved.audienceSequence) {
      saved.audience = result.audience || null;
      saved.audienceSequence = sequence;
    }
    paidDetails.set(key, saved);
    recordCredits(projectId, result.credits);
    const current = projectResults.get(projectId);
    for (const target of current?.items || []) {
      if (paidKey(projectId, target) !== key) continue;
      mergePaidProfile(target, saved.profile, requestGeneration !== generation);
      target.profileLoaded = true;
      if (saved.audienceSequence) target.audience = saved.audience;
      // A receipt for an old result must not replace a newer search's DNC/ownership checks.
      if (requestGeneration === generation && sequence === saved.profileSequence && result.profile?.crmMatch !== undefined) target.crmMatch = result.profile.crmMatch;
      if (youtubeInputFor(target) && !target.crmMatch?.doNotContact) getSelection(projectId).add(target.noxId);
    }
    if (current && requestGeneration === generation) current.credits = result.credits;
  }

  function computeTierContext(projectId, items, total) {
    const result = projectResults.get(projectId);
    const isLookalike = result?.mode === 'lookalikes';
    const baseline = result?.baseline || getBaselineForm(projectId);
    const current = isLookalike ? baseline : getForm(projectId);
    const plan = isLookalike ? null : projectPlans.get(projectId)?.plan || null;
    const budget = getBudget(projectId);
    const tieredMap = new Map();
    for (const item of items || []) {
      tieredMap.set(item.noxId, evaluateCreatorTier(item, baseline));
    }
    const sortedItems = sortTieredItems(items || [], tieredMap);
    const activeFallback = isLookalike ? null : projectActiveFallbacks.get(projectId) || null;
    const fallbackSteps = isLookalike ? [] : buildFallbackSteps(baseline, current, plan);
    const health = diagnosePoolHealth({
      items: sortedItems,
      total,
      tieredMap,
      form: current,
      baselineForm: baseline,
      activeFallback,
      budgetSpent: budget.spent,
      budgetCap: budget.cap,
    });
    return { tieredMap, sortedItems, fallbackSteps, health, baseline, activeFallback };
  }

  async function request(operation, body) {
    let response;
    try {
      response = await fetcher(`/api/nox/${operation}`, {
        method: body ? 'POST' : 'GET',
        cache: 'no-store',
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw Error(operation === 'plan' ? '未能连接 DeepSeek 策划服务，请稍后重试。' : '未收到聚星结果，请稍后检查额度记录再重试。');
    }
    let payload;
    try { payload = await response.json(); } catch { throw Error('服务暂时不可用，请刷新后重试。'); }
    if (!response.ok) {
      const err = Error(payload.message || '请求未完成。');
      err.code = payload.code;
      err.requiredProviders = payload.requiredProviders;
      err.status = response.status;
      throw err;
    }
    return payload;
  }

  async function refreshStatus() {
    if (statusLoading) return;
    const g = ++statusGeneration;
    statusLoading = true;
    statusError = '';
    onRepaint();
    try {
      const next = await request('status');
      if (g !== statusGeneration) return;
      status = next;
    } catch (e) {
      if (g !== statusGeneration) return;
      statusError = e.message || '无法读取聚星连接状态。';
    } finally {
      if (g === statusGeneration) {
        statusLoading = false;
        onRepaint();
      }
    }
  }

  function activate() {
    if (!status && !statusLoading) void refreshStatus();
  }

  function leave() {
    generation++;
    statusGeneration++;
    statusLoading = false;
    planning = false;
    searching = false;
    loadingMore = false;
    unlockingId = '';
    verifyingAudienceId = '';
    bulkUnlocking = false;
    unlockOperation = null;
    audienceOperation = null;
    bulkOperation = null;
    joiningId = '';
    searchError = '';
  }

  function applyPlanToForm(projectId, plan, laneIndex = 0) {
    const f = getForm(projectId);
    const lane = plan.lanes[laneIndex] || plan.lanes[0];
    const pf = plan.filters || {};
    const nextForm = {
      ...f,
      platform: plan.platform || f.platform,
      keywords: lane ? lane.keywords.join(', ') : f.keywords,
      keywordMatch: lane?.keywordMatch || 'any',
      excludeKeywords: Array.isArray(plan.excludeKeywords) ? plan.excludeKeywords.join(', ') : '',
      accurate: pf.accurate || '0.6',
      followerCountry: pf.followerCountry || '不限',
      followerFemalePctMin: pf.followerFemalePctMin || '',
      followerLanguage: pf.followerLanguage || '不限',
      country: pf.country || '不限',
      gender: pf.gender || '不限',
      followerMin: pf.followerMin || '',
      followerMax: pf.followerMax || '',
      avgViewMin: pf.avgViewMin || '',
      publishedWithinDays: pf.publishedWithinDays || '不限',
      youtubeLength: pf.youtubeLength || 'all',
      excludeOfficial: pf.excludeOfficial !== false,
      excludeDisputed: pf.excludeDisputed !== false,
      hasEmail: pf.hasEmail === true,
    };
    projectForms.set(projectId, nextForm);
    projectBaselines.set(projectId, { ...nextForm });
    projectActiveFallbacks.delete(projectId);
    const recBudget = plan.criteriaTiers?.probeBudget;
    const b = getBudget(projectId);
    if (!b.customCap && typeof recBudget === 'number' && recBudget >= 5 && recBudget <= 30) {
      b.cap = recBudget;
    }
  }

  function countAdvancedFilters(f) {
    let n = 0;
    if (f.country !== '不限') n++;
    if (f.followerLanguage !== '不限') n++;
    if (f.gender !== '不限') n++;
    if (f.viewPerFollowersMin) n++;
    if (f.keywordMatch === 'all') n++;
    return n;
  }

  function budgetPillMarkup(project, writable) {
    const b = getBudget(project.id);
    const pct = b.cap > 0 ? Math.min(100, Math.round((b.spent / b.cap) * 100)) : 0;
    const tone = pct >= 100 ? 'is-stop' : pct >= 75 ? 'is-warn' : '';
    return `<div class="nox-budget-pill ${tone}" title="探底早停保护：超过本轮预算上限将自动拦截扣费，确认放量后再追加">
      ${ICON_SHIELD}
      <span>本轮探底 ${esc(formatNum(b.spent))} / ${esc(formatNum(b.cap))} 分</span>
      <span class="nox-budget-meter" aria-hidden="true"><i style="width:${pct}%"></i></span>
      ${writable ? `<button type="button" class="nox-budget-add" data-nox-action="raise_budget" title="确认放量：追加 +20 积分上限">+20分</button>` : ''}
    </div>`;
  }

  function budgetBlockBannerMarkup(project, writable) {
    const b = getBudget(project.id);
    if (!b.blockedHint) return '';
    const { estCost, actionLabel, spent, cap } = b.blockedHint;
    return `<div class="nox-early-stop-banner" role="alert">
      <div class="nox-early-stop-body">
        <strong>${ICON_SHIELD} 探底早停保护已拦截「${esc(actionLabel)}」</strong>
        <p>本次预估消耗 <b>${esc(formatNum(estCost))} 分</b>，叠加本轮已用 <b>${esc(formatNum(spent))} 分</b> 将超过上限 <b>${esc(formatNum(cap))} 分</b>。未扣费——建议先查看下方 T2 备选或用 L1 阶梯调准条件，确认需要放量再解锁额度。</p>
      </div>
      <div class="nox-early-stop-actions">
        ${writable ? '<button type="button" class="primary" data-nox-action="raise_budget">确认追加 +20 积分</button>' : ''}
        <button type="button" class="nox-ghost-btn" data-nox-action="dismiss_budget_block">知道了</button>
      </div>
    </div>`;
  }

  function statusPillMarkup() {
    if (statusLoading && !status) {
      return '<div class="nox-credit-pill"><span class="connection-dot" aria-hidden="true"></span><span>检查聚星额度…</span></div>';
    }
    if (statusError) {
      return `<div class="nox-credit-pill is-error"><span>${esc(statusError)}</span><button type="button" class="nox-icon-btn" data-nox-action="refresh_status" title="重新检查">${ICON_REFRESH}</button></div>`;
    }
    if (!status?.connected) {
      return `<div class="nox-credit-pill is-warn"><span>尚未连接我的聚星</span><button type="button" class="textbtn" data-integration-open="nox">连接聚星</button><button type="button" class="nox-icon-btn" data-nox-action="refresh_status" title="重新检查">${ICON_REFRESH}</button></div>`;
    }
    const priceBits = [];
    if (typeof status.searchPrice === 'number') priceBits.push(`搜 ${formatNum(status.searchPrice)}`);
    if (typeof status.profilePrice === 'number') priceBits.push(`解锁 ${formatNum(status.profilePrice)}`);
    if (typeof status.audiencePrice === 'number') priceBits.push(`受众 ${formatNum(status.audiencePrice)}`);
    if (typeof status.lookalikesPrice === 'number') priceBits.push(`相似 ${formatNum(status.lookalikesPrice)}`);
    const title = priceBits.length ? `参考单价（积分）：${priceBits.join(' · ')}` : '聚星连接正常';
    return `<div class="nox-credit-pill is-ok" title="${esc(title)}">
      <span class="nox-live-dot" aria-hidden="true"></span>
      <span>聚星已连接 · 剩余 ${esc(formatNum(status.remaining))} 积分</span>
      ${priceBits.length ? `<span class="nox-price-meta">${esc(priceBits.join(' / '))} 分</span>` : ''}
      <button type="button" class="nox-icon-btn" data-nox-action="refresh_status" ${statusLoading ? 'disabled' : ''} title="刷新额度" aria-label="刷新额度">${ICON_REFRESH}</button>
    </div>`;
  }

  function commandHeaderMarkup(project, writable) {
    const mode = getMode(project.id);
    const f = getForm(project.id);
    const lf = getLookalikeForm(project.id);
    const activePlatform = mode === 'lookalikes' ? lf.targetPlatform : f.platform;
    const plannerOpen = isPlannerOpen(project.id);
    const hasPlan = Boolean(projectPlans.get(project.id));

    return `<div class="nox-command-bar">
      <div class="nox-command-left">
        <div class="nox-platform-pills" role="group" aria-label="选择平台">
          ${PLATFORMS.map(p => {
            const meta = PLATFORM_META[p];
            return `<button type="button" class="nox-plat-pill ${meta.cls} ${activePlatform === p ? 'is-active' : ''}" data-nox-action="pick_platform" data-nox-platform="${esc(p)}" ${searching ? 'disabled' : ''}>${meta.icon}<span>${esc(p)}</span></button>`;
          }).join('')}
        </div>
        <div class="nox-mode-seg" role="tablist" aria-label="找人模式">
          <button type="button" role="tab" aria-selected="${mode === 'search'}" class="${mode === 'search' ? 'is-active' : ''}" data-nox-action="switch_mode" data-nox-mode="search">条件发现</button>
          <button type="button" role="tab" aria-selected="${mode === 'lookalikes'}" class="${mode === 'lookalikes' ? 'is-active' : ''}" data-nox-action="switch_mode" data-nox-mode="lookalikes">标杆找相似</button>
        </div>
      </div>
      <div class="nox-command-right">
        ${mode === 'search' && writable ? `<button type="button" class="nox-ai-toggle ${plannerOpen ? 'is-open' : ''}" data-nox-action="toggle_planner">${ICON_SPARK}<span>${hasPlan ? 'AI 方案' : 'AI 拆需求'}</span><em class="nox-free-tag">0分</em></button>` : ''}
        ${budgetPillMarkup(project, writable)}
        ${statusPillMarkup()}
      </div>
    </div>`;
  }

  function plannerMarkup(project, writable) {
    if (!isPlannerOpen(project.id)) return '';
    const brief = getBrief(project);
    const planState = projectPlans.get(project.id);
    const canPlan = writable && !planning && !searching && (status?.modelConfigured !== false);
    const plan = planState?.plan;
    const activeIdx = planState?.activeLaneIndex ?? 0;
    const tiers = plan?.criteriaTiers;
    const hasTiers = Boolean(
      tiers && (tiers.l0Redlines?.length || tiers.l1FallbackSteps?.length || tiers.l2BonusSignals?.length)
    );

    const tiersMarkup = hasTiers ? `<div class="nox-criteria-grid" aria-label="选人纪律（L0/L1/L2）">
      <div class="nox-criteria-col is-l0">
        <div class="nox-criteria-head"><span>L0 绝不退红线</span><em>违背直接淘汰</em></div>
        ${tiers.l0Redlines?.length
          ? `<ul>${tiers.l0Redlines.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`
          : '<p class="nox-criteria-empty">排除官方号、合作纠纷与黑名单</p>'}
      </div>
      <div class="nox-criteria-col is-l1">
        <div class="nox-criteria-head"><span>L1 弹性降级阶梯</span><em>池子不够按序放宽</em></div>
        ${tiers.l1FallbackSteps?.length
          ? `<div class="nox-l1-steps">${tiers.l1FallbackSteps.map((s, i) => `<div class="nox-l1-step">
              <div><strong>Step ${i + 1} · ${esc(s.title)}</strong><small>${esc(s.changeSummary)}</small></div>
              ${writable ? `<button type="button" class="nox-l1-apply" data-nox-action="apply_plan_fallback" data-nox-step="${i}" ${searching ? 'disabled' : ''}>应用</button>` : ''}
            </div>`).join('')}</div>`
          : '<p class="nox-criteria-empty">搜索后将按池子深度自动推荐降级阶梯</p>'}
      </div>
      <div class="nox-criteria-col is-l2">
        <div class="nox-criteria-head"><span>L2 排序加分项</span><em>仅排序不拦截</em></div>
        ${tiers.l2BonusSignals?.length
          ? `<ul>${tiers.l2BonusSignals.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`
          : '<p class="nox-criteria-empty">标签命中、高 V/F、高互动率优先</p>'}
      </div>
    </div>` : '';

    const laneChips = plan ? `<div class="nox-plan-result">
      ${plan.calibrationSummary ? `<div class="nox-calibration-banner"><strong>本轮校准：</strong>${esc(plan.calibrationSummary)}</div>` : ''}
      <div class="nox-lane-list" role="group" aria-label="AI 推荐搜索赛道">
        ${plan.lanes.map((lane, i) => `<button type="button" class="nox-lane-chip ${i === activeIdx ? 'is-active' : ''}" data-nox-action="select_lane" data-nox-lane="${i}">
          <strong>${esc(lane.label)}</strong>
          <span>${esc(lane.keywords.join(', '))}</span>
        </button>`).join('')}
      </div>
      ${tiersMarkup}
      <div class="nox-plan-foot">
        ${plan.lanes[activeIdx]?.rationale ? `<span class="nox-plan-rationale">思路：${esc(plan.lanes[activeIdx].rationale)}</span>` : ''}
        ${plan.manualCheckNotes?.length ? `<span class="nox-plan-check">需人工复核：${esc(plan.manualCheckNotes.join('；'))}</span>` : ''}
      </div>
    </div>` : '';

    return `<section class="nox-ai-drawer">
      <div class="nox-ai-row">
        <div class="nox-ai-input-wrap">
          <textarea class="nox-brief-input" aria-label="合作需求" name="noxBrief" data-nox-brief="1" rows="2" maxlength="2500" placeholder="粘贴本项目 Brief（市场、受众、产品、不要哪类达人），自动生成当地语言赛道词、L0 红线与 L1 降级阶梯…" ${planning ? 'disabled' : ''}>${esc(brief)}</textarea>
        </div>
        <div class="nox-ai-actions">
          <button type="button" class="nox-ai-run" data-nox-action="generate_plan" ${!canPlan ? 'disabled' : ''}>${ICON_SPARK}<span>${planning ? '策划中…' : plan ? '重新生成' : 'AI 生成方案'}</span></button>
          <button type="button" class="nox-ghost-btn" data-nox-action="toggle_planner">收起</button>
        </div>
      </div>
      ${laneChips}
    </section>`;
  }

  function searchRibbonMarkup(project, writable) {
    const f = getForm(project.id);
    const busyAll = searching || loadingMore || planning;
    const canSubmit = writable && status?.connected && !busyAll;
    const moreOpen = Boolean(projectMoreOpen.get(project.id));
    const advCount = countAdvancedFilters(f);

    return `${plannerMarkup(project, writable)}
    <form class="nox-ribbon-form" data-nox-form="search">
      <div class="nox-search-bar">
        <input type="hidden" name="platform" value="${esc(f.platform)}">
        <div class="nox-search-input-wrap">
          ${ICON_SEARCH}
          <input name="keywords" required maxlength="300" value="${esc(f.keywords)}" placeholder="输入目标市场关键词，逗号分隔（如 grwm makeup, everyday makeup routine）" ${busyAll ? 'disabled' : ''}>
        </div>
        <div class="nox-exclude-wrap">
          <span class="nox-field-prefix">排除</span>
          <input name="excludeKeywords" maxlength="300" value="${esc(f.excludeKeywords)}" placeholder="cosplay, sfx, lash…" ${busyAll ? 'disabled' : ''}>
        </div>
        <select class="nox-count-select" name="count" aria-label="每批数量" ${busyAll ? 'disabled' : ''}>
          <option value="5" ${f.count === '5' ? 'selected' : ''}>5 位/批</option>
          <option value="10" ${f.count === '10' ? 'selected' : ''}>10 位/批</option>
          <option value="20" ${f.count === '20' ? 'selected' : ''}>20 位/批</option>
        </select>
        <button type="submit" class="primary nox-submit-btn" ${!canSubmit ? 'disabled' : ''}>${searching ? '搜索中…' : '搜索达人'}</button>
      </div>

      <div class="nox-filter-strip">
        <label class="nox-pill-field ${f.followerCountry !== '不限' ? 'is-set' : ''}">
          <span>受众国</span>
          <select name="followerCountry" ${busyAll ? 'disabled' : ''}>${optionList(COUNTRIES, f.followerCountry)}</select>
        </label>
        <label class="nox-pill-field ${f.followerFemalePctMin ? 'is-set' : ''}">
          <span>女性≥</span>
          <input name="followerFemalePctMin" type="number" min="1" max="100" step="1" value="${esc(f.followerFemalePctMin)}" placeholder="%" ${busyAll ? 'disabled' : ''}>
        </label>
        <div class="nox-pill-range ${f.followerMin || f.followerMax ? 'is-set' : ''}">
          <span>粉丝</span>
          <input name="followerMin" type="number" min="0" max="1000000000" step="1" value="${esc(f.followerMin)}" placeholder="下限" ${busyAll ? 'disabled' : ''}>
          <em>–</em>
          <input name="followerMax" type="number" min="0" max="1000000000" step="1" value="${esc(f.followerMax)}" placeholder="上限" ${busyAll ? 'disabled' : ''}>
        </div>
        <label class="nox-pill-field ${f.avgViewMin ? 'is-set' : ''}">
          <span>均播≥</span>
          <input name="avgViewMin" type="number" min="0" max="1000000000" step="1" value="${esc(f.avgViewMin)}" placeholder="不限" ${busyAll ? 'disabled' : ''}>
        </label>
        <label class="nox-pill-field ${f.publishedWithinDays !== '不限' ? 'is-set' : ''}">
          <span>活跃</span>
          <select name="publishedWithinDays" ${busyAll ? 'disabled' : ''}>
            <option value="不限" ${f.publishedWithinDays === '不限' ? 'selected' : ''}>不限</option>
            <option value="30" ${f.publishedWithinDays === '30' ? 'selected' : ''}>近 30 天</option>
            <option value="90" ${f.publishedWithinDays === '90' ? 'selected' : ''}>近 90 天</option>
            <option value="180" ${f.publishedWithinDays === '180' ? 'selected' : ''}>近 180 天</option>
          </select>
        </label>
        <label class="nox-pill-field ${f.accurate !== '0' ? 'is-set' : ''}">
          <span>语义</span>
          <select name="accurate" ${busyAll ? 'disabled' : ''}>
            <option value="0" ${!f.accurate || f.accurate === '0' ? 'selected' : ''}>关闭</option>
            <option value="0.6" ${f.accurate === '0.6' ? 'selected' : ''}>0.6 精准</option>
            <option value="0.8" ${f.accurate === '0.8' ? 'selected' : ''}>0.8 严格</option>
          </select>
        </label>
        ${f.platform === 'YouTube' ? `<label class="nox-pill-field ${f.youtubeLength !== 'all' ? 'is-set' : ''}">
          <span>形式</span>
          <select name="youtubeLength" ${busyAll ? 'disabled' : ''}>
            <option value="all" ${f.youtubeLength === 'all' ? 'selected' : ''}>全部</option>
            <option value="long" ${f.youtubeLength === 'long' ? 'selected' : ''}>长视频</option>
            <option value="short" ${f.youtubeLength === 'short' ? 'selected' : ''}>Shorts</option>
          </select>
        </label>` : ''}
        <label class="nox-pill-toggle ${f.excludeOfficial ? 'is-on' : ''}">
          <input type="checkbox" name="excludeOfficial" ${f.excludeOfficial ? 'checked' : ''} ${busyAll ? 'disabled' : ''}>
          <span>排官方号</span>
        </label>
        <label class="nox-pill-toggle ${f.excludeDisputed ? 'is-on' : ''}">
          <input type="checkbox" name="excludeDisputed" ${f.excludeDisputed ? 'checked' : ''} ${busyAll ? 'disabled' : ''}>
          <span>排纠纷</span>
        </label>
        <label class="nox-pill-toggle ${f.hasEmail ? 'is-on' : ''}">
          <input type="checkbox" name="hasEmail" ${f.hasEmail ? 'checked' : ''} ${busyAll ? 'disabled' : ''}>
          <span>有邮箱</span>
        </label>
        <button type="button" class="nox-more-btn ${moreOpen || advCount > 0 ? 'is-set' : ''}" data-nox-action="toggle_more">
          ${ICON_SLIDERS}<span>更多${advCount ? ` (${advCount})` : ''}</span>
        </button>
      </div>

      ${moreOpen ? `<div class="nox-more-popover">
        <label>创作者所在国
          <select name="country" ${busyAll ? 'disabled' : ''}>${optionList(COUNTRIES, f.country)}</select>
        </label>
        <label>受众语言
          <select name="followerLanguage" ${busyAll ? 'disabled' : ''}>${optionList(LANGUAGES, f.followerLanguage)}</select>
        </label>
        <label>达人性别
          <select name="gender" ${busyAll ? 'disabled' : ''}>
            <option value="不限" ${f.gender === '不限' ? 'selected' : ''}>不限</option>
            <option value="female" ${f.gender === 'female' ? 'selected' : ''}>女性</option>
            <option value="male" ${f.gender === 'male' ? 'selected' : ''}>男性</option>
          </select>
        </label>
        <label>最低均播 / 粉丝比（V/F）
          <input name="viewPerFollowersMin" type="number" min="0.01" max="100" step="0.05" value="${esc(f.viewPerFollowersMin)}" placeholder="例如 0.3" ${busyAll ? 'disabled' : ''}>
        </label>
        <label>关键词匹配方式
          <select name="keywordMatch" ${busyAll ? 'disabled' : ''}>
            <option value="any" ${f.keywordMatch !== 'all' ? 'selected' : ''}>匹配任意一个（推荐）</option>
            <option value="all" ${f.keywordMatch === 'all' ? 'selected' : ''}>必须全部匹配</option>
          </select>
        </label>
      </div>` : ''}
    </form>`;
  }

  function lookalikesRibbonMarkup(project, writable) {
    const lf = getLookalikeForm(project.id);
    const busyAll = searching || loadingMore;
    const canSubmit = writable && status?.connected && !busyAll;

    return `<form class="nox-ribbon-form" data-nox-form="lookalikes">
      <div class="nox-search-bar">
        <input type="hidden" name="targetPlatform" value="${esc(lf.targetPlatform)}">
        ${lf.sourceCreatorId
          ? `<div class="nox-seed-inline"><span>已选标杆达人：<strong>${esc(lf.sourceLabel || lf.sourceCreatorId)}</strong></span><button type="button" class="nox-ghost-btn" data-nox-action="clear_seed">改填链接</button></div>`
          : `<div class="nox-search-input-wrap">${ICON_LINK}<input name="sourceUrl" type="url" required maxlength="500" value="${esc(lf.sourceUrl)}" placeholder="粘贴标杆达人主页链接（YouTube / Instagram / TikTok，支持跨平台找相似）" ${busyAll ? 'disabled' : ''}></div>`}
        <select class="nox-count-select" name="count" aria-label="返回数量" ${busyAll ? 'disabled' : ''}>
          <option value="5" ${lf.count === '5' ? 'selected' : ''}>5 位</option>
          <option value="10" ${lf.count === '10' ? 'selected' : ''}>10 位</option>
          <option value="20" ${lf.count === '20' ? 'selected' : ''}>20 位</option>
        </select>
        <button type="submit" class="primary nox-submit-btn" ${!canSubmit ? 'disabled' : ''}>${searching ? '查找中…' : '查找相似达人'}</button>
      </div>
      <div class="nox-filter-strip">
        <label class="nox-pill-field is-set">
          <span>排序</span>
          <select name="sortField" ${busyAll ? 'disabled' : ''}>${pairOptions(SORT_LABELS, lf.sortField)}</select>
        </label>
        <label class="nox-pill-field ${lf.country !== '不限' ? 'is-set' : ''}">
          <span>地区</span>
          <select name="country" ${busyAll ? 'disabled' : ''}>${optionList(COUNTRIES, lf.country)}</select>
        </label>
        <label class="nox-pill-field ${lf.language !== '不限' ? 'is-set' : ''}">
          <span>语言</span>
          <select name="language" ${busyAll ? 'disabled' : ''}>${optionList(LANGUAGES, lf.language)}</select>
        </label>
        <div class="nox-pill-range ${lf.followerMin || lf.followerMax ? 'is-set' : ''}">
          <span>粉丝</span>
          <input name="followerMin" type="number" min="0" max="1000000000" step="1" value="${esc(lf.followerMin)}" placeholder="下限" ${busyAll ? 'disabled' : ''}>
          <em>–</em>
          <input name="followerMax" type="number" min="0" max="1000000000" step="1" value="${esc(lf.followerMax)}" placeholder="上限" ${busyAll ? 'disabled' : ''}>
        </div>
        <label class="nox-pill-field ${lf.avgViewMin ? 'is-set' : ''}">
          <span>均播≥</span>
          <input name="avgViewMin" type="number" min="0" max="1000000000" step="1" value="${esc(lf.avgViewMin)}" placeholder="不限" ${busyAll ? 'disabled' : ''}>
        </label>
      </div>
    </form>`;
  }

  function tierBadgeMarkup(t) {
    if (!t) return '';
    const cls = t.tier === 'T1' ? 'is-t1' : t.tier === 'T2' ? 'is-t2' : t.tier === 'pending' ? 'is-pending' : 'is-ex';
    return `<span class="nox-tier-badge ${cls}">${esc(t.tierLabel)}</span>`;
  }

  function drawerMarkup(project, writable, tieredMap = null) {
    const openId = projectDrawerId.get(project.id);
    if (!openId) return '';
    const res = projectResults.get(project.id);
    const c = res?.items?.find(x => x.noxId === openId);
    if (!c) return '';

    const meta = PLATFORM_META[c.platform] || PLATFORM_META.YouTube;
    const locked = needsProfileUnlock(c);
    const match = c.crmMatch;
    const rejected = getRejected(project.id);
    const isRejected = rejected.has(c.noxId);
    const rejectReason = rejected.get(c.noxId) || '';
    const priceHint = typeof status?.profilePrice === 'number' ? `（参考 ${formatNum(status.profilePrice)} 分）` : '';
    const audPrice = typeof status?.audiencePrice === 'number' ? status.audiencePrice : 0.6;
    const vf = formatVf(c.avgViews, c.followers) || '未知';
    const tags = c.niche ? c.niche.split(' · ').filter(Boolean) : [];
    const busyUnlock = unlockingId === c.noxId;
    const busyAud = verifyingAudienceId === c.noxId;
    const busyJoin = joiningId === c.noxId;
    const tierInfo = tieredMap?.get(c.noxId) || evaluateCreatorTier(c, getBaselineForm(project.id));
    const aud = c.audience;

    const audienceBlock = aud?.regions?.length
      ? `<div class="nox-drawer-block">
          <div class="nox-drawer-reject-head">
            <label>已核验受众分布</label>
            ${typeof aud.femalePct === 'number' ? `<span class="nox-aud-gender">女性 ${esc(aud.femalePct)}%${typeof aud.malePct === 'number' ? ` / 男性 ${esc(aud.malePct)}%` : ''}</span>` : ''}
          </div>
          <div class="nox-aud-bars">
            ${aud.regions.slice(0, 5).map((r, idx) => `<div class="nox-aud-row">
              <span class="nox-aud-code">${idx === 0 ? 'Top1 · ' : ''}${esc(r.label)}</span>
              <span class="nox-aud-track"><i style="width:${Math.min(100, Math.round(r.pct))}%"></i></span>
              <strong>${esc(r.pct)}%</strong>
            </div>`).join('')}
          </div>
        </div>`
      : (writable && status?.connected
        ? `<div class="nox-drawer-block">
            <div class="nox-drawer-reject-head">
              <label>受众国核验（可选）</label>
              <button type="button" class="nox-aud-btn" data-nox-action="verify_audience" data-nox-id="${esc(c.noxId)}" ${busyAud || busyUnlock || bulkUnlocking || searching ? 'disabled' : ''}>${busyAud ? '核验中…' : `核验真实受众（参考 ${esc(formatNum(audPrice))} 分）`}</button>
            </div>
            <p class="nox-aud-hint">搜索时的「受众国」仅代表受众含该国，点此可核实 Top1 受众占比及女性比例，并同步解锁主页。</p>
          </div>`
        : '');

    return `<div class="nox-drawer-backdrop" data-nox-action="close_drawer"></div>
    <aside class="nox-drawer" role="dialog" aria-modal="true" aria-label="达人详情">
      <div class="nox-drawer-head">
        <div class="nox-drawer-identity">
          <div class="nox-avatar ${meta.cls}"><span>${esc(initialsFor(c))}</span><i class="nox-plat-dot ${meta.cls}">${meta.icon}</i></div>
          <div class="nox-drawer-title">
            <h3>${esc(c.name)}</h3>
            <p>${esc(c.platform)}${c.handle ? ' · @' + esc(c.handle.replace(/^@/, '')) : ' · 主页待解锁'}</p>
          </div>
        </div>
        <button type="button" class="nox-icon-btn" data-nox-action="close_drawer" aria-label="关闭详情">✕</button>
      </div>
      <div class="nox-drawer-body">
        <div class="nox-drawer-tier-box ${tierInfo.tier === 'T1' ? 'is-t1' : tierInfo.tier === 'T2' ? 'is-t2' : tierInfo.tier === 'pending' ? 'is-pending' : 'is-ex'}">
          ${tierBadgeMarkup(tierInfo)}
          ${tierInfo.misses.length || tierInfo.missing.length
            ? `<div class="nox-drawer-misses">${[...tierInfo.misses, ...tierInfo.missing].map(m => `<span>${esc(m.label)}</span>`).join('')}</div>`
            : '<p>完全符合当前原始严格标准，且搜索标签命中主题。</p>'}
        </div>
        <div class="nox-drawer-link-box">
          ${c.profileUrl
            ? `<a class="nox-drawer-visit" href="${esc(c.profileUrl)}" target="_blank" rel="noopener noreferrer">${ICON_LINK}<span>打开达人主页 ↗</span></a>`
            : `<button type="button" class="primary nox-drawer-unlock" data-nox-action="unlock_profile" data-nox-id="${esc(c.noxId)}" ${busyUnlock || busyAud || bulkUnlocking || !writable ? 'disabled' : ''}>${ICON_LOCK}<span>${busyUnlock ? '正在解锁主页…' : `解锁真名与主页${esc(priceHint)}`}</span></button>`}
        </div>
        <div class="nox-drawer-kpis">
          <div><label>粉丝数</label><strong>${esc(formatCompact(c.followers))}</strong><small>${esc(formatNum(c.followers))}</small></div>
          <div><label>平均播放</label><strong>${esc(formatCompact(c.avgViews))}</strong><small>${esc(formatNum(c.avgViews))}</small></div>
          <div><label>互动率</label><strong>${esc(formatRate(c.engagementRate))}</strong><small>近期均值</small></div>
          <div><label>均播/粉丝</label><strong>${esc(vf)}</strong><small>V/F 活跃比</small></div>
        </div>
        <dl class="nox-drawer-meta">
          <div><dt>地区</dt><dd>${esc(c.country || '未知')}</dd></div>
          <div><dt>邮箱信号</dt><dd>${c.hasEmail === true ? '<span class="nox-email-ok">有公开邮箱信号</span>' : c.hasEmail === false ? '无' : '未知'}</dd></div>
          <div><dt>团队库状态</dt><dd>${match?.doNotContact ? '<span class="badge danger">不再联系（禁止加入）</span>' : match?.inProject ? '<span class="badge">已在本项目</span>' : match ? `<span class="badge neutral">已有共享档案</span> <a href="#creator/${encodeURIComponent(match.id)}?project=${encodeURIComponent(project.id)}">查看档案</a>` : '未入库新达人'}</dd></div>
        </dl>
        ${audienceBlock}
        ${tags.length ? `<div class="nox-drawer-block"><label>内容标签</label><div class="nox-tag-pills">${tags.map(t => `<span>${esc(t)}</span>`).join('')}</div></div>` : ''}
        ${c.bio ? `<div class="nox-drawer-block"><label>创作者简介</label><p class="nox-bio">${esc(c.bio)}</p></div>` : ''}
        ${writable ? `<div class="nox-drawer-block">
          <div class="nox-drawer-reject-head">
            <label>校准标记</label>
            <button type="button" class="${isRejected ? 'nox-reject-active' : ''}" data-nox-action="toggle_reject" data-nox-id="${esc(c.noxId)}">${isRejected ? '已标不对口' : '标记为不对口'}</button>
          </div>
          ${isRejected ? `<input type="text" maxlength="140" data-nox-reject-reason="${esc(c.noxId)}" value="${esc(rejectReason)}" placeholder="原因（如：偏特效妆 / 滤镜太重 / 纯跳舞），用于 AI 优化下一轮">` : ''}
        </div>` : ''}
      </div>
      <div class="nox-drawer-foot">
        ${!locked && !match?.doNotContact && !match?.inProject && writable ? `<button type="button" class="primary" data-nox-action="join" data-nox-id="${esc(c.noxId)}" ${busyJoin ? 'disabled' : ''}>${busyJoin ? '加入中…' : match ? '关联到本项目' : '直接加入本项目'}</button>` : ''}
        ${writable && status?.connected ? `<button type="button" data-nox-action="seed_lookalike" data-nox-id="${esc(c.noxId)}">以 Ta 找相似</button>` : ''}
      </div>
    </aside>`;
  }

  function poolHealthMarkup(project, writable, ctx, mode) {
    const { health, fallbackSteps, activeFallback } = ctx;
    const pillText = health.pendingCount > 0 && health.t1Count + health.t2Count === 0
      ? '资料待核实 · 先补齐信息'
      : health.status === 'healthy'
      ? '池子健康'
      : health.status === 'narrow'
        ? '池子偏窄 · 建议早停调整'
        : '池子枯竭 · 停止盲翻';
    const showFallbacks = mode === 'search' && writable && fallbackSteps.length > 0 && (health.shouldEarlyStop || Boolean(activeFallback));

    return `<section class="nox-health-card is-${esc(health.status)}" aria-label="匹配池体检与降级建议">
      <div class="nox-health-top">
        <div class="nox-health-lead">
          <span class="nox-health-pill is-${esc(health.status)}">${esc(pillText)}</span>
          <strong>${esc(health.headline)}</strong>
        </div>
        ${activeFallback && writable ? `<div class="nox-active-fallback">
          <span>当前按 L1 降级：${esc(activeFallback.title)}（仍按原始严标分 T1/T2）</span>
          <button type="button" class="nox-reset-fb" data-nox-action="reset_fallback" ${searching ? 'disabled' : ''}>恢复原始标准</button>
        </div>` : ''}
      </div>
      ${health.bottlenecks.length ? `<div class="nox-bottlenecks">${health.bottlenecks.map(b => `<span>${esc(b)}</span>`).join('')}</div>` : ''}
      ${showFallbacks ? `<div class="nox-fallback-bar">
        <span class="nox-fallback-label">L1 一键降级阶梯（不碰 L0 红线，结果仍标 T1/T2）：</span>
        <div class="nox-fallback-chips">
          ${fallbackSteps.map((s, idx) => `<button type="button" class="nox-fallback-btn" data-nox-action="apply_fallback" data-nox-fallback-idx="${idx}" title="${esc(s.rationale)}" ${searching || loadingMore ? 'disabled' : ''}>
            <b>Step ${idx + 1}</b>
            <span>${esc(s.title)}</span>
          </button>`).join('')}
        </div>
      </div>` : ''}
    </section>`;
  }

  function resultsMarkup(project, writable) {
    const res = projectResults.get(project.id);
    if (!res) {
      return `<div class="nox-empty-stage">
        <div class="nox-empty-card">
          <span class="nox-empty-kicker">01 · 先拆纪律再探底</span>
          <h4>粘贴 Brief，让 DeepSeek 自动拆出 L0 红线 / L1 降级阶梯</h4>
          <p>0 聚星积分生成本地语赛道词、排除词与有序放宽方案；默认 15 分探底上限，池子窄时自动早停不乱烧额度。</p>
        </div>
        <div class="nox-empty-card">
          <span class="nox-empty-kicker">02 · 标杆扩量</span>
          <h4>客户给了参考博主？切到「标杆找相似」</h4>
          <p>直接粘贴任意 YouTube / Instagram / TikTok 标杆链接，跨平台扩出同调性达人，冷启动准度远高于搜泛词。</p>
        </div>
      </div>`;
    }

    const rawItems = res.items || [];
    const ctx = computeTierContext(project.id, rawItems, res.total);
    const { tieredMap, sortedItems, health } = ctx;
    const tierFilter = getTierFilter(project.id);
    const visibleItems = tierFilter === 'all'
      ? sortedItems
      : sortedItems.filter(item => tieredMap.get(item.noxId)?.tier === tierFilter);

    const rejected = getRejected(project.id);
    const lockedAll = sortedItems.filter(needsProfileUnlock);
    const lockedSmart = lockedAll.filter(item => tieredMap.get(item.noxId)?.recommendUnlock !== false);
    const unlockTargets = lockedSmart.length > 0 ? lockedSmart : lockedAll;
    const skippedOffTopicUnlock = lockedAll.length - unlockTargets.length;
    const rejectedCount = sortedItems.filter(item => rejected.has(item.noxId)).length;
    const priceHint = typeof status?.profilePrice === 'number' ? `（参考 ${formatNum(status.profilePrice)} 分）` : '';
    const bulkHint = typeof status?.profilePrice === 'number' ? `（约 ${formatNum(unlockTargets.length * status.profilePrice)} 分）` : '';
    const bulkBtnLabel = skippedOffTopicUnlock > 0
      ? `仅解锁高潜 ${unlockTargets.length} 位主页${bulkHint}（已跳 ${skippedOffTopicUnlock} 位偏差）`
      : `解锁本页 ${unlockTargets.length} 位主页${bulkHint}`;

    const metaParts = [];
    if (res.mode === 'lookalikes') metaParts.push(res.sourceLabel ? `标杆相似：${res.sourceLabel}` : '标杆相似推荐');
    else if (res.pageNum > 1) metaParts.push(`已翻至第 ${res.pageNum} 页`);
    if (typeof res.total === 'number') metaParts.push(`匹配池约 ${formatNum(res.total)} 位`);
    if (typeof res.credits?.used === 'number') metaParts.push(`本次消耗 ${formatNum(res.credits.used)} 分`);

    const rows = visibleItems.map(c => {
      const meta = PLATFORM_META[c.platform] || PLATFORM_META.YouTube;
      const locked = needsProfileUnlock(c);
      const isRejected = rejected.has(c.noxId);
      const rejectReason = rejected.get(c.noxId) || '';
      const match = c.crmMatch;
      const vf = formatVf(c.avgViews, c.followers);
      const tags = c.niche ? c.niche.split(' · ').filter(Boolean).slice(0, 3) : [];
      const erPct = typeof c.engagementRate === 'number' ? (c.engagementRate <= 1 ? c.engagementRate * 100 : c.engagementRate) : null;
      const busyCard = joiningId === c.noxId;
      const busyUnlock = unlockingId === c.noxId;
      const tierInfo = tieredMap.get(c.noxId);
      const aud = c.audience;

      const statusBadge = match?.doNotContact
        ? '<span class="badge danger">不再联系</span>'
        : match?.inProject
          ? '<span class="badge">已在本项目</span>'
          : match
            ? `<a class="badge neutral" href="#creator/${encodeURIComponent(match.id)}?project=${encodeURIComponent(project.id)}">已有共享档案</a>`
            : locked
              ? '<span class="nox-lock-tag">待解锁</span>'
              : '<span class="nox-fresh-tag">未入库</span>';

      let primaryBtn = '';
      if (locked && writable) {
        primaryBtn = `<button type="button" class="${tierInfo?.recommendUnlock === false ? '' : 'primary '}nox-row-btn" data-nox-action="unlock_profile" data-nox-id="${esc(c.noxId)}" ${busyUnlock || bulkUnlocking || searching ? 'disabled' : ''}>${busyUnlock ? '解锁中…' : `解锁真名与主页${esc(priceHint)}`}</button>`;
      } else if (match?.doNotContact || match?.inProject) {
        primaryBtn = `<a class="nox-row-link-btn" href="#creator/${encodeURIComponent(match.id)}?project=${encodeURIComponent(project.id)}">查看档案</a>`;
      } else if (writable && (c.profileUrl || c.handle)) {
        primaryBtn = `<button type="button" class="primary nox-row-btn" data-nox-action="join" data-nox-id="${esc(c.noxId)}" ${busyCard || searching ? 'disabled' : ''}>${busyCard ? '加入中…' : match ? '关联项目' : '直接加入本项目'}</button>`;
      }

      return `<tr class="nox-row is-tier-${esc(tierInfo?.tier || 'T1')} ${isRejected ? 'is-rejected' : ''} ${projectDrawerId.get(project.id) === c.noxId ? 'is-inspecting' : ''}" data-nox-creator="${esc(c.noxId)}">
        <td class="nox-col-creator">
          <div class="nox-creator-cell">
            <button type="button" class="nox-avatar ${meta.cls}" data-nox-action="open_drawer" data-nox-id="${esc(c.noxId)}" title="查看详情">
              <span>${esc(initialsFor(c))}</span>
              <i class="nox-plat-dot ${meta.cls}">${meta.icon}</i>
            </button>
            <div class="nox-creator-info">
              <div class="nox-creator-topline">
                <button type="button" class="nox-creator-name" data-nox-action="open_drawer" data-nox-id="${esc(c.noxId)}">${esc(c.name)}</button>
                ${tierBadgeMarkup(tierInfo)}
                ${c.handle ? `<span class="nox-handle">@${esc(c.handle.replace(/^@/, ''))}</span>` : ''}
                ${c.profileUrl ? `<a class="nox-ext-link" href="${esc(c.profileUrl)}" target="_blank" rel="noopener noreferrer" title="打开达人主页">打开达人主页 ↗</a>` : ''}
              </div>
              ${tierInfo?.misses?.length || tierInfo?.missing?.length ? `<div class="nox-miss-pills">${[...tierInfo.misses, ...tierInfo.missing].map(m => `<span class="is-${esc(m.severity || 'pending')}">${esc(m.label)}</span>`).join('')}</div>` : ''}
              ${tags.length ? `<div class="nox-tag-pills">${tags.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
              ${c.bio ? `<p class="nox-row-bio">${esc(c.bio)}</p>` : ''}
              ${isRejected ? `<div class="nox-inline-reject"><input type="text" maxlength="140" data-nox-reject-reason="${esc(c.noxId)}" value="${esc(rejectReason)}" placeholder="不对口原因（如：偏特效妆 / 滤镜太重）…"></div>` : ''}
            </div>
          </div>
        </td>
        <td class="nox-col-num" title="${esc(formatNum(c.followers))}">
          <strong>${esc(formatCompact(c.followers))}</strong>
        </td>
        <td class="nox-col-num" title="${esc(formatNum(c.avgViews))}">
          <strong>${esc(formatCompact(c.avgViews))}</strong>
          ${vf ? `<span class="nox-vf-sub">V/F ${esc(vf)}</span>` : ''}
        </td>
        <td class="nox-col-num">
          <span class="nox-er-pill ${erPct !== null && erPct >= 3 ? 'is-high' : ''}">${esc(formatRate(c.engagementRate))}</span>
        </td>
        <td class="nox-col-geo">
          <span>${esc(c.country || '未知')}</span>
          ${aud?.topCountryCode ? `<span class="nox-aud-chip">受众 ${esc(aud.topCountryCode)} ${esc(aud.topPct)}%</span>` : ''}
          ${c.hasEmail === true ? '<span class="nox-email-chip">邮箱</span>' : ''}
        </td>
        <td class="nox-col-status">${statusBadge}</td>
        <td class="nox-col-actions">
          <div class="nox-row-actions">
            ${primaryBtn}
            ${writable && status?.connected ? `<button type="button" class="nox-row-btn" data-nox-action="seed_lookalike" data-nox-id="${esc(c.noxId)}" ${searching ? 'disabled' : ''}>找相似达人</button>` : ''}
            <button type="button" class="nox-row-btn" data-nox-action="open_drawer" data-nox-id="${esc(c.noxId)}">详情</button>
            ${writable ? `<button type="button" class="nox-row-btn ${isRejected ? 'nox-reject-active' : ''}" data-nox-action="toggle_reject" data-nox-id="${esc(c.noxId)}">${isRejected ? '已标不对口' : '不对口'}</button>` : ''}
          </div>
        </td>
      </tr>`;
    }).join('');

    const canCalibrate = writable && rejectedCount > 0 && !planning && !searching && (status?.modelConfigured !== false);
    const canNextPage = writable && res.mode === 'search' && Array.isArray(res.searchAfter) && res.searchAfter.length > 0 && res.pageNum < 10 && !loadingMore && !searching;
    const showFloatingBar = writable && rejectedCount > 0;

    return `${poolHealthMarkup(project, writable, ctx, res.mode)}
    <section class="nox-table-shell">
      <div class="nox-table-toolbar">
        <div class="nox-table-meta">
          <div class="nox-tier-tabs" role="tablist" aria-label="分层筛选">
            <button type="button" role="tab" aria-selected="${tierFilter === 'all'}" class="${tierFilter === 'all' ? 'is-active' : ''}" data-nox-action="set_tier_filter" data-nox-tier="all">全部 <em>${sortedItems.length}</em></button>
            <button type="button" role="tab" aria-selected="${tierFilter === 'T1'}" class="is-t1 ${tierFilter === 'T1' ? 'is-active' : ''}" data-nox-action="set_tier_filter" data-nox-tier="T1">T1 严格达标 <em>${health.t1Count}</em></button>
            <button type="button" role="tab" aria-selected="${tierFilter === 'T2'}" class="is-t2 ${tierFilter === 'T2' ? 'is-active' : ''}" data-nox-action="set_tier_filter" data-nox-tier="T2">T2 仅差 1 项 <em>${health.t2Count}</em></button>
            ${health.pendingCount > 0 ? `<button type="button" role="tab" aria-selected="${tierFilter === 'pending'}" class="is-pending ${tierFilter === 'pending' ? 'is-active' : ''}" data-nox-action="set_tier_filter" data-nox-tier="pending">待核实 <em>${health.pendingCount}</em></button>` : ''}
            ${health.excludedCount > 0 ? `<button type="button" role="tab" aria-selected="${tierFilter === 'excluded'}" class="is-ex ${tierFilter === 'excluded' ? 'is-active' : ''}" data-nox-action="set_tier_filter" data-nox-tier="excluded">排除/偏差 <em>${health.excludedCount}</em></button>` : ''}
          </div>
          ${metaParts.length ? `<span class="nox-meta-sep">${esc(metaParts.join(' · '))}</span>` : ''}
        </div>
        <div class="nox-table-actions">
          ${writable && unlockTargets.length > 0 ? `<button type="button" class="nox-toolbar-btn" data-nox-action="unlock_all" ${bulkUnlocking || Boolean(unlockingId) || searching ? 'disabled' : ''}>${ICON_LOCK}<span>${bulkUnlocking ? '批量解锁中…' : esc(bulkBtnLabel)}</span></button>` : ''}
          ${rejectedCount > 0 ? `<button type="button" class="nox-toolbar-btn is-warn" data-nox-action="calibrate_plan" ${!canCalibrate ? 'disabled' : ''}>${ICON_SPARK}<span>${planning ? '校准中…' : `按已标 ${rejectedCount} 位不对口重调方案（0 聚星积分）`}</span></button>` : ''}
        </div>
      </div>

      ${lockedAll.length > 0 ? '<div class="nox-unlock-hint">系统已按原始标准完成 0 积分免费分层与标签预筛：优先点开 T1 达人「解锁真名与主页」，或在「详情」里单点核验真实受众分布（0.6 分），避免在不对口账号上浪费额度。</div>' : ''}

      ${visibleItems.length ? `<div class="nox-table-wrap">
        <table class="nox-table">
          <thead>
            <tr>
              <th>达人 · 分层结论</th>
              <th class="nox-col-num">粉丝数</th>
              <th class="nox-col-num">平均播放</th>
              <th class="nox-col-num">互动率</th>
              <th>地区 / 受众</th>
              <th>状态</th>
              <th class="nox-col-actions">操作</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>` : `<div class="nox-empty-notice">${sortedItems.length ? '当前分层下暂无达人，请切换「全部」或「T2 仅差 1 项」查看备选。' : '当前筛选条件没有返回达人，请直接点上方「L1 一键降级阶梯」放宽条件，或切换「标杆找相似」。'}</div>`}

      ${canNextPage ? `<div class="nox-table-foot"><button type="button" data-nox-action="next_page" ${loadingMore ? 'disabled' : ''}>${loadingMore ? '正在加载下一页…' : `加载第 ${res.pageNum + 1} 页（保持当前条件）`}</button></div>` : ''}
    </section>
    ${showFloatingBar ? `<div class="nox-floating-bar" role="region" aria-label="批量校准">
      <div class="nox-floating-info">
        <span>已标 <strong>${rejectedCount}</strong> 位不对口</span>
      </div>
      <div class="nox-floating-actions">
        <button type="button" class="nox-float-warn" data-nox-action="calibrate_plan" ${!canCalibrate ? 'disabled' : ''}>✨ 按打回重调方案（0分）</button>
      </div>
    </div>` : ''}
    ${drawerMarkup(project, writable, tieredMap)}`;
  }

  function render({ project, writable }) {
    const mode = getMode(project.id);
    return `<div class="nox-workbench">
      ${commandHeaderMarkup(project, writable)}
      ${budgetBlockBannerMarkup(project, writable)}
      ${writable && status?.modelConfigured === false ? '<p class="notice">AI 拆需求需要你的 DeepSeek 连接。<button type="button" data-integration-open="deepseek">连接我的 DeepSeek</button></p>' : ''}
      ${searchError ? `<p class="notice error nox-error-banner" role="alert">${esc(searchError)}</p>` : ''}
      ${mode === 'lookalikes' ? lookalikesRibbonMarkup(project, writable) : searchRibbonMarkup(project, writable)}
      ${resultsMarkup(project, writable)}
    </div>`;
  }

  function captureSearchForm(formEl, projectId) {
    if (!formEl) return getForm(projectId);
    const cur = getForm(projectId);
    const read = (name, fallback = '') => formEl.elements?.[name]?.value ?? fallback;
    const readBool = (name, fallback) => formEl.elements?.[name] ? Boolean(formEl.elements[name].checked) : fallback;
    const next = {
      platform: read('platform', cur.platform) || 'YouTube',
      keywords: read('keywords', cur.keywords),
      keywordMatch: read('keywordMatch', cur.keywordMatch) || 'any',
      excludeKeywords: read('excludeKeywords', cur.excludeKeywords),
      accurate: read('accurate', cur.accurate) || '0',
      followerCountry: read('followerCountry', cur.followerCountry) || '不限',
      followerFemalePctMin: read('followerFemalePctMin', cur.followerFemalePctMin),
      followerLanguage: read('followerLanguage', cur.followerLanguage) || '不限',
      country: read('country', cur.country) || '不限',
      gender: read('gender', cur.gender) || '不限',
      followerMin: read('followerMin', cur.followerMin),
      followerMax: read('followerMax', cur.followerMax),
      avgViewMin: read('avgViewMin', cur.avgViewMin),
      viewPerFollowersMin: read('viewPerFollowersMin', cur.viewPerFollowersMin),
      publishedWithinDays: read('publishedWithinDays', cur.publishedWithinDays) || '不限',
      youtubeLength: read('youtubeLength', cur.youtubeLength) || 'all',
      count: read('count', cur.count) || '10',
      hasEmail: readBool('hasEmail', cur.hasEmail),
      excludeOfficial: readBool('excludeOfficial', cur.excludeOfficial),
      excludeDisputed: readBool('excludeDisputed', cur.excludeDisputed),
    };
    projectForms.set(projectId, next);
    return next;
  }

  function captureLookalikeForm(formEl, projectId) {
    if (!formEl) return getLookalikeForm(projectId);
    const cur = getLookalikeForm(projectId);
    const read = (name, fallback = '') => formEl.elements?.[name]?.value ?? fallback;
    const next = {
      ...cur,
      sourceUrl: formEl.elements?.sourceUrl ? read('sourceUrl', cur.sourceUrl) : cur.sourceUrl,
      targetPlatform: read('targetPlatform', cur.targetPlatform) || 'TikTok',
      count: read('count', cur.count) || '10',
      sortField: read('sortField', cur.sortField) || 'related',
      country: read('country', cur.country) || '不限',
      language: read('language', cur.language) || '不限',
      followerMin: read('followerMin', cur.followerMin),
      followerMax: read('followerMax', cur.followerMax),
      avgViewMin: read('avgViewMin', cur.avgViewMin),
    };
    projectLookalikeForms.set(projectId, next);
    return next;
  }

  function buildSearchPayload(f, projectId, extra = {}) {
    return {
      projectId,
      platform: f.platform,
      keywords: f.keywords.trim(),
      keywordMatch: f.keywordMatch,
      excludeKeywords: f.excludeKeywords.trim(),
      accurate: f.accurate,
      followerCountry: f.followerCountry,
      followerFemalePctMin: f.followerFemalePctMin,
      followerLanguage: f.followerLanguage,
      country: f.country,
      gender: f.gender,
      followerMin: f.followerMin,
      followerMax: f.followerMax,
      avgViewMin: f.avgViewMin,
      viewPerFollowersMin: f.viewPerFollowersMin,
      publishedWithinDays: f.publishedWithinDays,
      youtubeLength: f.platform === 'YouTube' ? f.youtubeLength : 'all',
      count: Number(f.count || 10),
      hasEmail: f.hasEmail,
      excludeOfficial: f.excludeOfficial,
      excludeDisputed: f.excludeDisputed,
      ...extra,
    };
  }

  function syncSelection(projectId, items, append = false) {
    const sel = getSelection(projectId);
    if (!append) sel.clear();
    for (const item of items || []) {
      if (youtubeInputFor(item) && !item.crmMatch?.doNotContact) sel.add(item.noxId);
    }
  }

  async function runPlan(project, rejectedSamples = []) {
    if (planning || searching) return;
    const brief = getBrief(project).trim();
    if (brief.length < 6) {
      searchError = '请先填写至少 6 个字的项目需求 Brief，再让 DeepSeek 生成找人方案。';
      projectPlannerOpen.set(project.id, true);
      onRepaint();
      return;
    }
    const f = getForm(project.id);
    const g = ++generation;
    planning = true;
    searchError = '';
    projectPlannerOpen.set(project.id, true);
    onRepaint();
    try {
      const payload = {
        projectId: project.id,
        platform: f.platform,
        brief,
        ...(rejectedSamples.length ? {
          previousKeywords: f.keywords,
          previousExcludeKeywords: f.excludeKeywords,
          rejectedSamples,
        } : {}),
      };
      const result = await request('plan', payload);
      if (g !== generation) return;
      projectPlans.set(project.id, { plan: result.plan, activeLaneIndex: 0, model: result.model });
      applyPlanToForm(project.id, result.plan, 0);
      projectModes.set(project.id, 'search');
      if (rejectedSamples.length) getRejected(project.id).clear();
      toast(rejectedSamples.length ? '已按打回意见校准搜索方案（0 聚星积分）' : `已生成 ${result.plan.lanes.length} 条推荐赛道（0 聚星积分）`);
    } catch (e) {
      if (g !== generation) return;
      searchError = e.message || 'DeepSeek 生成方案失败，请稍后重试。';
    } finally {
      if (g === generation) {
        planning = false;
        onRepaint();
      }
    }
  }

  async function submitSearch(formEl, project, { preserveBaseline = false } = {}) {
    if (searching || loadingMore || !status?.connected) return;
    const f = formEl ? captureSearchForm(formEl, project.id) : getForm(project.id);
    if (!f.keywords.trim()) {
      searchError = '请填写 1–8 个内容关键词。';
      onRepaint();
      return;
    }
    const estCost = estimateActionCredits('search', { count: f.count, status });
    if (!checkBudget(project.id, estCost, '条件发现搜索')) return;

    if (!preserveBaseline) {
      projectBaselines.set(project.id, { ...f });
      projectActiveFallbacks.delete(project.id);
    }

    const g = ++generation;
    searching = true;
    searchError = '';
    onRepaint();
    try {
      const payload = buildSearchPayload(f, project.id, { pageNum: 1 });
      const result = await request('search', payload);
      recordCredits(project.id, result.credits);
      if (g !== generation) return;
      result.items = restorePaidDetails(project.id, result.items);
      projectResults.set(project.id, {
        ...result,
        mode: 'search',
        baseline: Object.freeze({ ...getBaselineForm(project.id) }),
        pageNum: result.pageNum || 1,
        lastPayload: payload,
      });
      projectTierFilters.set(project.id, 'all');
      projectDrawerId.delete(project.id);
      projectPlannerOpen.set(project.id, false);
      projectMoreOpen.set(project.id, false);
      getRejected(project.id).clear();
      syncSelection(project.id, result.items, false);
    } catch (e) {
      if (g !== generation) return;
      searchError = e.message || '聚星搜索未完成。';
    } finally {
      if (g === generation) {
        searching = false;
        onRepaint();
      }
    }
  }

  async function applyFallbackStep(project, step) {
    if (!step?.patch || searching || loadingMore) return;
    const current = getForm(project.id);
    if (!projectBaselines.has(project.id)) {
      projectBaselines.set(project.id, { ...current });
    }
    const nextForm = applyFallbackPatch(current, step.patch);
    projectForms.set(project.id, nextForm);
    projectActiveFallbacks.set(project.id, {
      step: step.step || 1,
      title: step.title,
      changeSummary: step.changeSummary || '',
    });
    if (status?.connected && nextForm.keywords.trim()) {
      await submitSearch(null, project, { preserveBaseline: true });
    } else {
      onRepaint();
      toast(`已应用 L1 降级阶梯：${step.title}`);
    }
  }

  async function loadNextPage(project) {
    const res = projectResults.get(project.id);
    if (!res || res.mode !== 'search' || !res.searchAfter || loadingMore || searching || !status?.connected) return;
    const estCost = estimateActionCredits('search', { count: res.lastPayload?.count || 10, status });
    if (!checkBudget(project.id, estCost, `加载第 ${(res.pageNum || 1) + 1} 页`)) return;

    const g = ++generation;
    loadingMore = true;
    searchError = '';
    onRepaint();
    try {
      const nextPageNum = (res.pageNum || 1) + 1;
      const payload = { ...res.lastPayload, pageNum: nextPageNum, searchAfter: res.searchAfter };
      const next = await request('search', payload);
      recordCredits(project.id, next.credits);
      if (g !== generation) return;
      const existingIds = new Set((res.items || []).map(x => x.noxId));
      const fresh = restorePaidDetails(project.id, next.items).filter(x => !existingIds.has(x.noxId));
      const merged = [...(res.items || []), ...fresh];
      projectResults.set(project.id, {
        ...res,
        items: merged,
        credits: next.credits,
        pageNum: fresh.length ? (next.pageNum || nextPageNum) : res.pageNum,
        searchAfter: fresh.length ? (next.searchAfter || null) : null,
        total: next.total ?? res.total,
      });
      syncSelection(project.id, fresh, true);
      toast(fresh.length ? `已追加第 ${nextPageNum} 页，新增 ${fresh.length} 位达人` : '当前条件已无更多达人');
    } catch (e) {
      if (g !== generation) return;
      searchError = e.message || '加载下一页失败，请稍后重试。';
    } finally {
      if (g === generation) {
        loadingMore = false;
        onRepaint();
      }
    }
  }

  async function submitLookalikes(formEl, project) {
    if (searching || loadingMore || !status?.connected) return;
    const lf = captureLookalikeForm(formEl, project.id);
    if (!lf.sourceCreatorId && !lf.sourceUrl.trim()) {
      searchError = '请粘贴标杆达人主页链接，或先在结果行点「找相似达人」。';
      onRepaint();
      return;
    }
    const estCost = estimateActionCredits('lookalikes', { count: lf.count, status });
    if (!checkBudget(project.id, estCost, '标杆找相似')) return;

    const g = ++generation;
    searching = true;
    searchError = '';
    onRepaint();
    try {
      const payload = {
        projectId: project.id,
        targetPlatform: lf.targetPlatform,
        ...(lf.sourceCreatorId ? { sourceCreatorId: lf.sourceCreatorId } : { sourceUrl: lf.sourceUrl.trim() }),
        count: Number(lf.count || 10),
        sortField: lf.sortField,
        country: lf.country,
        language: lf.language,
        followerMin: lf.followerMin,
        followerMax: lf.followerMax,
        avgViewMin: lf.avgViewMin,
      };
      const result = await request('lookalikes', payload);
      recordCredits(project.id, result.credits);
      if (g !== generation) return;
      result.items = restorePaidDetails(project.id, result.items);
      projectResults.set(project.id, {
        ...result,
        mode: 'lookalikes',
        baseline: Object.freeze({ platform: lf.targetPlatform, country: lf.country, followerMin: lf.followerMin, followerMax: lf.followerMax, avgViewMin: lf.avgViewMin }),
        sourceLabel: lf.sourceLabel || lf.sourceUrl.trim(),
      });
      projectTierFilters.set(project.id, 'all');
      projectDrawerId.delete(project.id);
      getRejected(project.id).clear();
      syncSelection(project.id, result.items, false);
    } catch (e) {
      if (g !== generation) return;
      searchError = e.message || '标杆相似查找未完成。';
    } finally {
      if (g === generation) {
        searching = false;
        onRepaint();
      }
    }
  }

  async function unlockProfile(noxId, project, { silent = false, skipBudgetCheck = false } = {}) {
    const res = projectResults.get(project.id);
    const item = res?.items?.find(x => x.noxId === noxId);
    if (!item || unlockingId || verifyingAudienceId || searching) return false;
    if (item.profileLoaded) return true;
    if (!skipBudgetCheck) {
      const estCost = estimateActionCredits('profile', { status });
      if (!checkBudget(project.id, estCost, `解锁 ${item.name} 主页`)) return false;
    }
    const g = generation;
    const operation = ++paidSequence;
    unlockOperation = operation;
    unlockingId = noxId;
    searchError = '';
    onRepaint();
    try {
      const result = await request('profile', {
        projectId: project.id,
        id: item.noxId,
        platform: item.platform,
      });
      settlePaidResult(project.id, item, result, operation, g);
      if (!silent && g === generation) toast(`已解锁 ${result.profile?.name || item.name} 的真名与主页`);
      return true;
    } catch (e) {
      if (g === generation) searchError = e.message || '解锁达人主页失败，请重试。';
      return false;
    } finally {
      if (unlockOperation === operation) {
        unlockOperation = null;
        unlockingId = '';
      }
      onRepaint();
    }
  }

  async function verifyAudience(noxId, project) {
    const res = projectResults.get(project.id);
    const item = res?.items?.find(x => x.noxId === noxId);
    if (!item || verifyingAudienceId || unlockingId || searching) return false;
    const estCost = estimateActionCredits('audience', { status });
    if (!checkBudget(project.id, estCost, `核验 ${item.name} 真实受众`)) return false;

    const g = generation;
    const operation = ++paidSequence;
    audienceOperation = operation;
    verifyingAudienceId = noxId;
    searchError = '';
    onRepaint();
    try {
      const result = await request('audience', {
        projectId: project.id,
        id: item.noxId,
        platform: item.platform,
      });
      settlePaidResult(project.id, item, result, operation, g);
      const topLabel = result.audience?.topCountryCode
        ? `Top1 ${result.audience.topCountryLabel || result.audience.topCountryCode} ${result.audience.topPct}%`
        : '受众分布已更新';
      if (g === generation) toast(`已核验 ${result.profile?.name || item.name} 受众（${topLabel}）`);
      return true;
    } catch (e) {
      if (g === generation) searchError = e.message || '受众核验失败，请稍后重试。';
      return false;
    } finally {
      if (audienceOperation === operation) {
        audienceOperation = null;
        verifyingAudienceId = '';
      }
      onRepaint();
    }
  }

  async function unlockAllProfiles(project) {
    if (bulkUnlocking || unlockingId || verifyingAudienceId || searching) return;
    const res = projectResults.get(project.id);
    const ctx = computeTierContext(project.id, res?.items || [], res?.total);
    const lockedAll = ctx.sortedItems.filter(needsProfileUnlock);
    const lockedSmart = lockedAll.filter(item => ctx.tieredMap.get(item.noxId)?.recommendUnlock !== false);
    const items = lockedSmart.length > 0 ? lockedSmart : lockedAll;
    if (!items.length) return;

    const unitCost = estimateActionCredits('profile', { status });
    if (!checkBudget(project.id, unitCost * items.length, `批量解锁 ${items.length} 位主页`)) return;

    const g = generation;
    const operation = Symbol('bulk-unlock');
    bulkOperation = operation;
    bulkUnlocking = true;
    searchError = '';
    onRepaint();
    let unlocked = 0;
    try {
      for (const item of items) {
        if (g !== generation) break;
        const ok = await unlockProfile(item.noxId, project, { silent: true, skipBudgetCheck: true });
        if (!ok) break;
        unlocked++;
      }
      if (g === generation && unlocked > 0) {
        toast(`已解锁 ${unlocked} 位高潜达人的真名与主页`);
      }
    } finally {
      if (bulkOperation === operation) {
        bulkOperation = null;
        bulkUnlocking = false;
        onRepaint();
      }
    }
  }

  async function joinCreator(noxId, project) {
    const res = projectResults.get(project.id);
    const item = res?.items?.find(x => x.noxId === noxId);
    if (!item || joiningId || item.crmMatch?.doNotContact || item.crmMatch?.inProject) return;
    joiningId = noxId;
    searchError = '';
    onRepaint();
    try {
      const sourceLabel = res?.mode === 'lookalikes' ? '聚星相似推荐' : '聚星数据库';
      if (item.crmMatch) {
        await api('link.save', {
          creator_id: item.crmMatch.id,
          project_id: project.id,
          status: '待联系',
          note: `来自${sourceLabel}（${item.platform}）`,
        });
        item.crmMatch = { ...item.crmMatch, inProject: true };
      } else {
        const saved = await api('creator.save', {
          name: item.name,
          platform: item.platform,
          handle: item.handle ? item.handle.replace(/^@/, '') : '',
          profile_url: item.profileUrl || '',
          country: item.country && item.country !== '未知地区' ? item.country : '',
          niche: item.niche || '',
          followers: formatCompact(item.followers),
          source: sourceLabel,
          note: [
            typeof item.avgViews === 'number' ? `聚星均播 ${formatNum(item.avgViews)}` : '',
            typeof item.engagementRate === 'number' ? `互动率 ${formatRate(item.engagementRate)}` : '',
            item.hasEmail === true ? '聚星标记有邮箱信号' : '',
          ].filter(Boolean).join(' · '),
          project_id: project.id,
        });
        item.crmMatch = { id: saved.id, name: item.name, doNotContact: false, inProject: true };
      }
      await refreshCRM();
      toast(`已将 ${item.name} 加入本项目`);
    } catch (e) {
      searchError = e.message || '加入项目失败，请重试。';
    } finally {
      joiningId = '';
      onRepaint();
    }
  }

  function sendItemsToScreening(targetItems, project) {
    const lines = [...new Set(targetItems.map(youtubeInputFor).filter(Boolean))];
    if (!lines.length) {
      searchError = '请先勾选至少一位已解锁主页的 YouTube 达人。';
      onRepaint();
      return;
    }
    onSendToScreening(lines.join('\n'), lines.length, project);
  }

  const findForm = (target, kind) => target?.dataset?.noxForm === kind ? target : target?.closest?.(`[data-nox-form="${kind}"]`) || null;

  function handleInput(event, project) {
    if (event.target?.dataset?.noxBrief) {
      projectBriefs.set(project.id, event.target.value);
      return true;
    }
    if (event.target?.dataset?.noxRejectReason) {
      const id = event.target.dataset.noxRejectReason;
      getRejected(project.id).set(id, event.target.value);
      return true;
    }
    const searchEl = findForm(event.target, 'search');
    if (searchEl) { captureSearchForm(searchEl, project.id); return true; }
    const lookEl = findForm(event.target, 'lookalikes');
    if (lookEl) { captureLookalikeForm(lookEl, project.id); return true; }
    return false;
  }

  function handleChange(event, project) {
    if (event.target?.dataset?.noxSelect) {
      const id = event.target.dataset.noxSelect;
      const sel = getSelection(project.id);
      if (event.target.checked) sel.add(id);
      else sel.delete(id);
      onRepaint();
      return true;
    }
    const searchEl = findForm(event.target, 'search');
    if (searchEl) {
      captureSearchForm(searchEl, project.id);
      onRepaint();
      return true;
    }
    const lookEl = findForm(event.target, 'lookalikes');
    if (lookEl) {
      captureLookalikeForm(lookEl, project.id);
      onRepaint();
      return true;
    }
    return false;
  }

  async function handleSubmit(event, project) {
    const searchEl = findForm(event.target, 'search');
    if (searchEl) {
      event.preventDefault();
      await submitSearch(searchEl, project);
      return true;
    }
    const lookEl = findForm(event.target, 'lookalikes');
    if (lookEl) {
      event.preventDefault();
      await submitLookalikes(lookEl, project);
      return true;
    }
    return false;
  }

  async function handleClick(event, project) {
    const btn = event.target?.closest?.('[data-nox-action]');
    if (!btn) return false;
    const action = btn.dataset.noxAction;
    if (action === 'refresh_status') { await refreshStatus(); return true; }
    if (action === 'pick_platform') {
      const p = btn.dataset.noxPlatform;
      if (PLATFORMS.includes(p)) {
        if (getMode(project.id) === 'lookalikes') {
          const lf = getLookalikeForm(project.id);
          projectLookalikeForms.set(project.id, { ...lf, targetPlatform: p });
        } else {
          const f = getForm(project.id);
          projectForms.set(project.id, { ...f, platform: p });
        }
        onRepaint();
      }
      return true;
    }
    if (action === 'switch_mode') {
      const mode = btn.dataset.noxMode === 'lookalikes' ? 'lookalikes' : 'search';
      projectModes.set(project.id, mode);
      searchError = '';
      onRepaint();
      return true;
    }
    if (action === 'toggle_planner') {
      projectPlannerOpen.set(project.id, !isPlannerOpen(project.id));
      onRepaint();
      return true;
    }
    if (action === 'toggle_more') {
      projectMoreOpen.set(project.id, !projectMoreOpen.get(project.id));
      onRepaint();
      return true;
    }
    if (action === 'open_drawer') {
      projectDrawerId.set(project.id, btn.dataset.noxId || '');
      onRepaint();
      return true;
    }
    if (action === 'close_drawer') {
      projectDrawerId.delete(project.id);
      onRepaint();
      return true;
    }
    if (action === 'generate_plan') {
      await runPlan(project, []);
      return true;
    }
    if (action === 'select_lane') {
      const idx = Number(btn.dataset.noxLane);
      const planState = projectPlans.get(project.id);
      if (planState?.plan?.lanes?.[idx]) {
        planState.activeLaneIndex = idx;
        applyPlanToForm(project.id, planState.plan, idx);
        onRepaint();
      }
      return true;
    }
    if (action === 'clear_seed') {
      const lf = getLookalikeForm(project.id);
      projectLookalikeForms.set(project.id, { ...lf, sourceCreatorId: '', sourceLabel: '' });
      onRepaint();
      return true;
    }
    if (action === 'seed_lookalike') {
      const item = projectResults.get(project.id)?.items?.find(x => x.noxId === btn.dataset.noxId);
      if (item) {
        const lf = getLookalikeForm(project.id);
        projectLookalikeForms.set(project.id, {
          ...lf,
          sourceCreatorId: item.noxId,
          sourceLabel: `${item.name}（${item.platform}）`,
          sourceUrl: item.profileUrl || '',
          targetPlatform: item.platform,
        });
        projectModes.set(project.id, 'lookalikes');
        projectDrawerId.delete(project.id);
        searchError = '';
        onRepaint();
        toast(`已选 ${item.name} 作为标杆，点「查找相似达人」即可扩量`);
      }
      return true;
    }
    if (action === 'toggle_reject') {
      const id = btn.dataset.noxId;
      const rej = getRejected(project.id);
      if (rej.has(id)) rej.delete(id);
      else rej.set(id, '');
      onRepaint();
      return true;
    }
    if (action === 'calibrate_plan') {
      const items = projectResults.get(project.id)?.items || [];
      const rej = getRejected(project.id);
      const samples = items.filter(x => rej.has(x.noxId)).map(x => ({
        name: x.name,
        platform: x.platform,
        niche: x.niche,
        followers: x.followers,
        avgViews: x.avgViews,
        reason: rej.get(x.noxId) || '与本次项目需求不对口',
      }));
      if (samples.length) await runPlan(project, samples);
      return true;
    }
    if (action === 'next_page') {
      await loadNextPage(project);
      return true;
    }
    if (action === 'unlock_profile') {
      await unlockProfile(btn.dataset.noxId, project);
      return true;
    }
    if (action === 'unlock_all') {
      await unlockAllProfiles(project);
      return true;
    }
    if (action === 'verify_audience') {
      await verifyAudience(btn.dataset.noxId, project);
      return true;
    }
    if (action === 'raise_budget') {
      const b = getBudget(project.id);
      b.cap = Math.round((b.cap + 20) * 100) / 100;
      b.customCap = true;
      b.blockedHint = null;
      onRepaint();
      toast(`已将本轮预算上限提高至 ${b.cap} 积分`);
      return true;
    }
    if (action === 'dismiss_budget_block') {
      const b = getBudget(project.id);
      b.blockedHint = null;
      onRepaint();
      return true;
    }
    if (action === 'set_tier_filter') {
      const t = btn.dataset.noxTier;
      if (['all', 'T1', 'T2', 'pending', 'excluded'].includes(t)) {
        projectTierFilters.set(project.id, t);
        onRepaint();
      }
      return true;
    }
    if (action === 'apply_fallback') {
      const idx = Number(btn.dataset.noxFallbackIdx);
      const res = projectResults.get(project.id);
      const steps = buildFallbackSteps(getBaselineForm(project.id), getForm(project.id), projectPlans.get(project.id)?.plan || null);
      if (steps[idx]) await applyFallbackStep(project, steps[idx]);
      else if (res) onRepaint();
      return true;
    }
    if (action === 'apply_plan_fallback') {
      const idx = Number(btn.dataset.noxStep);
      const step = projectPlans.get(project.id)?.plan?.criteriaTiers?.l1FallbackSteps?.[idx];
      if (step) await applyFallbackStep(project, step);
      return true;
    }
    if (action === 'reset_fallback') {
      const base = projectBaselines.get(project.id);
      if (base) projectForms.set(project.id, { ...base });
      projectActiveFallbacks.delete(project.id);
      onRepaint();
      toast('已恢复原始严格筛选标准');
      return true;
    }
    if (action === 'join') { await joinCreator(btn.dataset.noxId, project); return true; }
    if (action === 'screen_one') {
      const item = projectResults.get(project.id)?.items?.find(x => x.noxId === btn.dataset.noxId);
      if (item) sendItemsToScreening([item], project);
      return true;
    }
    if (action === 'toggle_all_yt') {
      const items = (projectResults.get(project.id)?.items || []).filter(item => youtubeInputFor(item));
      const sel = getSelection(project.id);
      const allSelected = items.length > 0 && items.every(item => sel.has(item.noxId));
      sel.clear();
      if (!allSelected) for (const item of items) sel.add(item.noxId);
      onRepaint();
      return true;
    }
    if (action === 'send_selected') {
      const sel = getSelection(project.id);
      const items = (projectResults.get(project.id)?.items || []).filter(item => sel.has(item.noxId));
      sendItemsToScreening(items, project);
      return true;
    }
    return false;
  }

  return { activate, leave, refreshStatus, render, handleInput, handleChange, handleSubmit, handleClick };
}
