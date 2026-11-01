import { CrmError } from './crm.mjs';

export const READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const encoder = new TextEncoder();
export const base64url = bytes => btoa(Array.from(bytes, x => String.fromCharCode(x)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export function unbase64(value) {
  const raw = value.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(raw), x => x.charCodeAt(0));
}
export const randomSecret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const hash = async value => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
async function keyFor(secret) {
  let key; try { key = unbase64(secret); } catch { /* handled below */ }
  if (key?.length !== 32) throw new CrmError('邮箱加密配置尚未就绪，请联系管理员。', 503);
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(value, secret, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, await keyFor(secret), encoder.encode(JSON.stringify(value)));
  return `${base64url(iv)}.${base64url(new Uint8Array(encrypted))}`;
}
export async function unseal(value, secret, context) {
  try {
    const [iv, data] = value.split('.');
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unbase64(iv), additionalData: encoder.encode(context) }, await keyFor(secret), unbase64(data))));
  } catch { throw new CrmError('邮箱保存的数据无法解密，请联系管理员检查加密配置。', 503); }
}
export class GmailError extends CrmError {
  constructor(message, status = 502, code = 'gmail_error', providerStatus = 0) { super(message, status, { code }); this.providerStatus = providerStatus; }
}
async function discardBody(response) {
  try { await response.body?.cancel(); } catch { /* cleanup cannot change a known provider outcome */ }
}
async function readJson(response, max = 6_000_000) {
  const reader = response.body?.getReader();
  if (!reader) throw new GmailError('Gmail 返回了空响应，请稍后重试。');
  const chunks = []; let size = 0;
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > max) { await reader.cancel(); throw new GmailError('邮件过大，请在 Gmail 中打开。', 413, 'message_too_large'); } chunks.push(value); }
    const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) { if (e instanceof CrmError) throw e; throw new GmailError('Gmail 响应暂时无法解析，请稍后重试。'); }
}
export class Gmail {
  constructor(config, fetcher = fetch) { this.config = config; this.fetch = fetcher; }
  async token(fields) {
    let response;
    try { response = await this.fetch('https://oauth2.googleapis.com/token', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.config.clientId, client_secret: this.config.clientSecret, ...fields }), signal: AbortSignal.timeout(15000) }); }
    catch { throw new GmailError('无法连接 Google，请稍后重试。', 502, 'network_error'); }
    if (response.status >= 300 && response.status < 400) { await discardBody(response); throw new GmailError('Google 返回了意外跳转，请稍后重试。', 502, 'provider_redirect', response.status); }
    if (response.status === 429 || response.status >= 500) {
      await discardBody(response);
      throw new GmailError(response.status === 429 ? 'Google 请求较多，请稍后再试。' : 'Google 暂时不可用，请稍后重试。', response.status === 429 ? 429 : 502, response.status === 429 ? 'rate_limited' : 'provider_error', response.status);
    }
    const result = await readJson(response, 50000);
    if (!response.ok || !result.access_token) {
      if (result.error === 'invalid_grant') throw new GmailError('Google 授权已失效，请重新连接邮箱。', 401, 'reauthorize', response.status);
      if (['invalid_client', 'unauthorized_client'].includes(result.error)) throw new GmailError('Google 应用配置不正确，请联系管理员。', 503, 'provider_configuration', response.status);
      throw new GmailError('Google 暂时无法完成授权请求，请稍后重试。', 502, 'provider_error', response.status);
    }
    return result;
  }
  async request(token, path, { method = 'GET', body, maxBytes, signal = AbortSignal.timeout(15000) } = {}) {
    if (!/^\/(profile|messages(?:\/[A-Za-z0-9_-]+(?:\/attachments\/[A-Za-z0-9_-]+)?)?|messages\/send)(?:\?.*)?$/.test(path)) throw new CrmError('Gmail 接口无效。');
    let response;
    try { response = await this.fetch('https://gmail.googleapis.com/gmail/v1/users/me' + path, { method, redirect: 'manual', headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal }); }
    catch { throw new GmailError(method === 'POST' ? '发送结果暂时无法确认，请先到 Gmail 已发送中核对，勿重复发送。' : '无法连接 Gmail，请稍后重试。', 502, method === 'POST' ? 'send_unknown' : 'network_error'); }
    if (!response.ok) {
      await discardBody(response);
      if (response.status >= 300 && response.status < 400) throw new GmailError(method === 'POST' ? '发送结果暂时无法确认，请先到 Gmail 已发送中核对。' : 'Gmail 返回了意外跳转，请稍后重试。', 502, method === 'POST' ? 'send_unknown' : 'provider_redirect', response.status);
      if (response.status === 401) throw new GmailError('邮箱授权已失效，请重新连接。', 401, 'reauthorize', 401);
      if (response.status === 403) throw new GmailError('Google 未允许这项操作，请检查 Gmail API、授权范围或组织策略。', 403, 'provider_forbidden', 403);
      if (response.status === 429) throw new GmailError('Gmail 请求较多，请稍后再试。', 429, 'rate_limited', 429);
      throw new GmailError(method === 'POST' && response.status >= 500 ? '发送结果暂时无法确认，请先到 Gmail 已发送中核对。' : 'Gmail 暂时无法完成操作，请稍后重试。', 502, method === 'POST' && response.status >= 500 ? 'send_unknown' : 'provider_error', response.status);
    }
    try { return await readJson(response, maxBytes); }
    catch (error) { if (method === 'POST') throw new GmailError('发送结果暂时无法确认，请先到 Gmail 核对。', 502, 'send_unknown'); throw error; }
  }
  profile(token) { return this.request(token, '/profile'); }
  list(token, query, pageToken = '') { return this.request(token, '/messages?' + new URLSearchParams({ q: query, maxResults: '20', ...(pageToken ? { pageToken } : {}) })); }
  async message(token, id) {
    const signal = AbortSignal.timeout(15000);
    const message = await this.request(token, '/messages/' + encodeURIComponent(id) + '?format=full', { signal });
    let remaining = 300000, fetched = 0;
    const walk = async (part, depth = 0) => {
      if (!part || depth > 20 || part.filename) return;
      if (['text/plain', 'text/html'].includes(part.mimeType) && part.body?.attachmentId && !part.body.data) {
        // Gmail may store text separately even when this MIME part has no filename.
        // Bound both response bytes and the number of extra provider requests.
        if (remaining > 0 && fetched < 10 && !(Number(part.body.size) > remaining)) {
          fetched++;
          try {
            const result = await this.attachment(token, id, part.body.attachmentId, Math.ceil(remaining / 3) * 4 + 4096, signal);
            if (typeof result.data === 'string') {
              let bytes; try { bytes = unbase64(result.data); } catch { /* keep the unresolved body visibly incomplete */ }
              if (bytes && bytes.byteLength <= remaining) { remaining -= bytes.byteLength; part.body = { data: result.data, size: bytes.byteLength }; }
            }
          } catch (error) {
            if (!(error instanceof GmailError) || (error.details.code !== 'message_too_large' && error.providerStatus !== 404)) throw error;
          }
        }
      }
      for (const child of (part.parts || []).slice(0, 100)) await walk(child, depth + 1);
    };
    await walk(message.payload);
    return message;
  }
  send(token, raw, threadId) { return this.request(token, '/messages/send', { method: 'POST', body: { raw, ...(threadId ? { threadId } : {}) } }); }
  attachment(token, id, attachmentId, maxBytes = 12_000_000, signal = undefined) { return this.request(token, `/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`, { maxBytes, signal }); }
  async revoke(token) {
    try { const response = await this.fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10000) }); await discardBody(response); return response.ok; }
    catch { return false; }
  }
}
export function addresses(value = '') {
  return [...new Set((value.match(/[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}/gi) || []).map(s => s.toLowerCase()))];
}
const entities = text => text.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, entity => {
  const named = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };
  if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
  const code = entity[2]?.toLowerCase() === 'x' ? parseInt(entity.slice(3, -1), 16) : Number(entity.slice(2, -1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});
