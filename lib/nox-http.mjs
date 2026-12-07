import { CrmError, normalizeProfile } from './crm.mjs';
import { logOperationalError } from './error-log.mjs';
import { NoxError, creatorAudience, creatorProfile, findLookalikes, noxStatus, searchCreators } from './nox.mjs';
import { planNoxSearch } from './nox-plan.mjs';
import { creatorIdentityKeys } from './screening/creator-identity.mjs';
import { IntegrationError } from './integrations/contracts.mjs';

const headers = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const json = (value, status = 200) => Response.json(value, { status, headers });
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();

function safeNormalizeProfile(url) {
  if (!url) return '';
  try { return normalizeProfile(url); } catch { return ''; }
}

function cleanHandle(handle) {
  return typeof handle === 'string' ? handle.trim().replace(/^@/, '').toLowerCase() : '';
}

async function enrichWithCrmMatches(db, items, projectId = '') {
  if (!db || !items.length) return items;
  const handles = new Set();
  const urls = new Set();
  const ytKeys = new Set();
  const itemMeta = items.map(item => {
    const handle = cleanHandle(item.handle);
    const url = safeNormalizeProfile(item.profileUrl);
    const keys = item.platform === 'YouTube'
      ? creatorIdentityKeys({ platform: 'YouTube', handle, profile_url: url })
      : [];
    if (handle) handles.add(handle);
    if (url) urls.add(url);
    for (const k of keys) ytKeys.add(k);
    return { item, handle, url, keys };
  });

  const matchedIds = new Set();
  const byId = new Map();
  const addCreators = rows => {
    for (const row of rows || []) {
      if (row?.id) { matchedIds.add(row.id); byId.set(row.id, row); }
    }
  };

  if (ytKeys.size) {
    const list = [...ytKeys];
    const placeholders = list.map(() => '?').join(',');
    const rows = (await db.prepare(
      `SELECT DISTINCT c.id, c.name, c.platform, c.handle, c.profile_url, c.owner_id, c.do_not_contact
       FROM crm_creator_identities i JOIN crm_creators c ON c.id = i.creator_id
       WHERE i.identity_key IN (${placeholders})`
    ).bind(...list).all()).results;
    addCreators(rows);
  }

  if (handles.size || urls.size) {
    const clauses = [];
    const args = [];
    if (handles.size) {
      const list = [...handles];
      clauses.push(`handle IN (${list.map(() => '?').join(',')})`);
      args.push(...list);
    }
    if (urls.size) {
      const list = [...urls];
      clauses.push(`profile_url IN (${list.map(() => '?').join(',')})`);
      args.push(...list);
    }
    const rows = (await db.prepare(
      `SELECT id, name, platform, handle, profile_url, owner_id, do_not_contact FROM crm_creators WHERE ${clauses.join(' OR ')}`
    ).bind(...args).all()).results;
    addCreators(rows);
  }

  const inProjectIds = new Set();
  if (projectId && matchedIds.size) {
    const list = [...matchedIds];
    const rows = (await db.prepare(
      `SELECT creator_id FROM crm_links WHERE project_id = ? AND archived_at IS NULL AND creator_id IN (${list.map(() => '?').join(',')})`
    ).bind(projectId, ...list).all()).results;
    for (const r of rows || []) inProjectIds.add(r.creator_id);
  }

  const byHandlePlatform = new Map();
  const byUrl = new Map();
  const byYtKey = new Map();
  for (const row of byId.values()) {
    if (row.handle) byHandlePlatform.set(`${row.platform}:${row.handle.toLowerCase()}`, row);
    if (row.profile_url) byUrl.set(row.profile_url, row);
    if (row.platform === 'YouTube') {
      for (const k of creatorIdentityKeys(row)) byYtKey.set(k, row);
    }
  }

  return itemMeta.map(({ item, handle, url, keys }) => {
    let match = null;
    for (const k of keys) { if (byYtKey.has(k)) { match = byYtKey.get(k); break; } }
    if (!match && url && byUrl.has(url)) match = byUrl.get(url);
    if (!match && handle && byHandlePlatform.has(`${item.platform}:${handle}`)) match = byHandlePlatform.get(`${item.platform}:${handle}`);
    return {
      ...item,
      crmMatch: match ? {
        id: match.id,
        name: match.name,
        ownerId: match.owner_id,
        doNotContact: Boolean(match.do_not_contact),
        inProject: inProjectIds.has(match.id),
      } : null,
    };
  });
}

async function audit(db, actor, action, projectId, summary) {
  if (!db) return;
  await db.prepare(
    'INSERT INTO crm_audit (id,actor_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,?,?,?,?)'
  ).bind(id(), actor.id, action, 'nox', projectId || 'global', summary, now()).run();
}

