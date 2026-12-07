import { logOperationalError } from './error-log.mjs';
import { IntegrationError } from './integrations/contracts.mjs';

// The hosted runtime is HTTP-only. This adapter follows the request/response
// contract verified with @noxinfluencer/cli 0.5.12; it never executes user commands.
export const NOX_ORIGIN = 'https://skill.noxinfluencer.com';
export const PLATFORMS = { YouTube: 'youtube', Instagram: 'instagram', TikTok: 'tiktok' };
export const COUNTRIES = {
  美国: 'US', 英国: 'GB', 加拿大: 'CA', 澳大利亚: 'AU', 德国: 'DE', 法国: 'FR', 日本: 'JP',
  韩国: 'KR', 新加坡: 'SG', 马来西亚: 'MY', 泰国: 'TH', 印尼: 'ID', 菲律宾: 'PH', 巴西: 'BR', 墨西哥: 'MX',
  西班牙: 'ES', 意大利: 'IT', 荷兰: 'NL', 波兰: 'PL', 比利时: 'BE', 奥地利: 'AT', 瑞典: 'SE', 丹麦: 'DK',
};
export const COUNTRY_BY_CODE = Object.fromEntries(Object.entries(COUNTRIES).map(([label, code]) => [code, label]));
export const LANGUAGES = {
  英语: 'en', 德语: 'de', 西班牙语: 'es', 法语: 'fr', 日语: 'ja', 韩语: 'ko',
  中文: 'zh', 葡萄牙语: 'pt', 意大利语: 'it', 荷兰语: 'nl', 泰语: 'th', 印尼语: 'id', 越南语: 'vi',
};
export const LANGUAGE_BY_CODE = Object.fromEntries(Object.entries(LANGUAGES).map(([label, code]) => [code, label]));
export const LOOKALIKE_SORT_FIELDS = Object.freeze([
  'related', 'last10VideoAvgViews', 'followers', 'lastActiveTime', 'estExposure',
]);

export class NoxError extends Error {
  constructor(message, status = 400, code = 'INVALID_REQUEST', actionUrl = '') {
    super(message);
    this.name = 'NoxError';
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

export function resolveCountryCode(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed === '不限') return '';
  if (COUNTRIES[trimmed]) return COUNTRIES[trimmed];
  const upper = trimmed.toUpperCase() === 'UK' ? 'GB' : trimmed.toUpperCase();
  return COUNTRY_BY_CODE[upper] ? upper : '';
}

export function resolveLanguageCode(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed === '不限') return '';
  if (LANGUAGES[trimmed]) return LANGUAGES[trimmed];
  const lower = trimmed.toLowerCase();
  return LANGUAGE_BY_CODE[lower] ? lower : '';
}

function parseOptionalInt(value, label, max = 1_000_000_000, min = 0) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new NoxError(`${label}无效。`);
  return n;
}

function parseOptionalFloat(value, label, min = 0, max = 100) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= min || n > max) throw new NoxError(`${label}无效。`);
  return Math.round(n * 1000) / 1000;
}

function parseGender(value) {
  if (value === undefined || value === null || value === '' || value === '不限') return '';
  const s = String(value).trim().toLowerCase();
  if (s === 'female' || s === '女') return 'female';
  if (s === 'male' || s === '男') return 'male';
  throw new NoxError('请选择有效的达人性别。');
}

function parseSearchAfter(value, pageNum) {
  if (value === undefined || value === null) return null;
  if (pageNum < 2) throw new NoxError('翻页游标仅支持第 2 页及以后使用。');
  if (!Array.isArray(value) || value.length < 1 || value.length > 4) throw new NoxError('翻页游标无效。');
  for (const item of value) {
    const validNum = typeof item === 'number' && Number.isFinite(item);
    const validStr = typeof item === 'string' && item.length > 0 && item.length <= 200;
    if (!validNum && !validStr) throw new NoxError('翻页游标无效。');
  }
  return value;
}

