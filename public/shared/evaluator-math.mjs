export const SAMPLE_SIZE = 10;
export const QUOTE_CURRENCIES = ['USD', 'CNY', 'EUR', 'GBP', 'CAD', 'AUD'];

export function parseDurationSeconds(duration) {
  if (typeof duration !== 'string' || duration.endsWith('T')) return null;
  const parts = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(duration);
  if (!parts || !parts.slice(1).some(part => part !== undefined)) return null;
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = parts;
  const total = Number(days) * 86400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  return Number.isFinite(total) ? total : null;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

const availableViews = value => Number.isSafeInteger(value) && value >= 0;
const amount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : -1;

const filterLabels = {
  unavailable: '视频当前不可读取或不是公开上传',
  live: '直播、待播或直播回放',
  short_duration: '时长不超过 3 分钟',
  missing_duration: '时长缺失',
  missing_date: '发布日期缺失',
  missing_views: '播放量缺失',
};

function filterReason(video, mode) {
  if (video.available === false) return 'unavailable';
  if (video.live) return 'live';
  if (video.durationSeconds === null || video.durationSeconds <= 0) return 'missing_duration';
  if (mode === 'long' && video.durationSeconds <= 180) return 'short_duration';
  if (timestamp(video.publishedAt) === -1) return 'missing_date';
  if (!availableViews(video.views)) return 'missing_views';
  return null;
}

export function evaluate(snapshot, options = {}) {
  const mode = options.mode === 'all' ? 'all' : 'long';
  const videos = snapshot.videos.map(video => ({
    ...video, durationSeconds: parseDurationSeconds(video.duration),
  })).sort((a, b) => timestamp(b.publishedAt) - timestamp(a.publishedAt));
  const eligible = [];
  const filtered = [];
  for (const video of videos) {
    const reason = filterReason(video, mode);
    if (reason) filtered.push({ video, reason, label: filterLabels[reason] });
    else eligible.push(video);
  }

  const excluded = new Set(options.excludedVideoIds ?? []);
  const picked = eligible.slice(0, SAMPLE_SIZE).map(video => ({ ...video, included: !excluded.has(video.id) }));
  const sortedViews = picked.filter(video => video.included).map(video => video.views).sort((a, b) => a - b);
  const sampleCount = sortedViews.length;
  const meanViews = sampleCount ? sortedViews.reduce((sum, views) => sum + views, 0) / sampleCount : null;
  const medianViews = percentile(sortedViews, 0.5);
  const p25Views = percentile(sortedViews, 0.25);
  const quote = amount(options.quoteAmount);
  const targetCpm = amount(options.targetCpm);
  const hasPositiveMedian = medianViews > 0;
  const estimatedCpm = hasPositiveMedian && quote !== null ? quote / medianViews * 1000 : null;
  const maxQuote = hasPositiveMedian && targetCpm !== null ? medianViews / 1000 * targetCpm : null;
  const reviewReasons = [];
  if (eligible.length < SAMPLE_SIZE) reviewReasons.push({ code: 'sample_shortfall', message: '扫描了 ' + videos.length + ' 条上传，其中 ' + eligible.length + ' 条符合当前口径。' });
  if (sampleCount < picked.length) reviewReasons.push({ code: 'manual_exclusions', message: '手动调整后，本次按 ' + sampleCount + ' 条视频计算。' });
  const incomplete = filtered.filter(row => row.reason.startsWith('missing_')).length;
  if (incomplete) reviewReasons.push({ code: 'missing_data', message: incomplete + ' 条上传缺少播放量、时长或发布日期，已在明细标出。' });
  if (sampleCount && !hasPositiveMedian) reviewReasons.push({ code: 'zero_median', message: '中位播放为 0，暂无法按此样本估算 CPM。' });

  return {
    mode,
    scannedCount: videos.length,
    eligibleCount: eligible.length,
    sampleCount,
    samples: picked.map(video => ({ ...video, outlier: hasPositiveMedian && video.views >= medianViews * 2 })),
    filtered,
    meanViews,
    medianViews,
    p25Views,
    estimatedCpm,
    maxQuote,
    quotePremium: quote !== null && maxQuote > 0 ? (quote - maxQuote) / maxQuote : null,
    reviewReasons,
  };
}
