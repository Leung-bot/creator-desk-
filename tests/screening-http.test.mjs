import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { CrmError } from '../lib/crm.mjs';
import { logOperationalError } from '../lib/error-log.mjs';
import { ScreeningError } from '../lib/screening/contracts.mjs';
import { IntegrationError } from '../lib/integrations/contracts.mjs';
// Run the real handler, replacing only its host-specific imports.
const source=stripTypeScriptTypes(readFileSync(new URL('../app/api/crm/route.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replaceAll('export const ','const ')+'\n globalThis.handle=handle;';
function handler(operate,authenticate=async()=>({id:'actor'}),onError=()=>{}){
 const createConnectionRuntime=({env,actor,siteId})=>({actor,siteId,resolveActorCredentials:async()=>({youtubeKey:env.YOUTUBE_API_KEY,modelKey:env.DEEPSEEK_API_KEY,modelName:env.DEEPSEEK_MODEL})});
 const context={env:{DB:{},YOUTUBE_API_KEY:'yt-secret',DEEPSEEK_API_KEY:'model-secret',DEEPSEEK_MODEL:'server-model'},hosting:{project_id:'isolated-handler-test'},createConnectionRuntime,IntegrationError,getChatGPTUser:async()=>({userId:'authenticated'}),authenticate,operate,CrmError,ScreeningError,logOperationalError:(ctx,err)=>logOperationalError(ctx,err,onError),Response,URL,console:{error:onError},fetch:()=>{throw Error('network');}};
 vm.runInNewContext(source,context);return context.handle;
}
const post=(body,headers={})=>new Request('https://desk.example/api/crm',{method:'POST',headers:{origin:'https://desk.example','content-type':'application/json',...headers},body});
test('actual HTTP handler enforces POST boundary and GET whitelist before operation',async()=>{
 let calls=0;const handle=handler(async()=>{calls++;return {};});
 for(const [request,status] of [[post('{}',{origin:'https://evil.example'}),403],[post('{}',{'content-type':'text/plain'}),415],[post('{'),400],[post('null'),400],[post('[]'),400],[post('"str"'),400],[post('x'.repeat(500001)),413],[new Request('https://desk.example/api/crm?action=screening.advance'),404]])assert.equal((await handle(request)).status,status);
 assert.equal(calls,0);
});
test('actual authenticated handler wires server runtime and removes GET action from input',async()=>{
 let captured;const handle=handler(async(...args)=>{captured=args;return {ok:true};});
 const res=await handle(new Request('https://desk.example/api/crm?action=screening.get&run_id=test'));
 assert.equal(res.status,200);assert.equal(captured[1].id,'actor');assert.equal(captured[2],'screening.get');assert.deepEqual({...captured[3]},{run_id:'test'});
 const resolved=await captured[4].resolveActorCredentials();assert.equal(resolved.youtubeKey,'yt-secret');assert.equal(resolved.modelKey,'model-secret');assert.equal(resolved.modelName,'server-model');assert.equal(captured[4].actor.id,'actor');assert.equal(captured[4].siteId,'isolated-handler-test');
 await handle(post(JSON.stringify({action:'screening.status',input:{runtime:{modelKey:'attacker'}}})));assert.equal((await captured[4].resolveActorCredentials()).modelKey,'model-secret');
 assert.equal(res.headers.get('cache-control'),'no-store');
});
test('handler maps safe ScreeningError and hides generic provider details',async()=>{
 const logged=[];
 const known=await handler(async()=>{throw new ScreeningError('CONFIG_REQUIRED','请配置服务。',503);})(post('{"action":"screening.create"}'));
 assert.equal(known.status,503);assert.deepEqual(await known.json(),{code:'CONFIG_REQUIRED',message:'请配置服务。'});
 const unknown=await handler(async()=>{throw Error('provider-secret raw conversation');},undefined,(label,entry)=>logged.push({label,entry}))(post('{"action":"screening.create","input":{"request_id":"sk-test-secret-123"}}',{'cf-ray':'9a1b2c3d4e5f6a7b-SJC','x-request-id':'sk-client-header-999'}));
 assert.equal(unknown.status,500);assert.ok(!JSON.stringify(await unknown.json()).includes('secret'));
 assert.equal(logged.length,1);
 assert.deepEqual(logged[0].entry,{scope:'crm_http',action:'screening.create',requestId:'9a1b2c3d4e5f6a7b-SJC',status:500,errorName:'Error'});
 assert.ok(!JSON.stringify(logged).includes('provider-secret'));
 assert.ok(!JSON.stringify(logged).includes('raw conversation'));
 assert.ok(!JSON.stringify(logged).includes('sk-test-secret-123'));
 assert.ok(!JSON.stringify(logged).includes('sk-client-header-999'));
 const denied=await handler(async()=>assert.fail(),async()=>{throw new CrmError('请先登录。',401);})(post('{}'));assert.equal(denied.status,401);
});

test('new adapter statuses stay distinct while returned task snapshots remain HTTP success',async()=>{
 for(const [code,status] of [['MODEL_RATE_LIMIT',429],['MODEL_AUTH_ERROR',502],['YOUTUBE_TIMEOUT',504]]){
  const response=await handler(async()=>{throw new ScreeningError(code,'安全提示',status);})(post('{}'));
  assert.equal(response.status,status);assert.equal((await response.json()).code,code);
 }
 const response=await handler(async()=>({status:'paused',candidates:[{stage:'failed',body:{errorCode:'MODEL_RATE_LIMIT'}}]}))(post('{}'));
 assert.equal(response.status,200);assert.equal((await response.json()).status,'paused');
});

test('discovery mutations remain POST-only and discovery checkpoints return ordinary private JSON',async()=>{
 let calls=0;const handle=handler(async()=>{calls++;return {sourceType:'discover',status:'discovering',discovery:{searchCalls:{reserved:1,remaining:4}}};});
 for(const action of ['screening.confirm_discovery','screening.resolve_discovery'])assert.equal((await handle(new Request('https://desk.example/api/crm?action='+action))).status,404);
 assert.equal(calls,0);
 const response=await handle(post(JSON.stringify({action:'screening.confirm_discovery',input:{run_id:'task'}})));
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).discovery.searchCalls.remaining,4);assert.equal(calls,1);
});
