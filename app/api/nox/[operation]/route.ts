import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../../chatgpt-auth';
import { NoxError, noxRequest, searchCreators, creatorProfile } from '../../../../lib/nox.mjs';

export const dynamic = 'force-dynamic';
const json = (value: unknown, status = 200) => Response.json(value, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});

async function handle(request: Request) {
  try {
    const user = await getChatGPTUser();
    if (!user) return json({ message: '请先登录工作台，再连接聚星。', code: 'SIGN_IN_REQUIRED' }, 401);
    const key = (env as unknown as Record<string, string>).NOXINFLUENCER_API_KEY;
    const operation = new URL(request.url).pathname.split('/').at(-1);
    if (operation === 'status' && request.method === 'GET') {
      if (!key) return json({ connected: false, code: 'NOT_CONFIGURED' });
      const quota = await noxRequest(key, '/api/v1/quota');
      const pricing = await noxRequest(key, '/api/v1/pricing/tools');
      const prices = (pricing.data?.items || []) as { action: string; unit_credit: number }[];
      return json({
        connected: true, remaining: quota.data?.remaining_credit ?? null,
        searchPrice: prices.find(p => p.action === 'creator_search')?.unit_credit ?? null,
        profilePrice: prices.find(p => p.action === 'creator_profile')?.unit_credit ?? null,
        checkedAt: new Date().toISOString()
      });
    }
    if (request.method !== 'POST' || !['search', 'profile'].includes(operation || ''))
      return json({ message: '接口不存在。' }, 404);
    if (request.headers.get('origin') !== new URL(request.url).origin)
      return json({ message: '请求来源无效。' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      return json({ message: '请求格式无效。' }, 415);
    const raw = await request.text();
    if (raw.length > 4096) return json({ message: '搜索条件过长。' }, 413);
    let input;
    try { input = JSON.parse(raw); } catch { return json({ message: '搜索条件格式无效。' }, 400); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return json({ message: '请求格式无效。' }, 400);
    return json(operation === 'search' ? await searchCreators(key, input) : await creatorProfile(key, input));
  } catch (error) {
    if (error instanceof NoxError) return json({ message: error.message, code: error.code, actionUrl: error.actionUrl }, error.status);
    return json({ message: '服务暂时不可用，请稍后重试。', code: 'INTERNAL_ERROR' }, 500);
  }
}
export const GET = handle;
export const POST = handle;
