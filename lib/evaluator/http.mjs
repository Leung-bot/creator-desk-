import { CrmError } from '../crm.mjs';
import { logOperationalError } from '../error-log.mjs';
import { ScreeningError } from '../screening/contracts.mjs';
import { EvaluatorError } from './input.mjs';
import { getEvaluatorSample } from './service.mjs';
import { IntegrationError } from '../integrations/contracts.mjs';

const response = (body, status = 200) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
});

export async function handleEvaluatorRequest(request, { db, authenticate, runtime, clock = () => new Date() }) {
  try {
    if (request.method !== 'POST') return response({ message: '请使用 POST。' }, 405);
    if (request.headers.get('origin') !== new URL(request.url).origin) return response({ message: '请求来源无效。' }, 403);
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return response({ message: '请使用 JSON 格式。' }, 415);
    }
    if (!db) return response({ message: '团队数据库尚未就绪。' }, 503);
    const actor = await authenticate(db);
    const limit = 16000;
    if (Number(request.headers.get('content-length')) > limit) return response({ message: '测算参数过大。' }, 413);
    const raw = await request.text();
    if (raw.length > limit) return response({ message: '测算参数过大。' }, 413);
    let rawInput;
    try { rawInput = JSON.parse(raw); } catch { return response({ message: '数据格式不正确。' }, 400); }
    return response(await getEvaluatorSample({ db, actor, rawInput, runtime:typeof runtime==='function'?runtime(actor):runtime, clock }));
  } catch (error) {
    if(error instanceof IntegrationError)return response({message:error.message,code:error.code,...error.details},error.status);
    if (error instanceof EvaluatorError || error instanceof ScreeningError) {
      return response({ message: error.message, code: error.code }, error.status);
    }
    if (error instanceof CrmError) return response({ message: error.message }, error.status);
    logOperationalError({ scope: 'evaluator_http', requestId: request.headers.get('cf-ray'), status: 500 }, error);
    return response({ message: '暂时无法完成测算，请稍后重试。' }, 500);
  }
}
