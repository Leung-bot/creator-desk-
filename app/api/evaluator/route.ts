import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../chatgpt-auth';
import { authenticate } from '../../../lib/crm.mjs';
import { handleEvaluatorRequest } from '../../../lib/evaluator/http.mjs';

export const dynamic = 'force-dynamic';

export function POST(request: Request) {
  return handleEvaluatorRequest(request, {
    db: env.DB,
    authenticate: async (db: D1Database) => authenticate(db, await getChatGPTUser(), env.INITIAL_ADMIN_EMAIL || ''),
    runtime: {
      evaluatorApproved: env.YOUTUBE_EVALUATOR_ANALYTICS_APPROVED === 'true',
      youtubeKey: env.YOUTUBE_API_KEY || '',
      fetcher: fetch,
    },
  });
}
