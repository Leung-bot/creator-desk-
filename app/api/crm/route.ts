import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../chatgpt-auth';
import { authenticate, operate, CrmError } from '../../../lib/crm.mjs';
import { ScreeningError } from '../../../lib/screening/contracts.mjs';
export const dynamic = 'force-dynamic';
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const initialAdminEmail='ngocvyngo794@gmail.com';
async function handle(request:Request){
  try{
    const db=(env as unknown as {DB:D1Database}).DB;
    if(!db)return json({message:'团队数据库尚未就绪，请稍后刷新。'},503);
    const serverEnv=env as unknown as {YOUTUBE_API_KEY?:string,DEEPSEEK_API_KEY?:string,DEEPSEEK_MODEL?:string};
    const runtime={youtubeKey:serverEnv.YOUTUBE_API_KEY||'',modelKey:serverEnv.DEEPSEEK_API_KEY||'',modelName:serverEnv.DEEPSEEK_MODEL||'',fetcher:fetch};
    const actor=await authenticate(db,await getChatGPTUser(),initialAdminEmail);
    if(request.method==='GET'){
      const url=new URL(request.url),action=url.searchParams.get('action')||'state';
      if(!['state','activities','project.activities','audit','screening.status','screening.list','screening.get'].includes(action))return json({message:'接口不存在。'},404);
      url.searchParams.delete('action');
      return json(await operate(db,actor,action,Object.fromEntries(url.searchParams),runtime));
    }
    if(request.headers.get('origin')!==new URL(request.url).origin)return json({message:'请求来源无效。'},403);
    if(!request.headers.get('content-type')?.startsWith('application/json'))return json({message:'请使用 JSON 格式。'},415);
    const raw=await request.text();if(raw.length>500000)return json({message:'数据过大，请分批导入。'},413);
    let body;try{body=JSON.parse(raw);}catch{return json({message:'数据格式不正确。'},400);}
    if(!body||typeof body!=='object'||Array.isArray(body))return json({message:'数据格式不正确。'},400);
    return json(await operate(db,actor,body.action,body.input??{},runtime));
  }catch(e){
    if(e instanceof ScreeningError)return json({message:e.message,code:e.code},e.status);
    if(e instanceof CrmError)return json({message:e.message,...e.details},e.status);
    if(e instanceof Error&&e.message.includes('UNIQUE constraint failed'))return json({message:'同事刚刚创建了相同记录，请刷新后查看。'},409);
    console.error('CRM operation failed',e instanceof Error?e.name:'unknown');
    return json({message:'暂时无法完成操作，请刷新后重试。'},500);
  }
}
export const GET=handle;export const POST=handle;
