import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../../chatgpt-auth';
import { authenticate, CrmError } from '../../../../lib/crm.mjs';
import { handleNoxRequest } from '../../../../lib/nox-http.mjs';

export const dynamic = 'force-dynamic';

async function handle(request: Request, context: { params: Promise<{ operation: string }> }) {
  try {
    const runtime = env as unknown as Cloudflare.Env;
    if (!runtime.DB) {
      return Response.json(
        { message: '团队数据库尚未就绪。' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    const actor = await authenticate(runtime.DB, await getChatGPTUser(), runtime.INITIAL_ADMIN_EMAIL || '');
    return handleNoxRequest(request, (await context.params).operation, {
      db: runtime.DB,
      actor,
      apiKey: runtime.NOXINFLUENCER_API_KEY || '',
      deepseekApiKey: runtime.DEEPSEEK_API_KEY || '',
      deepseekModel: runtime.DEEPSEEK_MODEL || '',
    });
  } catch (error) {
    return Response.json(
      { message: error instanceof CrmError ? error.message : '聚星服务暂时不可用。' },
      { status: error instanceof CrmError ? error.status : 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}

export const GET = handle;
export const POST = handle;
