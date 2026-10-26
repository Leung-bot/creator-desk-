// The hosted runtime is HTTP-only. This adapter follows the request/response
// contract verified with @noxinfluencer/cli 0.5.11; it never executes user commands.
export const NOX_ORIGIN = 'https://skill.noxinfluencer.com';
export const PLATFORMS = { YouTube: 'youtube', Instagram: 'instagram', TikTok: 'tiktok' };
const COUNTRIES = { 美国: 'US', 英国: 'GB', 加拿大: 'CA', 澳大利亚: 'AU', 德国: 'DE', 法国: 'FR', 日本: 'JP' };

export class NoxError extends Error {
  constructor(message, status = 400, code = 'INVALID_REQUEST', actionUrl = '') {
    super(message);
    this.status = status;
    this.code = code;
    this.actionUrl = actionUrl;
  }
}

export function safeExternalUrl(value, kind = 'profile') {
  if (typeof value !== 'string') return '';
  try {
    const u = new URL(value);
    const hosts = kind === 'nox'
      ? ['www.noxinfluencer.com', 'cn.noxinfluencer.com']
      : ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'www.instagram.com', 'instagram.com', 'www.tiktok.com', 'tiktok.com'];
    return u.protocol === 'https:' && !u.username && !u.password && hosts.includes(u.hostname) ? u.href : '';
  } catch { return ''; }
}

export function searchBody(input) {
  const platform = PLATFORMS[input.platform];
  if (!platform) throw new NoxError('请选择一个搜索平台。');
  if (typeof input.keywords !== 'string' || input.keywords.length > 300) throw new NoxError('请输入 300 字以内的内容关键词。');
  const keywords = input.keywords.split(/[,，、\n]+/).map(s => s.trim()).filter(Boolean);
  if (!keywords.length || keywords.length > 8) throw new NoxError('请输入 1–8 个关键词，用逗号分隔。');
  const count = Number(input.count || 5);
  if (![5, 10].includes(count)) throw new NoxError('每次可搜索 5 或 10 位达人。');
  const keywordMatch = input.keywordMatch || 'any';
  if (!['any', 'all'].includes(keywordMatch)) throw new NoxError('请选择有效的关键词匹配方式。');
  const body = { platform, keywords, keyword_match: keywordMatch, page_size: count, page_num: 1 };
  if (input.excludeKeywords) {
    if (typeof input.excludeKeywords !== 'string' || input.excludeKeywords.length > 300)
      throw new NoxError('排除词请控制在 300 字以内。');
    const excluded = input.excludeKeywords.split(/[,，、\n]+/).map(s => s.trim()).filter(Boolean);
    if (excluded.length > 8) throw new NoxError('最多可填写 8 个排除词。');
    if (excluded.length) body.exclude_keywords = excluded;
  }
  if (input.accurate && input.accurate !== '0') {
    const accurate = Number(input.accurate);
    if (![0.6, 0.8].includes(accurate)) throw new NoxError('请选择有效的语义匹配强度。');
    body.accurate = accurate;
  }
  if (input.avgViewMin !== undefined && input.avgViewMin !== '') {
    const min = Number(input.avgViewMin);
    if (!Number.isInteger(min) || min < 0 || min > 1000000000) throw new NoxError('最低均播数无效。');
    body.avg_view_min = min;
  }
  if (input.publishedWithinDays && input.publishedWithinDays !== '不限') {
    const days = Number(input.publishedWithinDays);
    if (![30, 90, 180].includes(days)) throw new NoxError('请选择有效的近期活跃范围。');
    body.published_within_days = days;
  }
  if (input.excludeOfficial === true || input.excludeOfficial === 'on') body.channel_type_infos = ['no_official'];
  if (input.country && input.country !== '不限') {
    if (!COUNTRIES[input.country]) throw new NoxError('暂不支持这个地区。');
    body.country = [COUNTRIES[input.country]];
  }
  if (input.size === '10万以下') body.follower_max = 99999;
  else if (input.size === '10万及以上') body.follower_min = 100000;
  else if (input.size && input.size !== '不限') throw new NoxError('请选择有效的粉丝量级。');
  if (input.hasEmail === true || input.hasEmail === 'on') body.has_email = true;
  return body;
}

const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = value => typeof value === 'string' ? value : '';
const credit = value => ({ used: finite(value?.used), remaining: finite(value?.remaining) });