export function searchBody(input = {}) {
  const platform = PLATFORMS[input.platform];
  if (!platform) throw new NoxError('请选择一个搜索平台。');
  if (typeof input.keywords !== 'string' || input.keywords.length > 300) throw new NoxError('请输入 300 字以内的内容关键词。');
  const keywords = input.keywords.split(/[,，、\n]+/).map(s => s.trim()).filter(Boolean);
  if (!keywords.length || keywords.length > 8) throw new NoxError('请输入 1–8 个关键词，用逗号分隔。');
  const count = Number(input.count || 10);
  if (![5, 10, 20].includes(count)) throw new NoxError('每次可搜索 5、10 或 20 位达人。');
  const pageNum = parseOptionalInt(input.pageNum, '页码', 10, 1) ?? 1;
  const searchAfter = parseSearchAfter(input.searchAfter, pageNum);
  const keywordMatch = input.keywordMatch || 'any';
  if (!['any', 'all'].includes(keywordMatch)) throw new NoxError('请选择有效的关键词匹配方式。');
  const body = { platform, keywords, keyword_match: keywordMatch, page_size: count, page_num: pageNum };
  if (searchAfter) body.search_after = searchAfter;
  if (input.excludeKeywords) {
    if (typeof input.excludeKeywords !== 'string' || input.excludeKeywords.length > 300) {
      throw new NoxError('排除词请控制在 300 字以内。');
    }
    const excluded = input.excludeKeywords.split(/[,，、\n]+/).map(s => s.trim()).filter(Boolean);
    if (excluded.length > 8) throw new NoxError('最多可填写 8 个排除词。');
    if (excluded.length) body.exclude_keywords = excluded;
  }
  if (input.accurate && input.accurate !== '0') {
    const accurate = Number(input.accurate);
    if (![0.6, 0.8].includes(accurate)) throw new NoxError('请选择有效的语义匹配强度。');
    body.accurate = accurate;
  }
  const avgViewMin = parseOptionalInt(input.avgViewMin, '最低均播数');
  if (avgViewMin !== null) body.avg_view_min = avgViewMin;
  const vfMin = parseOptionalFloat(input.viewPerFollowersMin, '最低均播/粉丝比', 0, 100);
  if (vfMin !== null) body.view_per_followers_min = vfMin;
  if (input.publishedWithinDays && input.publishedWithinDays !== '不限') {
    const days = Number(input.publishedWithinDays);
    if (![30, 90, 180].includes(days)) throw new NoxError('请选择有效的近期活跃范围。');
    body.published_within_days = days;
  }
  if (input.excludeOfficial === true || input.excludeOfficial === 'on') body.channel_type_infos = ['no_official'];
  if (input.excludeDisputed === true || input.excludeDisputed === 'on') body.exclude_disputed = true;
  if (input.country && input.country !== '不限') {
    const code = resolveCountryCode(input.country);
    if (!code) throw new NoxError('暂不支持这个地区。');
    body.country = [code];
  }
  if (input.followerCountry && input.followerCountry !== '不限') {
    const code = resolveCountryCode(input.followerCountry);
    if (!code) throw new NoxError('暂不支持这个受众地区。');
    body.follower_countries = [code];
  }
  const femaleMin = parseOptionalInt(input.followerFemalePctMin, '女性受众下限', 100, 1);
  if (femaleMin !== null) body.follower_female_pct_min = femaleMin;
  if (input.followerLanguage && input.followerLanguage !== '不限') {
    const code = resolveLanguageCode(input.followerLanguage);
    if (!code) throw new NoxError('暂不支持这个受众语言。');
    body.follower_language = [code];
  }
  if (input.language && input.language !== '不限') {
    const code = resolveLanguageCode(input.language);
    if (!code) throw new NoxError('暂不支持这个创作者语言。');
    body.language = [code];
  }
  const gender = parseGender(input.gender);
  if (gender) body.gender = gender;
  const followerMin = parseOptionalInt(input.followerMin, '粉丝下限');
  const followerMax = parseOptionalInt(input.followerMax, '粉丝上限');
  if (followerMin !== null && followerMax !== null && followerMin > followerMax) throw new NoxError('粉丝上限不能低于下限。');
  if (followerMin !== null) body.follower_min = followerMin;
  if (followerMax !== null) body.follower_max = followerMax;
  if (followerMin === null && followerMax === null) {
    if (input.size === '10万以下') body.follower_max = 99999;
    else if (input.size === '10万及以上') body.follower_min = 100000;
    else if (input.size && input.size !== '不限') throw new NoxError('请选择有效的粉丝量级。');
  }
  if (input.hasEmail === true || input.hasEmail === 'on') body.has_email = true;
  if (platform === 'youtube' && input.youtubeLength && input.youtubeLength !== 'all' && input.youtubeLength !== '不限') {
    if (input.youtubeLength === 'long') {
      body.video_type = 2;
      body.primary_video_length_type = 'long';
    } else if (input.youtubeLength === 'short') {
      body.video_type = 1;
      body.primary_video_length_type = 'short';
    } else {
      throw new NoxError('请选择有效的 YouTube 内容形式。');
    }
  }
  return body;
}

