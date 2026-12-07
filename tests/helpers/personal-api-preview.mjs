import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extname, resolve, sep } from 'node:path';
import { withScreeningDb } from './d1.mjs';
import { TEST_MASTER_KEY, fakeProviders } from './integrations.mjs';
import { operate, CrmError } from '../../lib/crm.mjs';
import { IntegrationError, ERROR_MESSAGES } from '../../lib/integrations/contracts.mjs';
import { ScreeningError } from '../../lib/screening/contracts.mjs';
import { handleIntegrationRequest } from '../../lib/integrations/http.mjs';
import { createConnectionRuntime } from '../../lib/integrations/runtime.mjs';
import { handleNoxRequest } from '../../lib/nox-http.mjs';
import { handleEvaluatorRequest } from '../../lib/evaluator/http.mjs';

// Loopback-only fixture server. It is outside app/ and never part of a production route.
// Every provider response is synthetic; the database disappears when the server stops.
export async function withPersonalApiPreview(fn, { port=0 }={}) {
  return withScreeningDb(async ctx => {
    const publicRoot=fileURLToPath(new URL('../../public/',import.meta.url));
    const fake=fakeProviders();
    const fetcher=async(input,init={})=>{
      const url=new URL(input),key=url.searchParams.get('key')||String(init.headers?.Authorization||'').replace(/^Bearer /,'');
      if(!key.startsWith('demo-'))throw new IntegrationError('PREVIEW_ONLY',400);
      return fake.fetcher(input,init);
    };
    const env={PROVIDER_CREDENTIALS_KEY:TEST_MASTER_KEY,INITIAL_ADMIN_EMAIL:ctx.admin.email};
    const siteId='local-personal-api-preview';
    const server=createServer(async(incoming,outgoing)=>{
      const origin=`http://127.0.0.1:${server.address().port}`;
      const url=new URL(incoming.url,origin);
      const actor=url.searchParams.get('previewUser')==='admin'||incoming.headers.cookie?.includes('preview-user=admin')?ctx.admin:ctx.actor;
      try {
        let length=0;const chunks=[];
        for await(const chunk of incoming){length+=chunk.length;if(length>500000)throw new CrmError('请求过大。',413);chunks.push(chunk);}
        const rawBody=chunks.length?Buffer.concat(chunks):null;
        const request=new Request(url,{method:incoming.method,headers:incoming.headers,...(rawBody?{body:rawBody}:{})});
        const runtime=createConnectionRuntime({db:ctx.db,actor,env,siteId,fetcher});
        let response;
        if(url.pathname.startsWith('/api/integrations')){
          const [, , , provider, suffix]=url.pathname.split('/');
          const operation=suffix||({GET:'list',PUT:'save',DELETE:'disconnect'}[request.method]);
          const describeConnections=async()=>({...(await runtime.describeConnections()),previewMode:true});
          const previewKeyCheck=((operation==='save'&&request.method==='PUT')||(operation==='models'&&request.method==='POST'))
            &&request.headers.get('origin')===origin&&request.headers.get('sec-fetch-site')!=='cross-site'
            &&request.headers.get('content-type')?.startsWith('application/json')
            &&Number(request.headers.get('content-length')||0)<=16384&&rawBody&&rawBody.length<=16384;
          let previewBlocked=false;
          if(previewKeyCheck){
            try{
              const parsed=JSON.parse(rawBody.toString('utf8'));
              if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&typeof parsed.apiKey==='string'){
                const trimmed=parsed.apiKey.trim();
                if(trimmed.length>0&&!trimmed.startsWith('demo-'))previewBlocked=true;
              }
            }catch{}
          }
          if(previewBlocked){
            response=Response.json(
              {message:ERROR_MESSAGES.PREVIEW_ONLY,code:'PREVIEW_ONLY'},
              {status:400,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}},
            );
          }else{
            response=await handleIntegrationRequest(request,{provider,operation},{db:ctx.db,actor,siteId,masterKey:TEST_MASTER_KEY,fetcher,describeConnections});
          }
        }else if(url.pathname==='/api/crm'){
          const read=request.method==='GET';
          if(!read&&request.headers.get('origin')!==origin)throw new CrmError('请求来源无效。',403);
          const body=read?{}:await request.json();
          const action=read?url.searchParams.get('action')||'state':body.action;
          const input=read?Object.fromEntries([...url.searchParams].filter(([key])=>key!=='action')):body.input;
          response=Response.json(await operate(ctx.db,actor,action,input,runtime));
        }else if(url.pathname.startsWith('/api/nox/')){
          response=await handleNoxRequest(request,url.pathname.split('/').at(-1),{db:ctx.db,actor,connections:runtime});
        }else if(url.pathname==='/api/evaluator'){
          response=await handleEvaluatorRequest(request,{db:ctx.db,authenticate:async()=>actor,runtime});
        }else if(url.pathname==='/api/mail/status'){
          response=Response.json({configured:false,mailbox:null});
        }else{
          const file=resolve(publicRoot,'.'+(url.pathname==='/'?'/workspace.html':url.pathname));
          if(!file.startsWith(publicRoot.replace(/\/$/,'')+sep))throw new CrmError('页面不存在。',404);
          const types={'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml'};
          if(!types[extname(file)])throw new CrmError('页面不存在。',404);
          let content=await readFile(file);
          if(extname(file)==='.html')content=Buffer.from(content.toString().replace('<div id="app">','<p class="notice integration-preview-banner">本地模拟验收（4187 模拟预览，非真实环境）· 请勿填写真实 API Key，仅输入 demo- 开头的测试 Key（如 demo-youtube-key）· 验证真实 Key 请前往 http://127.0.0.1:5173 · 停止后清空数据</p><div id="app">'));
          response=new Response(content,{headers:{'Content-Type':types[extname(file)]}});
        }
        const outHeaders=Object.fromEntries(response.headers);
        if(!outHeaders['cache-control'])outHeaders['cache-control']='no-store';
        outgoing.writeHead(response.status,{...outHeaders,...(url.searchParams.has('previewUser')?{'Set-Cookie':`preview-user=${actor.id===ctx.admin.id?'admin':'member'}; HttpOnly; SameSite=Strict; Path=/`}:{})});
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      }catch(error){
        const safe=error instanceof CrmError||error instanceof ScreeningError||error instanceof IntegrationError;
        outgoing.writeHead(safe?error.status:500,{'Content-Type':'application/json','Cache-Control':'no-store'});
        outgoing.end(JSON.stringify({message:safe?error.message:'本地验收请求未完成。',...(safe&&error.code?{code:error.code,...error.details}:{})}));
      }
    });
    await new Promise((done,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',done);});
    try{return await fn({url:`http://127.0.0.1:${server.address().port}`,projectId:ctx.project.id});}
    finally{server.closeAllConnections();await new Promise(done=>server.close(done));}
  });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  await withPersonalApiPreview(async({url,projectId})=>{
    console.log(`Local synthetic preview: ${url}/workspace.html#discovery/${projectId}`);
    console.log('Use demo-youtube-key / demo-deepseek-key / demo-nox-key. No real supplier requests.');
    await new Promise(done=>{process.once('SIGINT',done);process.once('SIGTERM',done);});
  },{port:Number(process.env.PERSONAL_API_PREVIEW_PORT||4187)});
}
