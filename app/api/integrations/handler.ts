import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../chatgpt-auth';
import { authenticate, CrmError } from '../../../lib/crm.mjs';
import { handleIntegrationRequest } from '../../../lib/integrations/http.mjs';
import hosting from '../../../.openai/hosting.json';
import { createConnectionRuntime } from '../../../lib/integrations/runtime.mjs';

export async function handle(request:Request,provider?:string,operation='list'){
  try{
    if(!env.DB)return Response.json({message:'团队数据库尚未就绪。'},{status:503,headers:{'Cache-Control':'no-store'}});
    const actor=await authenticate(env.DB,await getChatGPTUser(),env.INITIAL_ADMIN_EMAIL||'');
    const connections=createConnectionRuntime({db:env.DB,actor,env,siteId:hosting.project_id});
    return handleIntegrationRequest(request,{provider,operation},{db:env.DB,actor,masterKey:(env.PROVIDER_CREDENTIALS_KEY||'').trim(),siteId:hosting.project_id,describeConnections:connections.describeConnections});
  }catch(error){return Response.json({message:error instanceof CrmError?error.message:'个人 API 服务暂不可用。'},{status:error instanceof CrmError?error.status:500,headers:{'Cache-Control':'private, no-store'}});}
}