export function lookalikesBody(input = {}) {
  const targetPlatform = PLATFORMS[input.targetPlatform];
  if (!targetPlatform) throw new NoxError('请选择目标平台。');
  const sourceCreatorId = typeof input.sourceCreatorId === 'string' ? input.sourceCreatorId.trim() : '';
  const rawUrl = typeof input.sourceUrl === 'string' ? input.sourceUrl.trim() : '';
  if (Boolean(sourceCreatorId) === Boolean(rawUrl)) {
    throw new NoxError('请提供一位标杆达人的主页链接或标识。');
  }
  const body = { target_platform: targetPlatform };
  if (sourceCreatorId) {
    if (sourceCreatorId.length > 500) throw new NoxError('标杆达人标识无效。');
    body.source_creator_id = sourceCreatorId;
  } else {
    const safeUrl = safeExternalUrl(rawUrl, 'profile');
    if (!safeUrl) throw new NoxError('请输入完整的 YouTube、Instagram 或 TikTok 标杆达人主页链接（https://）。');
    body.url = safeUrl;
  }
  const count = Number(input.count || 10);
  if (![5, 10, 20].includes(count)) throw new NoxError('每次可查找 5、10 或 20 位相似达人。');
  body.page_size = count;
  body.page_num = parseOptionalInt(input.pageNum, '页码', 5, 1) ?? 1;
  if (input.country && input.country !== '不限') {
    const code = resolveCountryCode(input.country);
    if (!code) throw new NoxError('暂不支持这个地区。');
    body.country = [code];
  }
  if (input.language && input.language !== '不限') {
    const code = resolveLanguageCode(input.language);
    if (!code) throw new NoxError('暂不支持这个语言。');
    body.language = [code];
  }
  const followerMin = parseOptionalInt(input.followerMin, '粉丝下限');
  const followerMax = parseOptionalInt(input.followerMax, '粉丝上限');
  if (followerMin !== null && followerMax !== null && followerMin > followerMax) throw new NoxError('粉丝上限不能低于下限。');
  if (followerMin !== null) body.follower_min = followerMin;
  if (followerMax !== null) body.follower_max = followerMax;
  const avgViewMin = parseOptionalInt(input.avgViewMin, '最低均播数');
  if (avgViewMin !== null) body.avg_view_min = avgViewMin;
  const sortField = input.sortField || 'related';
  if (!LOOKALIKE_SORT_FIELDS.includes(sortField)) throw new NoxError('请选择有效的排序方式。');
  body.sort_field = sortField;
  return body;
}

const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = value => typeof value === 'string' ? value : '';
const credit = value => ({ used: finite(value?.used), remaining: finite(value?.remaining) });

