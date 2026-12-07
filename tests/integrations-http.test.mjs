import test from 'node:test';
import assert from 'node:assert/strict';
import { withScreeningDb } from './helpers/d1.mjs';
import { fakeProviders,TEST_MASTER_KEY } from './helpers/integrations.mjs';
import { handleIntegrationRequest } from '../lib/integrations/http.mjs';

const url='https://local.test/api/integrations/youtube';
const req=(method,body,headers={})=>new Request(url,{method,headers:{origin:'https://local.test','content-type':'application/json',...headers},...(method==='GET'?{}:{body:typeof body==='string'?body:JSON.stringify(body)})});
test('connection HTTP rejects unauthenticated, cross-origin and oversized requests without calling providers',()=>withScreeningDb(async({db,actor})=>{
  const fake=fakeProviders(),runtime={db,actor,masterKey:TEST_MASTER_KEY,siteId:'local',fetcher:fake.fetcher};
  const guest=await handleIntegrationRequest(req('GET'),{operation:'list'},{...runtime,actor:null});assert.equal(guest.status,401);
  const cross=await handleIntegrationRequest(req('PUT',{apiKey:'fake-test-key',expectedVersion:0},{origin:'https://other.test'}),{provider:'youtube',operation:'save'},runtime);assert.equal(cross.status,403);
  const large=await handleIntegrationRequest(req('PUT','x'.repeat(16385)),{provider:'youtube',operation:'save'},runtime);assert.equal(large.status,413);
  const malformed=await handleIntegrationRequest(req('PUT','{invalid'),{provider:'youtube',operation:'save'},runtime);assert.equal(malformed.status,422);
  const wrong=await handleIntegrationRequest(req('PUT',{apiKey:'fake-test-key',expectedVersion:0,ownerId:'someone-else'}),{provider:'youtube',operation:'save'},runtime);assert.equal(wrong.status,422);
  assert.equal(fake.calls.length,0);
}));
test('HTTP responses include no credential and return durable cooldown instructions',()=>withScreeningDb(async({db,actor})=>{
  const fake=fakeProviders(),runtime={db,actor,masterKey:TEST_MASTER_KEY,siteId:'local',fetcher:fake.fetcher,clock:()=>1700000000000};
  const input={apiKey:'fake-private-user-key',expectedVersion:0};
  const first=await handleIntegrationRequest(req('PUT',input),{provider:'youtube',operation:'save'},runtime);assert.equal(first.status,200);assert.match(first.headers.get('cache-control'),/no-store/);assert.ok(!(await first.text()).includes(input.apiKey));
  const limited=await handleIntegrationRequest(req('PUT',input),{provider:'deepseek',operation:'save'},runtime);assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'5');
  const result=await limited.json();assert.equal(result.code,'RATE_LIMITED');assert.ok(!JSON.stringify(result).includes(input.apiKey));
}));