export const htmlToText = html => entities(html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')).trim();
export function parseMessage(message, mailboxEmail) {
  const headers = message.payload?.headers || [];
  const header = name => String(headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value || '').replace(/[\r\n]/g, ' ').slice(0, 3000);
  const plain = [], html = [], attachments = []; let incomplete = false;
  function walk(part, depth = 0) {
    if (!part) return;
    if (depth > 20) { incomplete = true; return; }
    if (part.filename) { attachments.push({ id: part.body?.attachmentId || '', filename: String(part.filename).slice(0, 240), mime: part.mimeType || 'application/octet-stream', size: Number(part.body?.size) || 0 }); return; }
    if (['text/plain', 'text/html'].includes(part.mimeType) && ((part.body?.attachmentId && !part.body.data) || part.body?.data?.length > 400000)) incomplete = true;
    if (part.body?.data && ['text/plain', 'text/html'].includes(part.mimeType)) {
      try { const bytes = unbase64(part.body.data.slice(0, 400000)); const charset = (part.headers || []).find(h => h.name?.toLowerCase() === 'content-type')?.value?.match(/charset=["']?([^;"'\s]+)/i)?.[1] || 'utf-8'; let text; try { text = new TextDecoder(charset).decode(bytes); } catch { text = new TextDecoder().decode(bytes); } (part.mimeType === 'text/plain' ? plain : html).push(text); } catch { /* malformed part is omitted */ }
    }
    if (part.parts?.length > 100) incomplete = true;
    for (const child of (part.parts || []).slice(0, 100)) walk(child, depth + 1);
  }
  walk(message.payload);
  const body = plain.length ? plain.join('\n\n') : htmlToText(html.join('\n\n'));
  const from = addresses(header('From')), to = addresses(header('To')), cc = addresses(header('Cc')), bcc = addresses(header('Bcc'));
  const kind = message.labelIds?.includes('SENT') || from.includes(mailboxEmail.toLowerCase()) ? 'outbound' : 'inbound';
  const millis = Number(message.internalDate), validDate = Number.isFinite(millis) && millis > 0 && millis < Date.now() + 300000;
  if (!message.id || !validDate) throw new GmailError('Gmail 邮件标识或时间无效。');
  return { providerId: message.id, threadId: message.threadId || '', kind, occurredAt: new Date(millis).toISOString(), from, to, cc, bcc, subject: header('Subject') || '（无主题）', body: body.slice(0, 100000), truncated: incomplete || body.length > 100000, attachments, messageId: header('Message-ID'), references: header('References') };
}
export function rawEmail({ from, to, subject, body, messageId, inReplyTo = '', references = '' }) {
  for (const value of [from, to, subject, messageId]) if (/[\r\n]/.test(value)) throw new CrmError('邮件头包含无效字符。');
  const words = []; let chunk = '';
  for (const character of subject) { if (encoder.encode(chunk + character).length > 42) { words.push(chunk); chunk = ''; } chunk += character; }
  if (chunk) words.push(chunk);
  const encodedSubject = words.map(word => '=?UTF-8?B?' + btoa(Array.from(encoder.encode(word), x => String.fromCharCode(x)).join('')) + '?=').join('\r\n ');
  const bodyBase64 = btoa(Array.from(encoder.encode(body.replace(/\r?\n/g, '\r\n')), x => String.fromCharCode(x)).join('')).match(/.{1,76}/g)?.join('\r\n') || '';
  const ids = value => (value.match(/<[^<>\s\r\n]+@[^<>\s\r\n]+>/g) || []).slice(-20).join(' ');
  return base64url(encoder.encode([`From: ${from}`, `To: ${to}`, `Subject: ${encodedSubject}`, `Message-ID: ${messageId}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', ...(ids(inReplyTo) ? [`In-Reply-To: ${ids(inReplyTo)}`, `References: ${ids(references + ' ' + inReplyTo)}`] : []), '', bodyBase64].join('\r\n')));
}
