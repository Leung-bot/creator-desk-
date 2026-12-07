import { IntegrationError } from './contracts.mjs';
import { integrationOperation } from './service.mjs';
import { logOperationalError } from '../error-log.mjs';

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(value,status=200,extra={})=>Response.json(value,{status,headers:{...headers,...extra}});
async function body(request){
  if(!request.headers.get('content-type')?.startsWith('application/json'))throw new IntegrationError('INVALID_INPUT',415);
  if(Number(request.headers.get('content-length')||0)>16384)throw new IntegrationError('INVALID_INPUT',413);
  const reader=request.body?.getReader();const chunks=[];let length=0;
  if(reader)while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>16384){await reader.cancel();throw new IntegrationError('INVALID_INPUT',413);}chunks.push(value);}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  try{return JSON.parse(new TextDecoder().decode(bytes));}catch{throw new IntegrationError('INVALID_INPUT',422);}
}
/** @param {Request} request @param {{provider?:string,operation?:string}} selector */
export async function handleIntegrationRequest(request,{provider,operation='list'}={},runtime={}){
  try{
    const method={list:'GET',save:'PUT',disconnect:'DELETE',verify:'POST',models:'POST'}[operation];
    if(!method||request.method!==method)return json({message:'请求方法不支持。'},405,{Allow:method||'GET'});
    if(request.method!=='GET'&&(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site'))throw new IntegrationError('SOURCE_INVALID',403);
    const input=request.method==='GET'?{}:await body(request);
    return json(await integrationOperation({...runtime,provider,operation,input}));
  }catch(error){
    if(error instanceof IntegrationError)return json({message:error.message,code:error.code,...error.details},error.status,error.details.retryAfter?{'Retry-After':String(error.details.retryAfter)}:{});
    logOperationalError({scope:'integrations_http',operation,status:500},error);
    return json({message:'个人 API 操作暂时无法完成，请稍后重试。',code:'UPSTREAM_UNAVAILABLE'},500);
  }
}
