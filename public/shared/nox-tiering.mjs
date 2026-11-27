const COUNTRY_LABEL_TO_CODE = {
  美国: 'US', 英国: 'GB', 加拿大: 'CA', 澳大利亚: 'AU', 德国: 'DE', 法国: 'FR', 日本: 'JP',
  韩国: 'KR', 新加坡: 'SG', 马来西亚: 'MY', 泰国: 'TH', 印尼: 'ID', 菲律宾: 'PH', 巴西: 'BR', 墨西哥: 'MX',
  西班牙: 'ES', 意大利: 'IT', 荷兰: 'NL', 波兰: 'PL', 比利时: 'BE', 奥地利: 'AT', 瑞典: 'SE', 丹麦: 'DK',
};

const STOP_TOKENS = new Set([
  'the', 'and', 'for', 'with', 'how', 'tips', 'diy', 'best', 'new', 'top', 'video', 'videos',
  'tutorial', 'tutorials', 'review', 'reviews', 'ideas', 'guide', 'daily', 'channel', 'creator',
]);

export const DEFAULT_PROBE_BUDGET = 15;

export function splitTerms(raw) {
  if (Array.isArray(raw)) return raw.map(s => String(s || '').trim()).filter(Boolean);
  if (typeof raw !== 'string') return [];
  return raw.split(/[,，、\n]+/).map(s => s.trim()).filter(Boolean);
}

function compactNum(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '未知';
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(Math.round(n));
}

