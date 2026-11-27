import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../chatgpt-auth';
import { authenticate, CrmError } from '../../../lib/crm.mjs';
import { handleBackupRequest } from '../../../lib/backup.mjs';
import hosting from '../../../.openai/hosting.json';
export const dynamic='force-dynamic';
export async function GET(request:Request){
  try{
    const runtime=env as unknown as {DB:D1Database;MAIL_ENCRYPTION_KEY?:string;INITIAL_ADMIN_EMAIL?:string};
    if(!runtime.DB)return Response.json({message:'团队数据库尚未就绪。'},{status:503,headers:{'Cache-Control':'private, no-store'}});
    const actor=await authenticate(runtime.DB,await getChatGPTUser(),runtime.INITIAL_ADMIN_EMAIL||'');
    return handleBackupRequest(request,{db:runtime.DB,actor,encryptionKey:runtime.MAIL_ENCRYPTION_KEY||'',siteId:hosting.project_id});
  }catch(e){return Response.json({message:e instanceof CrmError?e.message:'暂时无法生成备份。'},{status:e instanceof CrmError?e.status:500,headers:{'Cache-Control':'private, no-store'}});}
}
