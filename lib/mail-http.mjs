import { CrmError } from './crm.mjs';
import { mailOperation, completeOAuth } from './mail.mjs';
import { Gmail } from './gmail.mjs';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (value, status = 200, extra = {}) => Response.json(value, { status, headers: { ...headers, ...extra } });
const cookieName = 'cd-gmail-oauth';
export async function handleMailRequest(request, operation, { db, actor, config, gmail = new Gmail(config) }) {
  const url = new URL(request.url), secure = url.protocol === 'https:' ? '; Secure' : '';
  const cookie = (value, age) => `${cookieName}=${value}; Path=/api/mail; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
  try {
    if (!actor?.id) throw new CrmError('请先登录工作台。', 401);
    if (operation === 'callback' && request.method === 'GET') {
      const state = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
      let message = 'connected';
      try { await completeOAuth(db, actor, config, url.searchParams, state, gmail); }
      catch (error) { message = error instanceof CrmError ? error.message : '连接失败，请重新授权。'; }
      return new Response(null, { status: 303, headers: { ...headers, 'Set-Cookie': cookie('', 0), Location: '/workspace?gmail=' + encodeURIComponent(message) + '#mail' } });
    }
    if (request.method === 'GET') {
      if (!['status', 'messages', 'drafts', 'attachment'].includes(operation)) return json({ message: '接口不存在。' }, 404);
      const result = await mailOperation(db, actor, operation, Object.fromEntries(url.searchParams), config, gmail);
      if (operation === 'attachment') return new Response(result.bytes, { headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(result.file.filename)}`, 'Content-Security-Policy': "default-src 'none'; sandbox" } });
      return json(result);
    }
    if (request.method !== 'POST') return json({ message: '请求方法不支持。' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ message: '请求来源无效。' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ message: '请使用 JSON 格式。' }, 415);
    if (!['connect', 'sync', 'disconnect', 'handled', 'draft-save', 'draft-send', 'draft-delete'].includes(operation)) return json({ message: '接口不存在。' }, 404);
    const raw = await request.text(); if (raw.length > 100000) return json({ message: '邮件内容过大。' }, 413);
    let input; try { input = JSON.parse(raw); } catch { return json({ message: '数据格式不正确。' }, 400); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return json({ message: '数据格式不正确。' }, 400);
    const result = await mailOperation(db, actor, operation, input, config, gmail);
    if (operation === 'connect') return json({ url: result.url }, 200, { 'Set-Cookie': cookie(result.state, 600) });
    return json(result);
  } catch (error) {
    if (error instanceof CrmError) return json({ message: error.message, ...error.details }, error.status);
    console.error('Mail operation failed', error instanceof Error ? error.name : 'unknown');
    return json({ message: '邮箱操作未完成，请刷新后检查。' }, 500);
  }
}
