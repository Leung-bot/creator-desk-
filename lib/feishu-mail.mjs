import { CrmError } from './crm.mjs';
import { GmailError, addresses, htmlToText, unbase64 } from './gmail.mjs';

export const FEISHU_READ_SCOPES = [
  'offline_access',
  'contact:user.email:readonly',
  'mail:user_mailbox.message:readonly',
  'mail:user_mailbox.message.subject:read',
  'mail:user_mailbox.message.body:read',
  'mail:user_mailbox.message.address:read',
];
export const FEISHU_SEND_SCOPE = 'mail:user_mailbox.message:send';

const TOKEN_INVALID_CODES = new Set([20003, 20004, 20026, 20037, 20038, 20064, 99991663, 99991664, 99991668, 99991669, 99991677]);
const PERMISSION_CODES = new Set([99991672, 99991679]);
const CONFIG_CODES = new Set([20001, 20002, 10003, 10014]);

export function feishuEndpoints(domain = 'feishu') {
  if (String(domain || '').toLowerCase() === 'lark') {
    return {
      authorize: 'https://accounts.larksuite.com/open-apis/authen/v1/authorize',
      api: 'https://open.larksuite.com',
      webmail: 'https://mail.larksuite.com',
    };
  }
  return {
    authorize: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize',
    api: 'https://open.feishu.cn',
    webmail: 'https://mail.feishu.cn',
  };
}

async function discardBody(response) {
  try { await response.body?.cancel(); } catch { /* cleanup cannot change a known provider outcome */ }
}

async function readBytes(response, max) {
  const reader = response.body?.getReader();
  if (!reader) throw new GmailError('飞书邮箱返回了空响应，请稍后重试。');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new GmailError('邮件或附件过大，请在飞书邮箱中打开。', 413, 'message_too_large'); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  } catch (e) {
    if (e instanceof CrmError) throw e;
    throw new GmailError('飞书邮箱响应读取失败，请稍后重试。');
  }
}

async function readJson(response, max = 6_000_000) {
  const bytes = await readBytes(response, max);
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new GmailError('飞书邮箱响应暂时无法解析，请稍后重试。'); }
}

function isSafeDownloadUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')) return false;
    return true;
  } catch { return false; }
}

