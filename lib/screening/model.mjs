import { POLICY, ScreeningError } from './contracts.mjs';

const unknownOutcome = () => new ScreeningError('MODEL_OUTCOME_UNKNOWN', '模型请求结果未知，请先核实本次请求状态。', 502);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonemptyString = value => typeof value === 'string' && value.trim().length > 0;
const validToolCall = value => isObject(value) && nonemptyString(value.id) && value.type === 'function'
  && isObject(value.function) && nonemptyString(value.function.name) && typeof value.function.arguments === 'string';

export function createModel({ apiKey = '', model = '', fetcher = fetch } = {}) {
  async function call(messages, tools = []) {
    if (!apiKey || !model) {
      throw new ScreeningError('MODEL_NOT_CONFIGURED', '尚未配置模型服务和模型名称。', 503);
    }
    if (JSON.stringify(messages).length > POLICY.maxInputChars) {
      throw new ScreeningError('MODEL_INPUT_LIMIT', '模型输入超过允许的长度。', 413);
    }
    let response;
    try {
      response = await fetcher('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(POLICY.modelTimeoutMs),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, messages, max_tokens: POLICY.maxOutputTokens, stream: false,
          thinking: { type: 'disabled' },
          ...(tools.length ? { tools } : { response_format: { type: 'json_object' } }),
        }),
      });
    } catch {
      throw unknownOutcome();
    }
    // Neither redirects nor server errors establish whether a generation completed.
    if ((response.status >= 300 && response.status < 400) || response.status >= 500) {
      throw unknownOutcome();
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      if (response.ok) throw unknownOutcome();
    }
    if (!response.ok) {
      if (response.status === 429) {
        throw new ScreeningError('MODEL_RATE_LIMIT', '模型服务请求过于频繁，请稍后再试。', 502);
      }
      throw new ScreeningError('MODEL_REJECTED', '模型服务未接受本次请求，请检查服务配置。', 502);
    }
    const choices = payload?.choices;
    const message = Array.isArray(choices) && choices.length > 0 ? choices[0]?.message : null;
    const toolCalls = message?.tool_calls;
    const validTools = toolCalls == null || (Array.isArray(toolCalls) && toolCalls.every(validToolCall));
    if (!isObject(message) || !validTools
      || !(nonemptyString(message.content) || (Array.isArray(toolCalls) && toolCalls.length > 0))) {
      throw new ScreeningError('MODEL_INVALID_RESPONSE', '模型服务返回了无效数据。', 502);
    }
    // The future executor parses role JSON; this adapter only retains the envelope transiently.
    return { message, usage: payload.usage || null, model: payload.model || model };
  }
  return { call };
}
