import { noxStatus, NoxError } from '../nox.mjs';
import { IntegrationError, ModelList, VERIFICATION_TIMEOUT_MS } from './contracts.mjs';

const transportError = error => ['TimeoutError', 'AbortError'].includes(error?.name) ? new IntegrationError('TIMEOUT',504) : new IntegrationError('UPSTREAM_UNAVAILABLE',502);
async function boundedJson(response) {
  const reader = response.body?.getReader(); if (!reader) throw new IntegrationError('INVALID_RESPONSE', 502);
  const chunks = []; let length = 0;
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; length += value.length; if (length > 1_000_000) { await reader.cancel(); throw new IntegrationError('INVALID_RESPONSE', 502); } chunks.push(value); }
  } catch (error) { if(error instanceof IntegrationError)throw error;throw transportError(error); }
  const bytes = new Uint8Array(length); let at = 0; for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new IntegrationError('INVALID_RESPONSE', 502); }
}
async function providerJson(fetcher, url, headers = {}) {
  const target = typeof url === 'string' ? url : url.toString();
  let response;
  try { response = await fetcher(target, { headers, method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(VERIFICATION_TIMEOUT_MS) }); }
  catch (error) { if (error instanceof IntegrationError) throw error; throw transportError(error); }
  if(response.ok)return boundedJson(response);
  let payload;
  try { payload=await boundedJson(response); } catch(error) { if(error.code==='TIMEOUT')throw error; }
  const reasons=[...(Array.isArray(payload?.error?.errors)?payload.error.errors:[]),...(Array.isArray(payload?.error?.details)?payload.error.details:[])].map(row=>row?.reason);
  const google=new URL(target).hostname.endsWith('googleapis.com');
  const code=google&&reasons.some(r=>['quotaExceeded','dailyLimitExceeded'].includes(r))?'QUOTA_EXHAUSTED'
    :google&&reasons.some(r=>['keyInvalid','API_KEY_INVALID','keyExpired','API_KEY_EXPIRED'].includes(r))?'KEY_REJECTED'
    :google&&reasons.some(r=>['rateLimitExceeded','userRateLimitExceeded'].includes(r))?'RATE_LIMITED'
    :response.status===401?'KEY_REJECTED':response.status===403?'PERMISSION_DENIED':response.status===402?'QUOTA_EXHAUSTED':response.status===429?'RATE_LIMITED':'UPSTREAM_UNAVAILABLE';
  throw new IntegrationError(code,code==='RATE_LIMITED'?429:502);
}
export async function readDeepSeekModels({ apiKey, fetcher = fetch }) {
  const payload = await providerJson(fetcher, 'https://api.deepseek.com/models', { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' });
  const checked = ModelList.safeParse(payload);
  if (!checked.success) throw new IntegrationError('INVALID_RESPONSE', 502);
  const models = checked.data.data.filter(item => !item.id.includes(apiKey)).map(item => ({ id: item.id, name: item.name && !item.name.includes(apiKey) ? item.name : item.id }));
  if (!models.length) throw new IntegrationError('INVALID_RESPONSE', 502);
  return [...new Map(models.map(item => [item.id, item])).values()];
}
export async function verifyProvider({ provider, apiKey, model = '', fetcher = fetch }) {
  if (provider === 'youtube') {
    const url = new URL('https://www.googleapis.com/youtube/v3/channels');
    url.search = new URLSearchParams({ part: 'id', forHandle: 'GoogleDevelopers', key: apiKey });
    const payload = await providerJson(fetcher, url);
    if (!Array.isArray(payload?.items) || !payload.items.some(item => typeof item?.id === 'string' && item.id)) throw new IntegrationError('INVALID_RESPONSE', 502);
    return { model: '', checks: { check: 'public_channel_read', scope: 'basic', note: '公开频道读取通过；搜索仍受账号配额限制。' } };
  }
  if (provider === 'deepseek') {
    const models = await readDeepSeekModels({ apiKey, fetcher });
    const selected = model || ['deepseek-flash', 'deepseek-chat', 'deepseek-v4-pro'].find(id => models.some(item => item.id === id));
    if (!selected) throw new IntegrationError('MODEL_SELECTION_REQUIRED', 422, { models });
    if (!models.some(item => item.id === selected)) throw new IntegrationError('MODEL_UNAVAILABLE', 422, { models });
    return { model: selected, checks: { check: 'models_list', scope: 'basic', note: '身份与模型列表验证通过，尚未执行付费分析。' } };
  }
  try {
    const signal=AbortSignal.timeout(VERIFICATION_TIMEOUT_MS);
    const result = await noxStatus(apiKey, (input,init={})=>{
      const signals=[signal,init?.signal].filter(Boolean);
      const combined=signals.length>1&&typeof AbortSignal.any==='function'?AbortSignal.any(signals):signals[0];
      return fetcher(input,{...init,...(combined?{signal:combined}:{})});
    });
    if (!result.connected) throw new IntegrationError('KEY_REJECTED', 502);
    return { model: '', checks: { check: 'account_status', scope: 'basic', remaining: result.remaining, used: result.used, total: result.total, note: '额度查询通过，尚未执行检索或付费解锁。' } };
  } catch (error) {
    if (error instanceof IntegrationError) throw error;
    if (error instanceof NoxError) {
      const errCode = String(error.code || '');
      const code = errCode==='TIMEOUT'?'TIMEOUT'
        :errCode==='INVALID_RESPONSE'?'INVALID_RESPONSE'
        :/AUTH|TOKEN|KEY/i.test(errCode) || error.status === 401 ? 'KEY_REJECTED'
        :/PERMISSION|FORBIDDEN|ENTITLEMENT/i.test(errCode) || error.status === 403 ? 'PERMISSION_DENIED'
        :/CREDIT|QUOTA/i.test(errCode) || error.status === 402 ? 'QUOTA_EXHAUSTED'
        :error.status === 429 ? 'RATE_LIMITED'
        :'UPSTREAM_UNAVAILABLE';
      throw new IntegrationError(code, code === 'TIMEOUT'?504:code === 'RATE_LIMITED' ? 429 : 502);
    }
    throw new IntegrationError('UPSTREAM_UNAVAILABLE', 502);
  }
}
