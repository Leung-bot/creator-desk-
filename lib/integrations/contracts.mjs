import { z } from 'zod';

export const PROVIDERS = Object.freeze(['youtube', 'deepseek', 'nox']);
export const Provider = z.enum(PROVIDERS);
const key = z.string().trim().min(6).max(4096).regex(/^[!-~]+$/);
const model = z.string().trim().max(160).regex(/^[A-Za-z0-9._:/-]*$/);
export const SaveInput = z.object({ apiKey: key, model: model.optional().default(''), expectedVersion: z.number().int().min(0) }).strict();
export const VersionInput = z.object({ expectedVersion: z.number().int().min(0) }).strict();
export const ModelsInput = z.object({ apiKey: key }).strict();
export const ModelList = z.object({ data: z.array(z.object({ id: model.refine(Boolean), name: z.string().max(240).nullable().optional() })).min(1).max(200) });
export const VERIFICATION_COOLDOWN_MS = 5000;
export const VERIFICATION_TIMEOUT_MS = 8000;
export const ERROR_MESSAGES = Object.freeze({
  LOGIN_REQUIRED: '请先登录工作台。',
  FORBIDDEN: '当前账号没有管理个人 API 的权限。',
  INVALID_INPUT: '请检查 Key、模型和版本信息，移除 Key 中的空格或换行。',
  CONFLICT: '连接已在其他页面更新，请重新打开后再操作。',
  KEYSTORE_UNAVAILABLE: '个人 API 的安全存储暂不可用，请联系部署管理员。',
  CREDENTIAL_UNREADABLE: '个人 API 保存的连接无法读取，请重新连接或联系部署管理员。',
  NOT_CONNECTED: '请先连接你自己的服务。',
  CONNECTION_CHANGED: '任务绑定的连接已经变化，请使用自己的新连接重新创建任务。',
  OWNER_MISMATCH: '只能由任务发起人执行使用个人 API 的步骤。',
  KEY_REJECTED: '服务商未接受这个 Key，请检查后重新连接。',
  PERMISSION_DENIED: '这个账号尚未开通所需 API 权限。',
  QUOTA_EXHAUSTED: '这个账号的额度不足，请到服务商账户检查。',
  RATE_LIMITED: '验证请求过于频繁，请稍后重试。',
  TIMEOUT: '连接验证超时，请稍后重试。',
  UPSTREAM_UNAVAILABLE: '服务商暂时不可用，请稍后重试。',
  INVALID_RESPONSE: '服务商返回的验证信息无法读取，请稍后重试。',
  MODEL_UNAVAILABLE: '这个模型不在账号当前可用列表中，请重新选择。',
  MODEL_SELECTION_REQUIRED: '请选择一个当前可用的模型后再连接。',
  SOURCE_INVALID: '请求来源无效，请刷新工作台后重试。',
  PREVIEW_ONLY: '当前为本地模拟预览（非真实环境），仅接受 demo- 开头的测试 Key（如 demo-youtube-key），不会连接真实服务商。要验证真实 Key 请在真实本地服务（http://127.0.0.1:5173）的“我的 API”操作。',
});
export class IntegrationError extends Error {
  constructor(code, status = 400, details = {}) { super(ERROR_MESSAGES[code] || ERROR_MESSAGES.UPSTREAM_UNAVAILABLE); this.name = 'IntegrationError'; this.code = code; this.status = status; this.details = details; }
}
export function parse(schema, value) { const result = schema.safeParse(value); if (!result.success) throw new IntegrationError('INVALID_INPUT', 422); return result.data; }
export function requireMember(actor, write = false) {
  if (!actor?.id) throw new IntegrationError('LOGIN_REQUIRED', 401);
  if (write && !['admin', 'member'].includes(actor.role)) throw new IntegrationError('FORBIDDEN', 403);
}
export function capabilities(connections) {
  const ready = provider => connections.some(c => c.provider === provider && c.status === 'verified');
  return { youtubeScreening: ready('youtube') && ready('deepseek'), briefPlanning: ready('deepseek'), noxSearch: ready('nox'), noxPlanning: ready('nox') && ready('deepseek') };
}