export function normalizeCreator(row, platform) {
  const id = text(row?.id || row?.creator_id);
  if (!id) throw new NoxError('聚星返回了缺少标识的达人，请稍后重试。', 502, 'INVALID_RESPONSE');
  const rawCountry = text(row.country).toUpperCase();
  const normalizedCode = rawCountry === 'UK' ? 'GB' : rawCountry;
  return {
    noxId: id,
    name: text(row.nickname || row.name || row.creator_name) || '未公开名称',
    handle: text(row.handle || row.channel_handle),
    platform,
    followers: finite(row.followers),
    avgViews: finite(row.avg_views),
    engagementRate: finite(row.engagement_rate),
    country: COUNTRY_BY_CODE[normalizedCode] || text(row.country) || '未知地区',
    countryCode: normalizedCode || '',
    niche: Array.isArray(row.tags) ? row.tags.filter(x => typeof x === 'string').slice(0, 5).join(' · ') : '',
    hasEmail: typeof row.has_email === 'boolean' ? row.has_email : null,
    profileUrl: safeExternalUrl(row.profile_url || row.channel_url || row.url),
    source: 'noxinfluencer',
  };
}

export async function noxRequest(key, path, body = undefined, fetcher = fetch, operation = '') {
  if (!key) throw new NoxError('聚星尚未连接，请在“我的 API”连接聚星。', 503, 'NOT_CONFIGURED');
  let response, payload = null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) };
    try {
      response = await fetcher(NOX_ORIGIN + path, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
        // Manual redirects prevent the bearer token from being forwarded elsewhere.
        signal: controller.signal,
        redirect: 'manual',
      });
    } catch (error) {
      if (error instanceof IntegrationError) throw error;
      if (['TimeoutError', 'AbortError'].includes(error?.name)) throw new NoxError('聚星连接超时，请稍后重试。', 504, 'TIMEOUT');
      logOperationalError({ scope: 'nox_http', operation: operation || (body ? 'search' : 'status'), status: response?.status || 502, errorCode: 'UPSTREAM_UNAVAILABLE' }, error);
      throw new NoxError('聚星连接超时或暂时不可用，请稍后再试。', 502, 'UPSTREAM_UNAVAILABLE');
    }
    if (!(response.status >= 300 && response.status < 400)) {
      try {
        payload = await response.json();
      } catch (error) {
        if (error instanceof IntegrationError) throw error;
        if (['TimeoutError', 'AbortError'].includes(error?.name)) throw new NoxError('聚星连接超时，请稍后重试。', 504, 'TIMEOUT');
        if (response.ok) {
          logOperationalError({ scope: 'nox_http', operation: operation || (body ? 'search' : 'status'), status: 502, errorCode: 'INVALID_RESPONSE' }, error);
          throw new NoxError('聚星返回格式异常，请稍后重试。', 502, 'INVALID_RESPONSE');
        }
        payload = null;
      }
    }
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok || payload?.success !== true) {
    const upstreamCode = text(payload?.error_code);
    const code = /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(upstreamCode) && !upstreamCode.includes(key) ? upstreamCode : 'UPSTREAM_ERROR';
    let message = '聚星暂未完成请求，请稍后重试或检查账号权限。';
    let status = 502;
    if (/CREDIT|QUOTA/i.test(code) || response.status === 402) { message = '聚星额度不足，请在聚星后台检查额度。'; status = 402; }
    else if (/AUTH|TOKEN|KEY/i.test(code) || response.status === 401) { message = '聚星授权已失效，请在“我的 API”检查或替换个人连接。'; status = 401; }
    else if (/PERMISSION|FORBIDDEN|ENTITLEMENT/i.test(code) || response.status === 403) { message = '当前聚星账号没有此项权限，请在聚星后台检查套餐。'; status = 403; }
    else if (response.status === 429) { message = '操作太频繁，请稍后再试。'; status = 429; }
    const actionUrl = safeExternalUrl(payload?.action?.url, 'nox');
    throw new NoxError(message, status, code, [key, encodeURIComponent(key)].some(secret=>actionUrl.includes(secret)) ? '' : actionUrl);
  }
  return payload;
}

export const NOX_CAPABILITIES = Object.freeze({
  search: true,
  lookalikes: true,
  plan: true,
  profile: true,
  audience: true,
  email: false,
});

