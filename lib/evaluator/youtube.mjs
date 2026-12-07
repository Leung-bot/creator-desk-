import { CHANNEL_ID, VIDEO_ID, EvaluatorError } from './input.mjs';
import { IntegrationError } from '../integrations/contracts.mjs';

const LIST_LIMIT = 50;
const TIMEOUT_MS = 12000;
const quotaReasons = new Set(['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'userRateLimitExceeded']);
const unavailable = () => new EvaluatorError('YOUTUBE_RESPONSE', 'YouTube 返回的数据无法读取，请稍后重试。', 502);
const missingChannel = () => new EvaluatorError('CHANNEL_NOT_FOUND', '未找到可读取的 YouTube 频道。', 404);
const string = value => typeof value === 'string' ? value : '';
const integer = value => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;

export function createEvaluatorYouTube({ apiKey, fetcher = fetch, clock = () => new Date() }) {
  async function list(resource, params) {
    const url = new URL('https://www.googleapis.com/youtube/v3/' + resource);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('key', apiKey);
    let response;
    try {
      response = await fetcher(url.toString(), { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      if(error instanceof IntegrationError)throw error;
      if (['TimeoutError', 'AbortError'].includes(error?.name)) throw new EvaluatorError('YOUTUBE_TIMEOUT', 'YouTube 样本读取超时，请稍后重试。', 504);
      throw new EvaluatorError('YOUTUBE_UNAVAILABLE', '暂时无法连接 YouTube，请稍后重试。', 502);
    }
    if (response.status >= 300 && response.status < 400) throw unavailable();
    const body = await response.json().catch(() => null);
    const errors = body?.error?.errors;
    if (response.status === 429 || (Array.isArray(errors) && errors.some(error => quotaReasons.has(error?.reason)))) {
      throw new EvaluatorError('YOUTUBE_QUOTA', 'YouTube 配额不足或请求过于频繁，请稍后重试。', 429);
    }
    if (!response.ok || body?.error || !Array.isArray(body?.items) || body.items.length > LIST_LIMIT ||
        body.items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw unavailable();
    return body.items;
  }

  async function resolve(ref) {
    let filter;
    if (ref.kind === 'video') {
      const rows = await list('videos', { part: 'snippet', id: ref.value });
      const id = rows.find(row => row.id === ref.value)?.snippet?.channelId;
      if (!CHANNEL_ID.test(id)) throw missingChannel();
      filter = { id };
    } else if (ref.kind === 'channel') {
      filter = { id: ref.value };
    } else {
      filter = { forHandle: ref.value };
    }
    const [row] = await list('channels', { part: 'snippet,statistics,contentDetails,brandingSettings', ...filter });
    if (!row) throw missingChannel();
    if (!CHANNEL_ID.test(row.id) || (filter.id && filter.id !== row.id) || !string(row.snippet?.title).trim()) throw unavailable();
    return row;
  }

  function toVideo(id, row, trailerId) {
    if (!row) return { id, available: false };
    return {
      id,
      title: string(row.snippet?.title).slice(0, 200),
      publishedAt: string(row.snippet?.publishedAt) || null,
      duration: string(row.contentDetails?.duration) || null,
      views: integer(row.statistics?.viewCount),
      available: row.status?.privacyStatus === 'public',
      live: row.snippet?.liveBroadcastContent === 'live' || row.snippet?.liveBroadcastContent === 'upcoming' || !!row.liveStreamingDetails,
      trailer: id === trailerId,
    };
  }

  return {
    async read(ref) {
      const row = await resolve(ref);
      const uploadsId = row.contentDetails?.relatedPlaylists?.uploads;
      const uploads = uploadsId ? await list('playlistItems', { part: 'contentDetails', playlistId: uploadsId, maxResults: LIST_LIMIT }) : [];
      if (uploads.some(item => !VIDEO_ID.test(item.contentDetails?.videoId))) throw unavailable();
      const ids = [...new Set(uploads.map(item => item.contentDetails.videoId))];
      const records = ids.length ? await list('videos', {
        part: 'snippet,statistics,contentDetails,liveStreamingDetails,status',
        id: ids.join(','),
      }) : [];
      const byId = new Map(records.filter(item => item.snippet?.channelId === row.id).map(item => [item.id, item]));
      const trailer = row.brandingSettings?.channel?.unsubscribedTrailer;
      const officialHandle = string(row.snippet?.customUrl);
      const handle = officialHandle.startsWith('@') ? officialHandle : ref.kind === 'handle' ? '@' + ref.value : '';
      return {
        channel: {
          id: row.id,
          title: row.snippet.title.trim().slice(0, 160),
          handle,
          subscribers: row.statistics?.hiddenSubscriberCount ? null : integer(row.statistics?.subscriberCount),
        },
        videos: ids.map(id => toVideo(id, byId.get(id), trailer)),
        fetchedAt: clock().toISOString(),
      };
    },
  };
}