export class FeishuMail {
  constructor(config, fetcher = fetch) {
    this.config = config;
    this.fetch = fetcher;
    this.endpoints = feishuEndpoints(config.domain);
  }
  async token(fields) {
    let response;
    try {
      response = await this.fetch(this.endpoints.api + '/open-apis/authen/v2/oauth/token', {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ client_id: this.config.clientId, client_secret: this.config.clientSecret, ...fields }),
        signal: AbortSignal.timeout(15000),
      });
    } catch { throw new GmailError('无法连接飞书开放平台，请稍后重试。', 502, 'network_error'); }
    if (response.status >= 300 && response.status < 400) { await discardBody(response); throw new GmailError('飞书开放平台返回了意外跳转，请稍后重试。', 502, 'provider_redirect', response.status); }
    if (response.status === 429 || response.status >= 500) {
      await discardBody(response);
      throw new GmailError(response.status === 429 ? '飞书接口请求较多，请稍后再试。' : '飞书服务暂时不可用，请稍后重试。', response.status === 429 ? 429 : 502, response.status === 429 ? 'rate_limited' : 'provider_error', response.status);
    }
    const result = await readJson(response, 50000);
    const code = Number(result.code ?? 0);
    if (!response.ok || (code !== 0 && result.code !== undefined) || !result.access_token) {
      if (TOKEN_INVALID_CODES.has(code) || result.error === 'invalid_grant' || response.status === 401) {
        throw new GmailError('飞书邮箱授权已失效，请重新连接邮箱。', 401, 'reauthorize', response.status);
      }
      if (CONFIG_CODES.has(code) || ['invalid_client', 'unauthorized_client'].includes(result.error)) {
        throw new GmailError('飞书应用配置不正确，请联系管理员检查 App ID 与 App Secret。', 503, 'provider_configuration', response.status);
      }
      throw new GmailError('飞书暂时无法完成授权请求，请稍后重试。', 502, 'provider_error', response.status);
    }
    return result;
  }
  async request(token, path, { method = 'GET', body, maxBytes, signal = AbortSignal.timeout(15000) } = {}) {
    if (path.includes('..') || !/^\/open-apis\/(authen\/v1\/user_info|mail\/v1\/user_mailboxes\/me\/(messages(?:\/[A-Za-z0-9_%+=.-]+(?:\/attachments\/download_url)?)?|messages\/send))(?:\?.*)?$/.test(path)) {
      throw new CrmError('飞书邮箱接口无效。');
    }
    let response;
    try {
      response = await this.fetch(this.endpoints.api + path, {
        method,
        redirect: 'manual',
        headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch {
      throw new GmailError(method === 'POST' ? '发送结果暂时无法确认，请先到飞书邮箱已发送中核对，勿重复发送。' : '无法连接飞书邮箱，请稍后重试。', 502, method === 'POST' ? 'send_unknown' : 'network_error');
    }
    if (!response.ok) {
      await discardBody(response);
      if (response.status >= 300 && response.status < 400) throw new GmailError(method === 'POST' ? '发送结果暂时无法确认，请先到飞书邮箱已发送中核对。' : '飞书邮箱返回了意外跳转，请稍后重试。', 502, method === 'POST' ? 'send_unknown' : 'provider_redirect', response.status);
      if (response.status === 401) throw new GmailError('飞书邮箱授权已失效，请重新连接。', 401, 'reauthorize', 401);
      if (response.status === 403) throw new GmailError('飞书未允许这项操作，请检查应用邮箱权限及版本发布状态。', 403, 'provider_forbidden', 403);
      if (response.status === 429) throw new GmailError('飞书邮箱请求较多，请稍后再试。', 429, 'rate_limited', 429);
      throw new GmailError(method === 'POST' && response.status >= 500 ? '发送结果暂时无法确认，请先到飞书邮箱已发送中核对。' : '飞书邮箱暂时无法完成操作，请稍后重试。', 502, method === 'POST' && response.status >= 500 ? 'send_unknown' : 'provider_error', response.status);
    }
    let result;
    try { result = await readJson(response, maxBytes); }
    catch (error) { if (method === 'POST') throw new GmailError('发送结果暂时无法确认，请先到飞书邮箱核对。', 502, 'send_unknown'); throw error; }
    const code = Number(result.code ?? 0);
    if (code !== 0) {
      if (TOKEN_INVALID_CODES.has(code)) throw new GmailError('飞书邮箱授权已失效，请重新连接。', 401, 'reauthorize', 401);
      if (PERMISSION_CODES.has(code)) throw new GmailError('飞书应用缺少所需邮箱权限，请联系管理员在飞书开发者后台开通并发布版本。', 403, 'provider_forbidden', 403);
      if (method === 'POST') throw new GmailError('飞书邮箱发送失败，请检查权限或收件人后重试。', 502, 'send_failed', 502);
      throw new GmailError('飞书邮箱暂时无法完成操作，请稍后重试。', 502, 'provider_error', 502);
    }
    return result.data ?? {};
  }
  async profile(token) {
    const data = await this.request(token, '/open-apis/authen/v1/user_info');
    return { emailAddress: String(data.enterprise_email || data.email || '').toLowerCase() };
  }
  async list(token, folderId = 'INBOX', pageToken = '') {
    const params = new URLSearchParams({ page_size: '20', folder_id: folderId, ...(pageToken ? { page_token: pageToken } : {}) });
    const data = await this.request(token, '/open-apis/mail/v1/user_mailboxes/me/messages?' + params);
    const items = Array.isArray(data.items) ? data.items.map(item => typeof item === 'string' ? item : item?.message_id).filter(Boolean) : [];
    return { items, hasMore: Boolean(data.has_more), nextPageToken: data.has_more && data.page_token ? String(data.page_token) : '' };
  }
  async message(token, messageId) {
    const data = await this.request(token, '/open-apis/mail/v1/user_mailboxes/me/messages/' + encodeURIComponent(messageId));
    return data;
  }
  async send(token, raw) {
    const data = await this.request(token, '/open-apis/mail/v1/user_mailboxes/me/messages/send', { method: 'POST', body: { raw } });
    return { id: String(data.message_id || ''), threadId: String(data.thread_id || '') };
  }
  async attachment(token, messageId, attachmentId, maxBytes = 8_000_000) {
    const data = await this.request(token, `/open-apis/mail/v1/user_mailboxes/me/messages/${encodeURIComponent(messageId)}/attachments/download_url?` + new URLSearchParams({ attachment_ids: attachmentId }));
    const entry = (data.download_urls || []).find(item => item.attachment_id === attachmentId && item.download_url);
    if (!entry || !isSafeDownloadUrl(entry.download_url)) throw new GmailError('附件下载链接不可用，请在飞书邮箱中打开。', 502, 'provider_error');
    let response;
    try { response = await this.fetch(entry.download_url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000) }); }
    catch { throw new GmailError('无法下载附件，请在飞书邮箱中打开。', 502, 'network_error'); }
    if (!response.ok) { await discardBody(response); throw new GmailError('附件无法下载，请在飞书邮箱中打开。', 502, 'provider_error', response.status); }
    return { bytes: await readBytes(response, maxBytes) };
  }
  async revoke() { return false; }
}