export async function noxStatus(key, fetcher = fetch) {
  if (!key) {
    return {
      connected: false,
      code: 'NOT_CONFIGURED',
      capabilities: { ...NOX_CAPABILITIES },
      checkedAt: new Date().toISOString(),
    };
  }
  const [quota, pricing] = await Promise.all([
    noxRequest(key, '/api/v1/quota', undefined, fetcher, 'status'),
    noxRequest(key, '/api/v1/pricing/tools', undefined, fetcher, 'status'),
  ]);
  const prices = Array.isArray(pricing.data?.items) ? pricing.data.items : [];
  const priceOf = (...names) => {
    const found = prices.find(p => names.includes(p?.action) || names.includes(p?.tool));
    return finite(found?.unit_credit ?? found?.credit);
  };
  return {
    connected: true,
    remaining: finite(quota.data?.remaining_credit ?? quota.data?.remaining),
    used: finite(quota.data?.used_credit ?? quota.data?.used),
    total: finite(quota.data?.total_credit ?? quota.data?.total),
    searchPrice: priceOf('discover_creators', 'creator_search'),
    lookalikesPrice: priceOf('creator_lookalikes', 'find_lookalikes', 'lookalikes'),
    profilePrice: priceOf('creator_profile', 'get_creator_profile'),
    audiencePrice: priceOf('creator_audience', 'get_creator_audience', 'audience_detail'),
    capabilities: { ...NOX_CAPABILITIES },
    checkedAt: new Date().toISOString(),
  };
}

export async function searchCreators(key, input, fetcher = fetch) {
  const body = searchBody(input);
  const result = await noxRequest(key, '/api/v1/creators/search', body, fetcher, 'search');
  if (!Array.isArray(result.data?.items)) throw new NoxError('聚星返回格式异常，请稍后重试。', 502, 'INVALID_RESPONSE');
  const cursor = Array.isArray(result.data?.search_after) && result.data.search_after.length ? result.data.search_after : null;
  return {
    items: result.data.items.map(row => normalizeCreator(row, input.platform)),
    credits: credit(result.credits),
    pageNum: body.page_num,
    searchAfter: cursor,
    total: finite(result.data?.total_size ?? result.data?.total),
    fetchedAt: new Date().toISOString(),
  };
}

export async function findLookalikes(key, input, fetcher = fetch) {
  const body = lookalikesBody(input);
  const result = await noxRequest(key, '/api/v1/creators/lookalikes', body, fetcher, 'lookalikes');
  const rawItems = Array.isArray(result.data?.items) ? result.data.items : Array.isArray(result.data?.creators) ? result.data.creators : null;
  if (!rawItems) throw new NoxError('聚星返回格式异常，请稍后重试。', 502, 'INVALID_RESPONSE');
  return {
    items: rawItems.map(row => normalizeCreator(row, input.targetPlatform)),
    credits: credit(result.credits),
    pageNum: body.page_num,
    total: finite(result.data?.total_size ?? result.data?.total),
    fetchedAt: new Date().toISOString(),
  };
}

