import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../chatgpt-auth';
import { authenticate } from '../../../lib/crm.mjs';
import { handleEvaluatorRequest } from '../../../lib/evaluator/http.mjs';
import { createConnectionRuntime } from '../../../lib/integrations/runtime.mjs';
import hosting from '../../../.openai/hosting.json';

export const dynamic = 'force-dynamic';

export function POST(request: Request) {
  return handleEvaluatorRequest(request, {
    db: env.DB,
    authenticate: async (db: D1Database) => authenticate(db, await getChatGPTUser(), env.INITIAL_ADMIN_EMAIL || ''),
    runtime:(actor:Awaited<ReturnType<typeof authenticate>>)=>createConnectionRuntime({db:env.DB,actor,env,siteId:hosting.project_id}),
  });
}