function extractAddresses(value) {
  if (!value) return [];
  if (typeof value === 'string') return addresses(value);
  const list = Array.isArray(value) ? value : [value];
  const found = [];
  for (const item of list) {
    if (typeof item === 'string') found.push(...addresses(item));
    else if (item && typeof item === 'object') found.push(...addresses(String(item.mail_address || item.email || '')));
  }
  return [...new Set(found)];
}

export function decodeFeishuBody(value) {
  if (typeof value !== 'string' || !value) return '';
  if (value.length >= 4 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(value) && value.length % 4 !== 1) {
    try {
      const bytes = unbase64(value);
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (decoded && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(decoded)) return decoded;
    } catch { /* fall back to literal UTF-8 text */ }
  }
  return value;
}

export function parseFeishuMessage(rawData, mailboxEmail, folderId = '') {
  const outer = rawData && typeof rawData === 'object' ? rawData : {};
  const msg = outer.message && typeof outer.message === 'object' ? { ...outer, ...outer.message } : outer;
  const providerId = String(msg.message_id || outer.message_id || msg.id || '');
  const rawDate = Number(msg.internal_date ?? outer.internal_date);
  const millis = Number.isFinite(rawDate) && rawDate > 0 ? (rawDate < 1e12 ? rawDate * 1000 : rawDate) : NaN;
  const validDate = Number.isFinite(millis) && millis > 0 && millis < Date.now() + 300000;
  if (!providerId || !validDate) throw new GmailError('飞书邮件标识或时间无效。');
  const from = extractAddresses(msg.head_from || msg.from);
  const to = extractAddresses(msg.to);
  const cc = extractAddresses(msg.cc);
  const bcc = extractAddresses(msg.bcc);
  const plainRaw = decodeFeishuBody(String(msg.body_plain_text || '').slice(0, 400000));
  const htmlRaw = plainRaw ? '' : decodeFeishuBody(String(msg.body_html || '').slice(0, 400000));
  const body = (plainRaw || htmlToText(htmlRaw)).trim();
  const truncated = String(msg.body_plain_text || '').length > 400000 || String(msg.body_html || '').length > 400000 || body.length > 100000;
  const effectiveFolder = String(msg.folder_id || outer.folder_id || folderId || '').toUpperCase();
  const kind = effectiveFolder === 'SENT' || from.includes(mailboxEmail.toLowerCase()) ? 'outbound' : 'inbound';
  const attachments = Array.isArray(msg.attachments) ? msg.attachments.slice(0, 50).map(a => ({
    id: String(a.id || a.attachment_id || ''),
    filename: String(a.filename || '附件').slice(0, 240),
    mime: String(a.mime_type || 'application/octet-stream'),
    size: Number(a.size) || 0,
  })) : [];
  const subject = String(msg.subject || '').replace(/[\r\n]/g, ' ').trim().slice(0, 3000) || '（无主题）';
  return {
    providerId,
    threadId: String(msg.thread_id || outer.thread_id || ''),
    kind,
    occurredAt: new Date(millis).toISOString(),
    from,
    to,
    cc,
    bcc,
    subject,
    body: body.slice(0, 100000),
    truncated,
    attachments,
    messageId: String(msg.smtp_message_id || outer.smtp_message_id || '').replace(/[\r\n]/g, ' ').slice(0, 3000),
    references: '',
  };
}