// Extension point for future Nox operations (profile, content, audience, email).
const OPERATIONS = {
  plan: async ({ db, actor, deepseekApiKey, deepseekModel, input, fetcher }) => {
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim().slice(0, 80) : '';
    const result = await planNoxSearch({ apiKey: deepseekApiKey, model: deepseekModel, input, fetcher });
    const rejectedCount = Array.isArray(input.rejectedSamples) ? input.rejectedSamples.length : 0;
    const summary = rejectedCount
      ? `DeepSeek 校准聚星方案 ${result.plan.platform}（基于 ${rejectedCount} 条打回意见）`
      : `DeepSeek 生成聚星方案 ${result.plan.platform}（${result.plan.lanes.length} 条赛道）`;
    await audit(db, actor, 'nox.plan', projectId, summary);
    return result;
  },
  search: async ({ db, actor, apiKey, input, fetcher }) => {
    const result = await searchCreators(apiKey, input, fetcher);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim().slice(0, 80) : '';
    const items = await enrichWithCrmMatches(db, result.items, projectId);
    await audit(db, actor, 'nox.search', projectId, `聚星搜索 ${input.platform} 第 ${result.pageNum} 页（返回 ${items.length} 位）`);
    return { ...result, items };
  },
  lookalikes: async ({ db, actor, apiKey, input, fetcher }) => {
    const result = await findLookalikes(apiKey, input, fetcher);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim().slice(0, 80) : '';
    const items = await enrichWithCrmMatches(db, result.items, projectId);
    await audit(db, actor, 'nox.lookalikes', projectId, `聚星标杆找相似 ${input.targetPlatform}（返回 ${items.length} 位）`);
    return { ...result, items };
  },
  profile: async ({ db, actor, apiKey, input, fetcher }) => {
    const result = await creatorProfile(apiKey, input, fetcher);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim().slice(0, 80) : '';
    const [enriched] = await enrichWithCrmMatches(db, [result.profile], projectId);
    await audit(db, actor, 'nox.profile', projectId, `聚星解锁达人主页 ${input.platform}（${enriched.name}）`);
    return { profile: enriched, credits: result.credits };
  },
  audience: async ({ db, actor, apiKey, input, fetcher }) => {
    const result = await creatorAudience(apiKey, input, fetcher);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim().slice(0, 80) : '';
    const [enriched] = await enrichWithCrmMatches(db, [result.profile], projectId);
    const topStr = result.audience.topCountryCode ? `${result.audience.topCountryCode} ${result.audience.topPct}%` : '未知';
    await audit(db, actor, 'nox.audience', projectId, `聚星核验达人受众 ${input.platform}（${enriched.name} · Top1 ${topStr}）`);
    return { profile: enriched, audience: result.audience, credits: result.credits };
  },
};

/** @param {Request} request
 * @param {string} operation
 * @param {{db: object, actor: object, apiKey?: string, deepseekApiKey?: string, deepseekModel?: string, fetcher?: typeof fetch, connections?: ReturnType<import('./integrations/runtime.mjs').createConnectionRuntime> | null}} options
 */
export async function handleNoxRequest(request, operation, {
  db, actor, apiKey = '', deepseekApiKey = '', deepseekModel = '', fetcher = fetch, connections = null,
}) {
  const url = new URL(request.url);
  try {
    if (!actor?.id) throw new CrmError('请先登录工作台。', 401);
    if (operation === 'status' && request.method === 'GET') {
      if(connections){
        const state=await connections.getConnectionStatus();
        const resolved=state.noxConfigured&&actor.role!=='viewer'?await connections.resolveActorCredentials(['nox']):null;
        const status=await noxStatus(resolved?.noxKey||'',resolved?.fetcher||fetcher);
        return json({...status,canSearch:actor.role!=='viewer',canPlan:actor.role!=='viewer'&&state.modelConfigured,modelConfigured:state.modelConfigured,requiredProviders:state.noxConfigured?[]:['nox']});
      }
      const status = await noxStatus(apiKey, fetcher);
      const modelConfigured = Boolean(deepseekApiKey && deepseekModel);
      return json({
        ...status,
        canSearch: actor.role !== 'viewer',
        canPlan: actor.role !== 'viewer' && modelConfigured,
        modelConfigured,
      });
    }
    if (request.method !== 'POST') return json({ message: '请求方法不支持。' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ message: '请求来源无效。' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ message: '请使用 JSON 格式。' }, 415);
    if (!Object.hasOwn(OPERATIONS, operation)) return json({ message: '接口不存在。' }, 404);
    if (actor.role === 'viewer') return json({ message: '仅查看角色不能执行聚星找人或策划。', code: 'FORBIDDEN' }, 403);
    const raw = await request.text();
    const limit = operation === 'plan' ? 16384 : 8192;
    if (raw.length > limit) return json({ message: '请求内容过长。' }, 413);
    let input;
    try { input = JSON.parse(raw); } catch { return json({ message: '请求参数格式无效。' }, 400); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return json({ message: '请求参数格式无效。' }, 400);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    if (!projectId || projectId.length > 80) throw new CrmError('请选择有效的合作项目。', 400);
    if (!db) throw new CrmError('团队数据库尚未就绪。', 503);
    const project = await db.prepare('SELECT id,owner_id FROM crm_projects WHERE id=?').bind(projectId).first();
    if (!project) throw new CrmError('合作项目不存在。', 404);
    if (actor.role !== 'admin' && project.owner_id !== actor.id) throw new CrmError('只有项目负责人或管理员可以为此项目找人。', 403);
    input = { ...input, projectId: project.id };
    if(connections){
      const resolved=await connections.resolveActorCredentials(operation==='plan'?['deepseek']:['nox']);
      apiKey=resolved.noxKey||'';deepseekApiKey=resolved.modelKey||'';deepseekModel=resolved.modelName||'';fetcher=resolved.fetcher;
    }
    const data = await OPERATIONS[operation]({ db, actor, apiKey, deepseekApiKey, deepseekModel, input, fetcher });
    return json(data);
  } catch (error) {
    if(error instanceof IntegrationError)return json({message:error.message,code:error.code,...error.details},error.status);
    if (error instanceof NoxError) return json({ message: error.message, code: error.code, actionUrl: error.actionUrl }, error.status);
    if (error instanceof CrmError) return json({ message: error.message, ...error.details }, error.status);
    logOperationalError({ scope: 'nox_http', operation, requestId: request.headers.get('cf-ray') || undefined, status: 500 }, error);
    return json({ message: '聚星服务暂时不可用，请稍后重试。', code: 'INTERNAL_ERROR' }, 500);
  }
}