function fallbackProfileUrl(platform, handle) {
  const clean = text(handle).trim().replace(/^@/, '');
  if (!clean || /[\s/?#]/.test(clean)) return '';
  if (platform === 'YouTube') return safeExternalUrl(`https://www.youtube.com/@${clean}`);
  if (platform === 'Instagram') return safeExternalUrl(`https://www.instagram.com/${clean}/`);
  if (platform === 'TikTok') return safeExternalUrl(`https://www.tiktok.com/@${clean}`);
  return '';
}

export async function creatorProfile(key, input, fetcher = fetch) {
  if (typeof input.id !== 'string' || !input.id || input.id.length > 500 || !PLATFORMS[input.platform]) {
    throw new NoxError('达人标识或平台无效。');
  }
  const result = await noxRequest(key, `/api/v1/creators/${encodeURIComponent(input.id)}/profile`, undefined, fetcher, 'profile');
  const row = result.data || {};
  const handle = text(row.channel_handle || row.handle || row.username).replace(/^@/, '');
  const rawCountry = text(row.country).toUpperCase();
  const normalizedCode = rawCountry === 'UK' ? 'GB' : rawCountry;
  const profileUrl = safeExternalUrl(row.channel_url || row.profile_url || row.url) || fallbackProfileUrl(input.platform, handle);
  const bio = text(row.description || row.bio || row.signature).trim().slice(0, 240);
  return {
    profile: {
      noxId: input.id,
      name: text(row.creator_name || row.nickname || row.name) || (handle ? `@${handle}` : '未公开名称'),
      handle,
      platform: input.platform,
      profileUrl,
      followers: finite(row.followers ?? row.subscribers),
      avgViews: finite(row.avg_views),
      engagementRate: finite(row.engagement_rate),
      country: COUNTRY_BY_CODE[normalizedCode] || text(row.country) || '',
      countryCode: normalizedCode || '',
      bio,
      profileLoaded: true,
    },
    credits: credit(result.credits),
  };
}

function toPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  const pct = n > 1.0001 ? n : n * 100;
  return Math.round(pct * 10) / 10;
}

function normalizeAudienceRegions(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .map(item => {
      if (!item || typeof item !== 'object') return null;
      const rawCode = text(item.country_code || item.country || item.region || item.code || item.key || item.name).trim().toUpperCase();
      const code = rawCode === 'UK' ? 'GB' : rawCode;
      const pct = toPct(item.value ?? item.ratio ?? item.rate ?? item.share ?? item.percentage ?? item.percent);
      if (!code || pct === null) return null;
      return { code, label: COUNTRY_BY_CODE[code] || code, pct };
    })
    .filter(Boolean)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 6);
}

function extractGenderPct(raw, target) {
  const list = Array.isArray(raw) ? raw : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const key = text(item.key || item.gender || item.name || item.label).trim().toLowerCase();
    if (key === target || key === target[0]) return toPct(item.value ?? item.ratio ?? item.rate ?? item.percent);
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return toPct(raw[target] ?? raw[target.toUpperCase()]);
  }
  return null;
}

export async function creatorAudience(key, input, fetcher = fetch) {
  if (typeof input.id !== 'string' || !input.id || input.id.length > 500 || !PLATFORMS[input.platform]) {
    throw new NoxError('达人标识或平台无效。');
  }
  const result = await noxRequest(key, `/api/v1/creators/${encodeURIComponent(input.id)}/audience/detail`, undefined, fetcher, 'audience');
  const row = result.data || {};
  const handle = text(row.channel_handle || row.handle || row.username).replace(/^@/, '');
  const rawCountry = text(row.country).toUpperCase();
  const normalizedCode = rawCountry === 'UK' ? 'GB' : rawCountry;
  const profileUrl = safeExternalUrl(row.channel_url || row.profile_url || row.url) || fallbackProfileUrl(input.platform, handle);
  const regions = normalizeAudienceRegions(row.regions || row.countries || row.audience_countries);
  const top = regions[0] || null;
  const femalePct = extractGenderPct(row.genders, 'female');
  const malePct = extractGenderPct(row.genders, 'male');
  const languages = (Array.isArray(row.languages) ? row.languages : [])
    .map(item => {
      if (!item || typeof item !== 'object') return null;
      const code = text(item.key || item.code || item.language || item.name).trim().toLowerCase();
      const pct = toPct(item.value ?? item.ratio ?? item.rate ?? item.percent);
      if (!code || pct === null) return null;
      return { code, label: LANGUAGE_BY_CODE[code] || code, pct };
    })
    .filter(Boolean)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 3);
  return {
    profile: {
      noxId: input.id,
      name: text(row.creator_name || row.nickname || row.name) || (handle ? `@${handle}` : '未公开名称'),
      handle,
      platform: input.platform,
      profileUrl,
      followers: finite(row.followers ?? row.subscribers),
      avgViews: finite(row.avg_views),
      engagementRate: finite(row.engagement_rate),
      country: COUNTRY_BY_CODE[normalizedCode] || text(row.country) || '',
      countryCode: normalizedCode || '',
      profileLoaded: true,
    },
    audience: {
      regions,
      topCountryCode: top?.code || '',
      topCountryLabel: top?.label || '',
      topPct: top?.pct ?? null,
      femalePct,
      malePct,
      languages,
      verifiedAt: new Date().toISOString(),
    },
    credits: credit(result.credits),
  };
}
