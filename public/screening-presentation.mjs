// Display-only helpers. These do not check service health or alter run state.
export function formatTaskTime(value, {timeZone} = {}) {
  if (!value || typeof value !== 'string') return '时间未记录';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '时间未记录';
  const parts = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', ...(timeZone ? {timeZone} : {})
  }).formatToParts(date);
  const part = name => parts.find(p => p.type === name)?.value;
  return `${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

const serviceErrors = new Set([
  'MODEL_AUTH_ERROR', 'MODEL_RATE_LIMIT', 'MODEL_TIMEOUT', 'MODEL_UNAVAILABLE',
  'MODEL_OUTCOME_UNKNOWN', 'YOUTUBE_TIMEOUT', 'YOUTUBE_QUOTA', 'YOUTUBE_UNAVAILABLE',
  'YOUTUBE_AUTH_ERROR', 'DISCOVERY_OUTCOME_UNKNOWN'
]);

export function connectionPresentation(connection, run, error = '') {
  if (!connection) return error
    ? {open: true, tone: 'error', label: '配置状态暂不可用', code: ''}
    : {open: false, tone: 'neutral', label: '正在检查配置', code: ''};
  if (!connection.youtubeConfigured || !connection.modelConfigured)
    return {open: true, tone: 'warn', label: '服务待配置', code: ''};
  // Only current failures count here. Recovered errors remain in the history.
  const codes = [run?.settings?.plan_error, run?.discovery?.errorCode,
    ...(run?.candidates ?? []).filter(c => ['failed', 'unknown_outcome'].includes(c.stage)).map(c => c.body?.errorCode)];
  const code = codes.find(code => serviceErrors.has(code));
  if (code) return {open: true, tone: 'error', label: '服务请求需处理', code};
  return {open: false, tone: 'success', label: '服务已配置', code: ''};
}