export function normalizeCreator(row, platform) {
  const id = text(row?.id || row?.creator_id);
  if (!id) throw new NoxError('聚星返回了缺少标识的达人，请稍后重试。', 502, 'INVALID_RESPONSE');
  return {
    noxId: id, name: text(row.nickname || row.name) || '未公开名称',
    handle: text(row.handle), platform,
    followers: finite(row.followers), avgViews: finite(row.avg_views),
    engagementRate: finite(row.engagement_rate),
    country: Object.entries(COUNTRIES).find(([, code]) => code === row.country)?.[0] || text(row.country) || '未知地区',
    niche: Array.isArray(row.tags) ? row.tags.filter(x => typeof x === 'string').slice(0, 5).join(' · ') : '',
    hasEmail: typeof row.has_email === 'boolean' ? row.has_email : null,
    profileUrl: safeExternalUrl(row.profile_url || row.channel_url || row.url),
    source: 'noxinfluencer'
  };
}

export async function noxRequest(key, path, body = undefined, fetcher = fetch) {
  if (!key) throw new NoxError('聚星尚未连接，请联系管理员完成账号授权。', 503, 'NOT_CONFIGURED');
  let response, payload;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    response = await fetcher(NOX_ORIGIN + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      // Cloudflare Workers supports manual redirects, but rejects "error".
      // Manual mode prevents the bearer token from being forwarded elsewhere.
      signal: controller.signal, redirect: 'manual'
    });
    payload = response.status >= 300 && response.status < 400 ? null : await response.json();
  } catch (error) {
    // Keep credentials and upstream payloads out of logs while making a failed
    // hosted connection diagnosable by response status and error type.
    console.error('Nox request failed', {
      path,
      responseStatus: response?.status ?? null,
      errorType: error instanceof Error ? error.name : typeof error,
      errorMessage: error instanceof Error ? error.message.replaceAll(key, '[redacted]').slice(0, 250) : '',
      timedOut: controller.signal.aborted
    });
    throw new NoxError('聚星连接超时或暂时不可用，请稍后再试。', 502, 'UPSTREAM_UNAVAILABLE');
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok || payload?.success !== true) {
    const code = text(payload?.error_code) || 'UPSTREAM_ERROR';
    let message = '聚星暂未完成请求，请稍后重试或检查账号权限。';
    let status = 502;
    if (/CREDIT|QUOTA/i.test(code) || response.status === 402) { message = '聚星额度不足，请在聚星后台检查额度。'; status = 402; }
    else if (/AUTH|TOKEN|KEY/i.test(code) || response.status === 401) { message = '聚星授权已失效，请联系管理员重新连接。'; status = 401; }
    else if (/PERMISSION|FORBIDDEN|ENTITLEMENT/i.test(code) || response.status === 403) { message = '当前聚星账号没有此项权限，请在聚星后台检查套餐。'; status = 403; }
    else if (response.status === 429) { message = '操作太频繁，请稍后再试。'; status = 429; }
    throw new NoxError(message, status, code, safeExternalUrl(payload?.action?.url, 'nox'));
  }
  return payload;
}

export async function searchCreators(key, input, fetcher = fetch) {
  const result = await noxRequest(key, '/api/v1/creators/search', searchBody(input), fetcher);
  if (!Array.isArray(result.data?.items)) throw new NoxError('聚星返回格式异常，请稍后重试。', 502, 'INVALID_RESPONSE');
  return {
    items: result.data.items.map(row => normalizeCreator(row, input.platform)),
    credits: credit(result.credits), fetchedAt: new Date().toISOString()
  };
}

export async function creatorProfile(key, input, fetcher = fetch) {
  if (typeof input.id !== 'string' || !input.id || input.id.length > 500 || !PLATFORMS[input.platform])
    throw new NoxError('达人标识或平台无效。');
  const result = await noxRequest(key, `/api/v1/creators/${encodeURIComponent(input.id)}/profile`, undefined, fetcher);
  const row = result.data || {};
  return {
    profile: {
      noxId: input.id,
      name: text(row.creator_name) || '未公开名称',
      handle: text(row.channel_handle),
      profileUrl: safeExternalUrl(row.channel_url),
      avgViews: finite(row.avg_views),
      engagementRate: finite(row.engagement_rate),
      profileLoaded: true
    },
    credits: credit(result.credits)
  };
}
