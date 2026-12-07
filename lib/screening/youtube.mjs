import { ERROR_CODES, POLICY, SearchQuery, ScreeningError } from './contracts.mjs';
import { IntegrationError } from '../integrations/contracts.mjs';

const RESOURCES = new Set(['channels', 'playlistItems', 'videos', 'search']);
const QUOTA_REASONS = new Set(['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded']);
const integer = value => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
const channelId = value => typeof value === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(value);
const videoId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/.test(value);
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const invalidResponse = () => new ScreeningError(ERROR_CODES.YOUTUBE_RESPONSE, 'YouTube 数据服务返回了无效数据。', 502);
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
      if(error instanceof IntegrationError)throw error;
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
    if (resource === 'search') {
      if (body.items.length > POLICY.youtubeListLimit || body.items.some(row =>
        row.id?.kind !== 'youtube#video' || !videoId(row.id?.videoId) || !channelId(row.snippet?.channelId)
        || typeof row.snippet?.title !== 'string' || !timestamp(row.snippet?.publishedAt))) throw invalidResponse();
      return body.items;
    }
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
  // One page only. The controller must reserve the task search budget before calling.
  async function searchChannels(querySpec) {
    const checked = SearchQuery.safeParse(querySpec);
    if (!checked.success) throw new ScreeningError(ERROR_CODES.YOUTUBE_INVALID_SEARCH_QUERY, 'YouTube 检索条件无效，请核对搜索词、语言、地区和时间范围。', 400);
    const query = checked.data, now = clock();
    const since = now instanceof Date ? new Date(now.getTime() - query.publishedDays * 86400000) : new Date(NaN);
    if (!Number.isFinite(since.getTime()) || since.getUTCFullYear() < 0 || since.getUTCFullYear() > 9999) {
      throw new ScreeningError(ERROR_CODES.YOUTUBE_INVALID_SEARCH_QUERY, '检索时间配置无效。', 400);
    }
    const rows = await get('search', {
      part:'snippet', type:'video', maxResults:POLICY.youtubeListLimit, order:'relevance', q:query.q,
      ...(query.relevanceLanguage ? {relevanceLanguage:query.relevanceLanguage} : {}),
      ...(query.regionCode ? {regionCode:query.regionCode} : {}),
      publishedAfter:since.toISOString(),
    });
    const seen = new Set(), items = [];
    for (const row of rows) {
      const id = row.snippet.channelId;
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({channelId:id,matchedVideoId:row.id.videoId,matchedTitle:row.snippet.title,publishedAt:row.snippet.publishedAt,query:{...query}});
    }
    return {items,returnedVideos:rows.length};
  }
  async function getChannelsSummary(channelIds) {
    if (!Array.isArray(channelIds) || channelIds.length > POLICY.youtubeListLimit
      || Array.from(channelIds).some(id => typeof id !== 'string' || !channelId(id.trim()))) {
      throw new ScreeningError(ERROR_CODES.YOUTUBE_INVALID_CHANNEL_IDS, `请提供不超过 ${POLICY.youtubeListLimit} 个有效的 YouTube 频道 ID。`, 400);
    }
    const ids = [...new Set(channelIds.map(id => id.trim()))];
    if (!ids.length) return [];
    const rows = await get('channels', {part:'snippet,statistics,contentDetails',id:ids.join(',')});
    const requested = new Set(ids), found = new Map();
    for (const row of rows) {
      if (!channelId(row.id) || !requested.has(row.id) || found.has(row.id) || typeof row.snippet?.title !== 'string'
        || (row.snippet.customUrl !== undefined && typeof row.snippet.customUrl !== 'string')) throw invalidResponse();
      found.set(row.id, {
        id:row.id,title:row.snippet.title,handle:row.snippet.customUrl || '',
        declaredCountry:typeof row.snippet.country === 'string' && row.snippet.country.trim() ? row.snippet.country : null,
        subscribers:row.statistics?.hiddenSubscriberCount ? null : integer(row.statistics?.subscriberCount),
        uploadsId:typeof row.contentDetails?.relatedPlaylists?.uploads === 'string' && row.contentDetails.relatedPlaylists.uploads.trim() ? row.contentDetails.relatedPlaylists.uploads : null,
      });
    }
    // Missing channels remain absent; never fabricate a zero-subscriber placeholder.
    return ids.filter(id => found.has(id)).map(id => found.get(id));
  }
  return { resolve, uploads, read, searchChannels, getChannelsSummary, get requests() { return requests; } };
}
