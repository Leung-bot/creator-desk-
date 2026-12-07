import { ERROR_CODES, MODEL_FINISH_REASONS, POLICY, ScreeningError } from './contracts.mjs';
import { IntegrationError } from '../integrations/contracts.mjs';

const unknownOutcome = () => new ScreeningError(ERROR_CODES.MODEL_OUTCOME_UNKNOWN, '模型请求结果未知，请先核实本次请求状态。', 502);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonemptyString = value => typeof value === 'string' && value.trim().length > 0;
const validToolCall = value => isObject(value) && nonemptyString(value.id) && value.type === 'function'
  && isObject(value.function) && nonemptyString(value.function.name) && typeof value.function.arguments === 'string';
const validTool = value => isObject(value) && value.type === 'function' && isObject(value.function)
  && nonemptyString(value.function.name) && (value.function.parameters === undefined || isObject(value.function.parameters));

export function createModel({ apiKey = '', model = '', fetcher = fetch, diagnose } = {}) {
  const key = nonemptyString(apiKey) ? apiKey.trim() : '';
  const modelName = nonemptyString(model) ? model.trim() : '';
  function diagnostic(code, response) {
    if (typeof diagnose !== 'function') return;
    const details = { code, upstreamStatus: Number.isInteger(response?.status) ? response.status : null };
    try {
      const id = typeof response?.headers?.get === 'function' ? response.headers.get('x-request-id') : null;
      if (typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) && !(key && id.includes(key))) details.requestId = id;
      // Best effort, explicitly opted in, and never given response bodies or request content.
      Promise.resolve(diagnose(Object.freeze(details))).catch(() => {});
    } catch { /* Diagnostic failures must not affect the model operation. */ }
  }
  async function call(messages, tools = []) {
    if (!key || !modelName) throw new ScreeningError(ERROR_CODES.MODEL_NOT_CONFIGURED, '尚未配置模型服务和模型名称。', 503);
    if (!Array.isArray(messages) || !messages.length || !messages.every(m => isObject(m) && nonemptyString(m.role))
      || !Array.isArray(tools) || !tools.every(validTool)) {
      throw new ScreeningError(ERROR_CODES.MODEL_INVALID_INPUT, '模型消息或工具参数格式无效。', 400);
    }
    let size;
    try { size = JSON.stringify(messages).length + (tools.length ? JSON.stringify(tools).length : 0); }
    catch { throw new ScreeningError(ERROR_CODES.MODEL_INVALID_INPUT, '模型消息或工具参数格式无效。', 400); }
    if (size > POLICY.maxInputChars) throw new ScreeningError(ERROR_CODES.MODEL_INPUT_LIMIT, '模型输入超过允许的长度。', 413);
    let response;
    try {
      response = await fetcher('https://api.deepseek.com/chat/completions', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(POLICY.modelTimeoutMs),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelName, messages, max_tokens: POLICY.maxOutputTokens, stream: false,
          thinking: { type: 'disabled' }, ...(tools.length ? { tools } : { response_format: { type: 'json_object' } }) }),
      });
    } catch (error) { if(error instanceof IntegrationError)throw error;diagnostic(ERROR_CODES.MODEL_OUTCOME_UNKNOWN); throw unknownOutcome(); }
    if ((response.status >= 300 && response.status < 400) || response.status >= 500) {
      diagnostic(ERROR_CODES.MODEL_OUTCOME_UNKNOWN, response); throw unknownOutcome();
    }
    let payload;
    try { payload = await response.json(); }
    catch { if (response.ok) { diagnostic(ERROR_CODES.MODEL_OUTCOME_UNKNOWN, response); throw unknownOutcome(); } }
    if (!response.ok) {
      const code = response.status === 429 ? ERROR_CODES.MODEL_RATE_LIMIT
        : [401,403].includes(response.status) ? ERROR_CODES.MODEL_AUTH_ERROR : ERROR_CODES.MODEL_REJECTED;
      diagnostic(code, response);
      const message = code === ERROR_CODES.MODEL_RATE_LIMIT ? '模型服务请求过于频繁，请稍后再试。'
        : code === ERROR_CODES.MODEL_AUTH_ERROR ? '模型服务鉴权失败，请在“我的 API”检查连接和访问权限。' : '模型服务未接受本次请求，请检查服务配置。';
      throw new ScreeningError(code, message, response.status === 429 ? 429 : 502);
    }
    const choices = payload?.choices;
    const choice = Array.isArray(choices) && choices.length > 0 ? choices[0] : null;
    const message = choice?.message;
    const finishReason = choice?.finish_reason ?? null;
    const knownReason = finishReason === null || MODEL_FINISH_REASONS.includes(finishReason);
    const incomplete = finishReason !== null && !['stop','tool_calls'].includes(finishReason);
    const toolCalls = message?.tool_calls;
    const validTools = toolCalls == null || (Array.isArray(toolCalls) && toolCalls.every(validToolCall));
    if (!knownReason || !isObject(message) || (!incomplete && (!validTools
      || !(nonemptyString(message.content) || (Array.isArray(toolCalls) && toolCalls.length > 0))))) {
      diagnostic(ERROR_CODES.MODEL_INVALID_RESPONSE, response);
      throw new ScreeningError(ERROR_CODES.MODEL_INVALID_RESPONSE, '模型服务返回了无效数据。', 502);
    }
    // Return known incomplete envelopes so the executor records usage before rejecting them.
    return { message, usage: payload.usage || null, model: payload.model || modelName, finishReason };
  }
  return { call };
}