function parsePositiveNum(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function resolveCountry(labelOrCode) {
  if (!labelOrCode || labelOrCode === '不限') return '';
  if (COUNTRY_LABEL_TO_CODE[labelOrCode]) return COUNTRY_LABEL_TO_CODE[labelOrCode];
  const upper = String(labelOrCode).trim().toUpperCase();
  return upper === 'UK' ? 'GB' : upper;
}

function normalizeBlob(item) {
  return [
    item?.niche || '',
    item?.bio || '',
    item?.name && item.name !== '未公开名称' ? item.name : '',
    item?.handle || '',
  ].join(' ').toLowerCase();
}

function termMatchesBlob(term, blob) {
  const clean = term.trim().toLowerCase();
  if (!clean || !blob) return false;
  if (/^[a-z0-9]+$/.test(clean) && clean.length <= 4) {
    return new RegExp(`(^|[^a-z0-9])${clean}([^a-z0-9]|$)`, 'i').test(blob);
  }
  return blob.includes(clean);
}

function extractKeywordTokens(keywordsRaw) {
  const phrases = splitTerms(keywordsRaw);
  const tokens = new Set();
  for (const p of phrases) {
    const lower = p.toLowerCase();
    tokens.add(lower);
    for (const part of lower.split(/[\s/+_-]+/)) {
      if (part.length >= 3 && !STOP_TOKENS.has(part)) tokens.add(part);
    }
  }
  return { phrases, tokens: [...tokens] };
}

export function evaluateCreatorTier(item, baselineForm = {}) {
  const misses = [];
  const missing = [];
  const metricKnown = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const blob = normalizeBlob(item);
  const tags = typeof item?.niche === 'string'
    ? item.niche.split(/\s*[·,]\s*/).map(s => s.trim()).filter(Boolean)
    : [];

  // L0 redlines (non-negotiable)
  if (item?.crmMatch?.doNotContact) {
    misses.push({ field: 'dnc', label: '团队黑名单（不再联系）', severity: 'l0' });
  }
  const excludedTerms = splitTerms(baselineForm.excludeKeywords);
  for (const ex of excludedTerms) {
    if (termMatchesBlob(ex, blob)) {
      misses.push({ field: 'excludeKeywords', label: `命中排除词：${ex}`, severity: 'l0' });
      break;
    }
  }

  // L1 negotiable thresholds compared against original strict baseline
  const fMin = parsePositiveNum(baselineForm.followerMin);
  const fMax = parsePositiveNum(baselineForm.followerMax);
  const avgMin = parsePositiveNum(baselineForm.avgViewMin);
  const vfMin = parsePositiveNum(baselineForm.viewPerFollowersMin);
  const femaleMin = parsePositiveNum(baselineForm.followerFemalePctMin);

  const followersKnown = metricKnown(item?.followers), viewsKnown = metricKnown(item?.avgViews);
  if ((fMin !== null || fMax !== null) && !followersKnown) missing.push({ field: 'followers', label: '缺少粉丝数，待核实' });
  if (avgMin !== null && !viewsKnown) missing.push({ field: 'avgViews', label: '缺少均播量，待核实' });
  if (fMin !== null && followersKnown && item.followers < fMin) {
    misses.push({ field: 'followerMin', label: `粉丝 ${compactNum(item.followers)} < 原门槛 ${compactNum(fMin)}`, severity: 'l1' });
  }
  if (fMax !== null && followersKnown && item.followers > fMax) {
    misses.push({ field: 'followerMax', label: `粉丝 ${compactNum(item.followers)} > 原上限 ${compactNum(fMax)}`, severity: 'l1' });
  }
  if (avgMin !== null && viewsKnown && item.avgViews < avgMin) {
    misses.push({ field: 'avgViewMin', label: `均播 ${compactNum(item.avgViews)} < 原门槛 ${compactNum(avgMin)}`, severity: 'l1' });
  }
  if (vfMin !== null) {
    if (!viewsKnown || !followersKnown || item.followers === 0) missing.push({ field: 'viewPerFollowersMin', label: '缺少可计算的均播/粉丝比，待核实' });
    else {
      const vf = item.avgViews / item.followers;
      if (vf < vfMin) misses.push({ field: 'viewPerFollowersMin', label: `V/F ${vf.toFixed(2)}x < 原门槛 ${vfMin}x`, severity: 'l1' });
    }
  }

  const targetCreatorCode = resolveCountry(baselineForm.country);
  const creatorCode = typeof item?.countryCode === 'string' ? item.countryCode.trim().toUpperCase() : '';
  if (targetCreatorCode) {
    if (!/^[A-Z]{2}$/.test(creatorCode)) missing.push({ field: 'country', label: '缺少创作者所在国，待核实' });
    else if (creatorCode !== targetCreatorCode) misses.push({ field: 'country', label: `所在国 ${item.country || creatorCode} ≠ ${baselineForm.country}`, severity: 'l1' });
  }

  if (baselineForm.hasEmail === true) {
    if (typeof item?.hasEmail !== 'boolean') missing.push({ field: 'hasEmail', label: '缺少公开邮箱信号，待核实' });
    else if (item.hasEmail === false) misses.push({ field: 'hasEmail', label: '暂无公开邮箱信号', severity: 'l1' });
  }

  // Verified audience checks (if user explicitly ran /api/nox/audience)
  const aud = item?.audience;
  let audienceTopMatch = false;
  const targetAudCode = resolveCountry(baselineForm.followerCountry);
  if (targetAudCode) {
    const regionsKnown = Array.isArray(aud?.regions) && aud.regions.length > 0 && aud.regions.every(r => typeof r?.code === 'string' && metricKnown(r.pct) && r.pct <= 100);
    if (!regionsKnown) missing.push({ field: 'followerCountry', label: '缺少受众地区分布，待核实' });
    else {
      const idx = aud.regions.findIndex(r => r.code === targetAudCode);
      const entry = idx >= 0 ? aud.regions[idx] : null;
      if (idx === 0 && entry && entry.pct >= 40) {
        audienceTopMatch = true;
      } else {
        const pctText = entry ? `${entry.pct}%` : '0%';
        const topText = aud.topCountryCode ? `Top1 ${aud.topCountryLabel || aud.topCountryCode} ${aud.topPct}%` : '无分布';
        misses.push({
          field: 'followerCountry',
          label: `目标受众 ${baselineForm.followerCountry} 仅 ${pctText}（${topText}）`,
          severity: 'l1',
        });
      }
    }
  }
  if (femaleMin !== null) {
    if (!metricKnown(aud?.femalePct) || aud.femalePct > 100) missing.push({ field: 'followerFemalePctMin', label: '缺少女性受众占比，待核实' });
    else if (aud.femalePct < femaleMin) misses.push({ field: 'followerFemalePctMin', label: `女性受众 ${aud.femalePct}% < ${femaleMin}%`, severity: 'l1' });
  }

  // Free tag relevance pre-screen (prevents burning unlock/audience credits on fuzzy off-topic matches)
  const { phrases, tokens } = extractKeywordTokens(baselineForm.keywords);
  const matchedTags = [];
  let tagHit = phrases.length === 0;
  let tagMiss = false;
  const hasContent = tags.length > 0 || typeof item?.bio === 'string' && item.bio.trim().length > 0;
  if (phrases.length > 0 && !hasContent) missing.push({ field: 'tags', label: '缺少内容标签或简介，待核实' });
  if (phrases.length > 0 && hasContent) {
    for (const tag of tags) {
      const lowerTag = tag.toLowerCase();
      if (tokens.some(tok => lowerTag.includes(tok) || (lowerTag.length >= 3 && tok.includes(lowerTag)))) {
        matchedTags.push(tag);
      }
    }
    const blobMatches = tokens.some(tok => termMatchesBlob(tok, blob));
    tagHit = matchedTags.length > 0 || blobMatches;
    if (!tagHit) {
      tagMiss = true;
      misses.push({ field: 'tags', label: '标签未命中关键词（防泛化误召）', severity: 'l1' });
    }
  }

  const hasL0 = misses.some(m => m.severity === 'l0');
  let tier = 'T1';
  let tierLabel = 'T1 严格达标';
  let recommendUnlock = true;
  if (hasL0) {
    tier = 'excluded';
    tierLabel = 'L0 排除';
    recommendUnlock = false;
  } else if (misses.length >= 2) {
    tier = 'excluded';
    tierLabel = '偏差较多';
    recommendUnlock = false;
  } else if (missing.length) {
    tier = 'pending';
    tierLabel = '待核实';
    recommendUnlock = !tagMiss;
  } else if (misses.length === 1) {
    tier = 'T2';
    tierLabel = 'T2 仅差 1 项';
    recommendUnlock = !tagMiss;
  }

  // L2 bonus score for ranking within each tier
  let l2Score = 0;
  if (tagHit && tags.length > 0) l2Score += 30;
  if (audienceTopMatch) l2Score += 25;
  if (typeof item?.avgViews === 'number' && typeof item?.followers === 'number' && item.followers > 0) {
    const vf = item.avgViews / item.followers;
    if (vf >= 0.5) l2Score += 20;
    else if (vf >= 0.25) l2Score += 10;
  }
  const erPct = typeof item?.engagementRate === 'number'
    ? (item.engagementRate <= 1 ? item.engagementRate * 100 : item.engagementRate)
    : null;
  if (erPct !== null && erPct >= 3) l2Score += 15;
  if (item?.hasEmail === true) l2Score += 10;

  return {
    tier,
    tierLabel,
    misses,
    missing,
    tagHit,
    tagMiss,
    matchedTags,
    audienceTopMatch,
    l2Score,
    recommendUnlock,
  };
}

export function sortTieredItems(items, tieredMap) {
  const rank = { T1: 0, T2: 1, pending: 2, excluded: 3 };
  return [...items].sort((a, b) => {
    const ta = tieredMap.get(a.noxId) || { tier: 'T2', l2Score: 0 };
    const tb = tieredMap.get(b.noxId) || { tier: 'T2', l2Score: 0 };
    return (rank[ta.tier] ?? 3) - (rank[tb.tier] ?? 3) || (tb.l2Score - ta.l2Score);
  });
}

export function applyFallbackPatch(form, patch = {}) {
  const next = { ...form };
  for (const [k, v] of Object.entries(patch || {})) {
    if (k in next) next[k] = v;
  }
  return next;
}

function patchHasEffect(currentForm, patch) {
  if (!patch || typeof patch !== 'object') return false;
  return Object.entries(patch).some(([k, v]) => k in currentForm && String(currentForm[k] ?? '') !== String(v ?? ''));
}

export function buildFallbackSteps(baselineForm = {}, currentForm = {}, plan = null) {
  const steps = [];
  const seenKeys = new Set();
  const pushStep = step => {
    if (!step?.patch || !patchHasEffect(currentForm, step.patch)) return;
    const sig = JSON.stringify(Object.entries(step.patch).sort());
    if (seenKeys.has(sig)) return;
    seenKeys.add(sig);
    steps.push({
      step: steps.length + 1,
      title: step.title,
      changeSummary: step.changeSummary || '',
      rationale: step.rationale || '',
      patch: step.patch,
      source: step.source || 'rule',
    });
  };

  // 1. Always prioritize YouTube hasEmail pitfall first when active
  if (currentForm.platform === 'YouTube' && currentForm.hasEmail === true) {
    pushStep({
      title: '关闭 YouTube「有邮箱」前置（强烈建议）',
      changeSummary: '有邮箱：开 → 关（解锁后再核邮箱）',
      rationale: '聚星漏标大量欧美 YouTube 频道 About/Linktree 邮箱，开启前置会直接隐藏 ~90% 真实频道。',
      patch: { hasEmail: false },
      source: 'guard',
    });
  }

  // 2. Project-specific AI L1 fallback steps
  const aiSteps = Array.isArray(plan?.criteriaTiers?.l1FallbackSteps) ? plan.criteriaTiers.l1FallbackSteps : [];
  for (const s of aiSteps) {
    pushStep({ ...s, source: 'ai' });
  }

  // 3. Built-in rule-based L1 fallbacks (works even without AI plan)
  if (currentForm.accurate === '0.8') {
    pushStep({
      title: '语义匹配 0.8 严格 → 0.6 精准',
      changeSummary: '语义强度：0.8 → 0.6',
      rationale: '0.8 仅匹配极少核心标签，降至 0.6 可显著放大同垂类召回，列表仍会用免费标签做 T1/T2 预筛。',
      patch: { accurate: '0.6' },
    });
  }

  const fMin = parsePositiveNum(currentForm.followerMin);
  if (fMin !== null && fMin >= 10000) {
    const nextMin = Math.max(3000, Math.round((fMin * 0.5) / 1000) * 1000);
    pushStep({
      title: `粉丝下限放宽至 ${compactNum(nextMin)}`,
      changeSummary: `粉丝下限：${compactNum(fMin)} → ${compactNum(nextMin)}`,
      rationale: '优先保留内容相关性与受众市场，中腰部高互动达人仍按原始门槛标记为 T2 供挑选。',
      patch: { followerMin: String(nextMin) },
    });
  }

  if (currentForm.publishedWithinDays === '30') {
    pushStep({
      title: '活跃窗口 30 天 → 90 天',
      changeSummary: '近期活跃：近 30 天 → 近 90 天',
      rationale: '部分垂类教学/测评博主更新频次偏低，放宽到 90 天常能翻倍出人。',
      patch: { publishedWithinDays: '90' },
    });
  }

  if (currentForm.country && currentForm.country !== '不限' && currentForm.followerCountry && currentForm.followerCountry !== '不限') {
    pushStep({
      title: '放开创作者所在国硬锁（保留目标受众国）',
      changeSummary: `创作者所在国：${currentForm.country} → 不限（保留受众国 ${currentForm.followerCountry}）`,
      rationale: '同时锁死达人所在国与跨国受众国往往交集枯竭，先保受众市场再看人选更高效。',
      patch: { country: '不限' },
    });
  }

  if (currentForm.followerLanguage && currentForm.followerLanguage !== '不限') {
    pushStep({
      title: '解除受众语言限制',
      changeSummary: `受众语言：${currentForm.followerLanguage} → 不限`,
      rationale: '部分欧洲英语博主频道元数据未标语言，解除语言硬锁可减少误漏。',
      patch: { followerLanguage: '不限' },
    });
  }

  if (splitTerms(currentForm.excludeKeywords).length >= 4) {
    pushStep({
      title: '清空过多排除词（防误杀多才艺博主）',
      changeSummary: '排除词：清空（改由列表免费标签预筛）',
      rationale: '聚星按账号历史 80+ 标签做排除，排除词过多易误杀同时涉猎其他手工的真目标达人。',
      patch: { excludeKeywords: '' },
    });
  }

  return steps.slice(0, 4);
}

export function diagnosePoolHealth({ items = [], total = null, tieredMap, form = {}, activeFallback = null, budgetSpent = 0, budgetCap = DEFAULT_PROBE_BUDGET }) {
  let t1Count = 0;
  let t2Count = 0;
  let pendingCount = 0;
  let excludedCount = 0;
  let offTopicCount = 0;
  let recommendedUnlockCount = 0;

  for (const item of items) {
    const t = tieredMap.get(item.noxId);
    if (!t) continue;
    if (t.tier === 'T1') t1Count++;
    else if (t.tier === 'T2') t2Count++;
    else if (t.tier === 'pending') pendingCount++;
    else excludedCount++;
    if (t.tagMiss) offTopicCount++;
    if (t.recommendUnlock && !item.profileUrl && !item.handle && !item.profileLoaded) {
      recommendedUnlockCount++;
    }
  }

  const bottlenecks = [];
  if (form.platform === 'YouTube' && form.hasEmail === true) {
    bottlenecks.push('YouTube 开启了「有邮箱」前置，聚星会漏掉约 90% 欧美频道。');
  }
  if (form.country && form.country !== '不限' && form.followerCountry && form.followerCountry !== '不限' && form.country !== form.followerCountry) {
    bottlenecks.push(`同时锁定创作者所在国（${form.country}）与跨国受众（${form.followerCountry}），交集天然偏窄。`);
  }
  if (offTopicCount > 0) {
    bottlenecks.push(`本页有 ${offTopicCount} 位达人标签未直接命中关键词，已自动降级以防误烧解锁积分。`);
  }
  if (typeof total === 'number' && total > 0 && total < 20) {
    bottlenecks.push(`当前条件总匹配池仅约 ${total} 位，继续翻页收益极低。`);
  }

  let status = 'healthy';
  let headline = `匹配池健康：T1 严格达标 ${t1Count} 位，T2 仅差 1 项 ${t2Count} 位`;
  if (items.length === 0 || (t1Count === 0 && t2Count === 0 && pendingCount === 0)) {
    status = 'exhausted';
    headline = items.length === 0
      ? '池子已见底（0 结果）— 停止硬撞，建议一键应用下方 L1 降级阶梯或切「标杆找相似」'
      : `严格达标 0 位（本页 ${items.length} 位均命中排除或明显偏差）— 建议早停调整条件`;
  } else if ((typeof total === 'number' && total < 20) || t1Count < 3 || offTopicCount >= Math.ceil(items.length * 0.5)) {
    status = 'narrow';
    headline = pendingCount > 0
      ? `已核实 T1 ${t1Count} 位 / T2 ${t2Count} 位，另有 ${pendingCount} 位待核实—先补齐资料，再判断是否放宽条件或继续翻页`
      : `池子偏窄（T1 仅 ${t1Count} 位 / T2 ${t2Count} 位）— 建议先看 T2 备选或用 L1 阶梯放宽，勿盲目翻页`;
  }

  const budgetReached = budgetCap > 0 && budgetSpent >= budgetCap;
  return {
    status,
    headline,
    t1Count,
    t2Count,
    pendingCount,
    excludedCount,
    offTopicCount,
    recommendedUnlockCount,
    bottlenecks,
    shouldEarlyStop: status !== 'healthy' || budgetReached,
    budgetReached,
    activeFallback,
  };
}

export function estimateActionCredits(action, { count = 10, status = null } = {}) {
  const n = Math.max(1, Number(count || 10));
  if (action === 'search') {
    const unit = typeof status?.searchPrice === 'number' && status.searchPrice > 0 && status.searchPrice <= 0.3
      ? status.searchPrice
      : 0.15;
    return Math.round(n * unit * 100) / 100;
  }
  if (action === 'lookalikes') {
    const unit = typeof status?.lookalikesPrice === 'number' && status.lookalikesPrice > 0 && status.lookalikesPrice <= 0.3
      ? status.lookalikesPrice
      : 0.15;
    return Math.round(n * unit * 100) / 100;
  }
  if (action === 'profile') {
    return typeof status?.profilePrice === 'number' && status.profilePrice > 0 ? status.profilePrice : 0.4;
  }
  if (action === 'audience') {
    return typeof status?.audiencePrice === 'number' && status.audiencePrice > 0 ? status.audiencePrice : 0.6;
  }
  return 0;
}
