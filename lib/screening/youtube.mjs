import { ERROR_CODES, POLICY, ScreeningError } from './contracts.mjs';

const RESOURCES = new Set(['channels', 'playlistItems', 'videos']);
const QUOTA_REASONS = new Set(['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded']);
const integer = value => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
function validateCount(count) {
  if (!Number.isInteger(count) || count < 1 || count > POLICY.expandedVideos) {
    throw new ScreeningError(ERROR_CODES.YOUTUBE_INVALID_COUNT, `视频数量必须是 1 到 ${POLICY.expandedVideos} 的整数。`, 400);
  }
}

export function createYouTube({ apiKey = '', fetcher = fetch, clock = () => new Date() } = {}) {
  let requests = 0;
  async function get(resource, params) {
    if (!apiKey) throw new ScreeningError(ERROR_CODES.YOUTUBE_NOT_CONFIGURED, '尚未配置 YouTube 数据服务。', 503);
    if (!RESOURCES.has(resource)) throw new ScreeningError(ERROR_CODES.YOUTUBE_RESPONSE, 'YouTube 数据请求无效。', 502);
    const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('key', apiKey);
    let response;
    try {
      requests++;
      response = await fetcher(url.toString(), { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(POLICY.youtubeTimeoutMs) });
    } catch (error) {
      if (['TimeoutError','AbortError'].includes(error?.name)) {
        throw new ScreeningError(ERROR_CODES.YOUTUBE_TIMEOUT, 'YouTube 资料读取超时，请稍后手动重试。', 504);
      }
      throw new ScreeningError(ERROR_CODES.YOUTUBE_UNAVAILABLE, '暂时无法连接 YouTube 数据服务，请稍后重试。', 502);
    }
    if (response.status >= 300 && response.status < 400) {
      throw new ScreeningError(ERROR_CODES.YOUTUBE_REDIRECT, 'YouTube 数据服务返回了不允许的跳转。', 502);
    }
    const body = await response.json().catch(() => null);
    if (response.status === 429 || (Array.isArray(body?.error?.errors) && body.error.errors.some(error => QUOTA_REASONS.has(error?.reason)))) {
      throw new ScreeningError(ERROR_CODES.YOUTUBE_QUOTA, 'YouTube 数据服务配额已用尽或请求过于频繁，请稍后重试。', 429);
    }
    if (!response.ok || body?.error || !Array.isArray(body?.items) || body.items.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new ScreeningError(ERROR_CODES.YOUTUBE_RESPONSE, 'YouTube 数据服务返回了无效数据。', 502);
    }
    const hasId = value => typeof value === 'string' && value.trim().length > 0;
    if (body.items.some(row => resource === 'playlistItems'
      ? !hasId(row.contentDetails?.videoId)
      : !hasId(row.id))) {
      throw new ScreeningError(ERROR_CODES.YOUTUBE_RESPONSE, 'YouTube 数据服务返回了无效数据。', 502);
    }
    return body.items;
  }
  const notFound = () => new ScreeningError(ERROR_CODES.CHANNEL_NOT_FOUND, '未找到对应的 YouTube 频道。', 404);
  async function resolve(ref) {
    if (!ref || !['video','channel','handle'].includes(ref.kind) || typeof ref.value !== 'string' || !ref.value.trim()) {
      throw new ScreeningError(ERROR_CODES.YOUTUBE_INVALID_REFERENCE, 'YouTube 频道引用无效。', 400);
    }
    const value = ref.value.trim();
    let filter;
    if (ref?.kind === 'video') {
      const rows = await get('videos', { part: 'snippet', id: value });
      const channelId = rows[0]?.snippet?.channelId;
      if (!channelId) throw notFound();
      filter = { id: channelId };
    } else if (ref?.kind === 'channel') filter = { id: value };
    else if (ref?.kind === 'handle') filter = { forHandle: value };
    else throw new ScreeningError(ERROR_CODES.YOUTUBE_INVALID_REFERENCE, 'YouTube 频道引用无效。', 400);
    const rows = await get('channels', { part: 'snippet,statistics,contentDetails', ...filter });
    const raw = rows[0];
    if (!raw) throw notFound();
    const snippet = raw.snippet || {};
    const description = String(snippet.description || '');
    return {
      id: raw.id, title: String(snippet.title || ''), handle: snippet.customUrl || '',
      description: description.slice(0, 5000), descriptionTruncated: description.length > 5000,
      declaredCountry: snippet.country || null,
      subscribers: raw.statistics?.hiddenSubscriberCount ? null : integer(raw.statistics?.subscriberCount),
      uploadsId: raw.contentDetails?.relatedPlaylists?.uploads || null,
    };
  }
  async function uploads(channel, count = POLICY.initialVideos) {
    validateCount(count);
    if (!channel.uploadsId) return [];
    const playlist = await get('playlistItems', { part: 'contentDetails', playlistId: channel.uploadsId, maxResults: count });
    const ids = [...new Set(playlist.map(row => row.contentDetails?.videoId).filter(id => typeof id === 'string' && id.length > 0))];
    if (!ids.length) return [];
    const rows = await get('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(',') });
    return rows.filter(raw => raw.snippet?.channelId === channel.id).map(raw => {
      const description = String(raw.snippet.description || '');
      return {
        id: raw.id, title: String(raw.snippet.title || ''), description: description.slice(0, 3000),
        descriptionTruncated: description.length > 3000, publishedAt: raw.snippet.publishedAt || null,
        duration: raw.contentDetails?.duration || null, views: integer(raw.statistics?.viewCount),
        likes: integer(raw.statistics?.likeCount), comments: integer(raw.statistics?.commentCount),
      };
    }).sort((a, b) => {
      const aTime = Date.parse(a.publishedAt), bTime = Date.parse(b.publishedAt);
      return (Number.isFinite(bTime) ? bTime : -Infinity) - (Number.isFinite(aTime) ? aTime : -Infinity) || 0;
    });
  }
  async function read(ref, count = POLICY.initialVideos) {
    validateCount(count);
    const channel = await resolve(ref);
    const videos = await uploads(channel, count);
    return { channel, videos, fetchedAt: clock().toISOString() };
  }
  return { resolve, uploads, read, get requests() { return requests; } };
}
