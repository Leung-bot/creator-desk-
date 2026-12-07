const messages = Object.freeze({
  NOT_CONNECTED: '请先连接你自己的 YouTube 和 DeepSeek',
  CONNECTION_CHANGED: '任务绑定的连接已经变化，请使用新连接重新创建任务',
  OWNER_MISMATCH: '仅任务发起人可以执行使用个人 API 的步骤',
  MODEL_SCHEMA: '返回格式未通过校验',
  MODEL_OUTCOME_UNKNOWN: '请求结果未知，请核实后再决定是否重试',
  CITATION_INVALID: '引用未通过校验',
  EVIDENCE_INVALID: '公开资料结构无效，请重新获取资料',
  YOUTUBE_TIMEOUT: 'YouTube 资料读取超时，可手动重试',
  MODEL_OUTPUT_TRUNCATED: '模型输出被截断，本次结果未采用',
  MODEL_AUTH_ERROR: '模型服务鉴权失败，请在“我的 API”检查连接和访问权限',
  MODEL_INVALID_INPUT: '模型消息或工具参数格式无效',
  MODEL_RATE_LIMIT: '模型服务请求过于频繁，任务已暂停',
  YOUTUBE_QUOTA: 'YouTube 当前配额不足，已保留进度，请选择稍后重试或采用已核验结果',
  YOUTUBE_UNAVAILABLE: 'YouTube 请求未完成，搜索结果可能未知，请先核对恢复选项',
  SEARCH_BUDGET: '本任务搜索预算不足，请减少剩余搜索词或采用已核验结果',
  DISCOVERY_ACTION_REQUIRED: '请先决定如何处理未完成的召回',
  DISCOVERY_OUTCOME_UNKNOWN: '上次搜索结果未知，重试需明确确认并占用新的搜索次数',
  DISCOVERY_INVALID_RESULT: '召回资料未通过校验',
  CRM_IDENTITY_LIMIT: '团队身份资料超出本次核对范围，请联系管理员处理',
  CRM_IDENTITY_UNAVAILABLE: '暂时无法核对团队档案，请刷新后重试',
});

export function screeningErrorMessage(code, fallback = '') {
  return Object.hasOwn(messages, code) ? messages[code] : fallback || code || '';
}
