const messages = Object.freeze({
  MODEL_SCHEMA: '返回格式未通过校验',
  MODEL_OUTCOME_UNKNOWN: '请求结果未知，请核实后再决定是否重试',
  CITATION_INVALID: '引用未通过校验',
  EVIDENCE_INVALID: '公开资料结构无效，请重新获取资料',
  YOUTUBE_TIMEOUT: 'YouTube 资料读取超时，可手动重试',
  MODEL_OUTPUT_TRUNCATED: '模型输出被截断，本次结果未采用',
  MODEL_AUTH_ERROR: '模型服务鉴权失败，请检查服务端密钥和访问权限',
  MODEL_INVALID_INPUT: '模型消息或工具参数格式无效',
  MODEL_RATE_LIMIT: '模型服务请求过于频繁，任务已暂停',
});

export function screeningErrorMessage(code, fallback = '') {
  return Object.hasOwn(messages, code) ? messages[code] : fallback || code || '';
}
