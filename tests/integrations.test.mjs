import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withScreeningDb } from './helpers/d1.mjs';
import { TEST_MASTER_KEY,fakeProviders,fakeClock,latch } from './helpers/integrations.mjs';
import { integrationOperation } from '../lib/integrations/service.mjs';
import { decryptCredential } from '../lib/integrations/credentials.mjs';
import { readConnection } from '../lib/integrations/store.mjs';
import { operate } from '../lib/crm.mjs';
import { seal,unseal } from '../lib/gmail.mjs';
import { verifyProvider, readDeepSeekModels } from '../lib/integrations/providers.mjs';
import { IntegrationError } from '../lib/integrations/contracts.mjs';
import { createConnectionRuntime } from '../lib/integrations/runtime.mjs';

const key='fake-youtube-alice-key';
function runtime(db,actor,extra={}){return {db,actor,masterKey:TEST_MASTER_KEY,siteId:'local-isolated-site',...extra};}
const rejected=code=>error=>error.code===code;
const save=(r,provider='youtube',apiKey=key,expectedVersion=0)=>integrationOperation({...r,operation:'save',provider,input:{apiKey,expectedVersion}});

test('verification distinguishes quota, bad keys, permissions, timeouts and malformed provider bodies without echoing raw errors',async()=>{
  for(const [status,payload,code,expectedStatus] of [
    [403,{error:{errors:[{reason:'quotaExceeded'}]},secret:key},'QUOTA_EXHAUSTED',502],
    [400,{error:{details:[{reason:'API_KEY_INVALID'}]},secret:key},'KEY_REJECTED',502],
    [400,{error:{details:[{reason:'API_KEY_EXPIRED'}]},secret:key},'KEY_REJECTED',502],
    [403,{error:{errors:[{reason:'rateLimitExceeded'}]},secret:key},'RATE_LIMITED',429],
    [403,{error:{errors:[{reason:'accessNotConfigured'}]},secret:key},'PERMISSION_DENIED',502],
    [429,{secret:key},'RATE_LIMITED',429],
  ])await assert.rejects(verifyProvider({provider:'youtube',apiKey:key,fetcher:async()=>Response.json(payload,{status})}),error=>error.code===code&&error.status===expectedStatus&&!JSON.stringify(error).includes(key));
  for(const provider of ['youtube','deepseek','nox']){
    await assert.rejects(verifyProvider({provider,apiKey:key,fetcher:async()=>{throw new DOMException(key,'TimeoutError');}}),error=>error.code==='TIMEOUT'&&!JSON.stringify(error).includes(key));
    const broken=()=>new Response(new ReadableStream({start(controller){controller.error(new DOMException(key,'AbortError'));}}));
    await assert.rejects(verifyProvider({provider,apiKey:key,fetcher:async()=>broken()}),error=>error.code==='TIMEOUT'&&!JSON.stringify(error).includes(key));
  }
  await assert.rejects(verifyProvider({provider:'deepseek',apiKey:key,fetcher:async()=>new Response('not json')}),rejected('INVALID_RESPONSE'));
  await assert.rejects(verifyProvider({provider:'youtube',apiKey:key,fetcher:async()=>{throw new IntegrationError('PREVIEW_ONLY',400);}}),error=>error.code==='PREVIEW_ONLY'&&error.status===400);
  let dsHeaders=null;
  const models=await readDeepSeekModels({apiKey:key,fetcher:async(_url,init)=>{dsHeaders=init.headers;return Response.json({data:[{id:'deepseek-chat',name:null}]});}});
  assert.equal(dsHeaders.Accept,'application/json');
  assert.deepEqual(models,[{id:'deepseek-chat',name:'deepseek-chat'}]);
  for(const [status,code,expectedStatus] of [[401,'KEY_REJECTED',502],[403,'PERMISSION_DENIED',502],[429,'RATE_LIMITED',429]]){
    await assert.rejects(verifyProvider({provider:'nox',apiKey:key,fetcher:async()=>new Response('<html>gateway error</html>',{status})}),error=>error.code===code&&error.status===expectedStatus);
  }
  await assert.rejects(verifyProvider({provider:'nox',apiKey:key,fetcher:async()=>new Response('<html>ok but not json</html>',{status:200})}),error=>error.code==='INVALID_RESPONSE'&&error.status===502);
});

test('the prior main-branch mail ciphertext remains readable and mail errors retain their wording',async()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/legacy-mail-cipher.json',import.meta.url),'utf8'));
  assert.deepEqual(await unseal(fixture.ciphertext,fixture.secret,fixture.context),fixture.value);
  assert.deepEqual(await unseal(await seal(fixture.value,fixture.secret,fixture.context),fixture.secret,fixture.context),fixture.value);
  await assert.rejects(seal({},'bad','context'),error=>error.message==='邮箱加密配置尚未就绪，请联系管理员。');
  await assert.rejects(unseal(fixture.ciphertext,'bad',fixture.context),error=>error.message==='邮箱保存的数据无法解密，请联系管理员检查加密配置。');
});
test('a saved personal key is encrypted and never returned through metadata or audit',()=>withScreeningDb(async({db,sqlite,actor})=>{
  const fake=fakeProviders(),r=runtime(db,actor,{fetcher:fake.fetcher});
  const saved=await save(r);assert.equal(saved.connection.status,'verified');assert.equal(saved.connection.credentialRevision,1);
  const row=await readConnection(db,actor.id,'youtube');assert.ok(row.credential_cipher);assert.ok(!row.credential_cipher.includes(key));
  assert.equal((await decryptCredential({row,masterKey:TEST_MASTER_KEY,siteId:r.siteId})).apiKey,key);
  const metadata=await integrationOperation({...r,operation:'list'});assert.ok(!JSON.stringify(metadata).includes(key));assert.ok(!JSON.stringify(metadata).includes('credential_cipher'));
  assert.equal(metadata.connections.find(c=>c.provider==='youtube').keyHint,'••••-key');
  assert.ok(!JSON.stringify(sqlite.prepare('SELECT * FROM crm_audit').all()).includes(key));
  assert.equal(fake.calls.length,1);assert.equal(fake.calls[0].method,'GET');
}));
test('encryption binds a key to its member, provider and site with API-specific errors',()=>withScreeningDb(async({db,actor})=>{
  const fake=fakeProviders(),r=runtime(db,actor,{fetcher:fake.fetcher});await save(r);
  const row=await readConnection(db,actor.id,'youtube');
  for(const changed of [{...row,owner_id:'another-member'},{...row,provider:'deepseek'},{...row,id:'another-connection'}])await assert.rejects(decryptCredential({row:changed,masterKey:TEST_MASTER_KEY,siteId:r.siteId}),error=>error.code==='CREDENTIAL_UNREADABLE'&&!error.message.includes('邮箱'));
  await assert.rejects(decryptCredential({row,masterKey:TEST_MASTER_KEY,siteId:'different-site'}),rejected('CREDENTIAL_UNREADABLE'));
  await assert.rejects(save(runtime(db,actor,{masterKey:'invalid',fetcher:fake.fetcher})),error=>error.code==='KEYSTORE_UNAVAILABLE'&&!error.message.includes('邮箱'));
}));
test('members cannot read or replace another member connection and viewers cannot verify',()=>withScreeningDb(async({db,admin,actor,viewer})=>{
  const fake=fakeProviders(),r=runtime(db,actor,{fetcher:fake.fetcher});await save(r);
  const other=await integrationOperation({...runtime(db,admin,{fetcher:fake.fetcher}),operation:'list'});
  assert.equal(other.connections.find(c=>c.provider==='youtube').status,'missing');
  await assert.rejects(integrationOperation({...r,operation:'save',provider:'youtube',input:{apiKey:key,expectedVersion:1,ownerId:admin.id}}),rejected('INVALID_INPUT'));
  await assert.rejects(save(runtime(db,viewer,{fetcher:fake.fetcher})),rejected('FORBIDDEN'));
  await assert.rejects(save(runtime(db,null,{fetcher:fake.fetcher})),rejected('LOGIN_REQUIRED'));
  assert.equal(fake.calls.length,1);
}));
test('verification cooldown is persisted per member across providers and not shared with other members',()=>withScreeningDb(async({db,admin,actor})=>{
  const fake=fakeProviders(),time=fakeClock(),r=runtime(db,actor,{fetcher:fake.fetcher,clock:time.clock});await save(r);
  await assert.rejects(save(r,'deepseek','fake-deepseek-alice-key'),error=>error.code==='RATE_LIMITED'&&error.details.retryAfter===5);
  await save(runtime(db,admin,{fetcher:fake.fetcher,clock:time.clock}),'deepseek','fake-deepseek-admin-key');
  time.tick();const ds=await save(r,'deepseek','fake-deepseek-alice-key');assert.equal(ds.connection.model,'deepseek-flash');
  assert.equal(fake.calls.length,3);
}));
test('a failed replacement keeps the old key, version and verification state',()=>withScreeningDb(async({db,actor})=>{
  const fake=fakeProviders(),time=fakeClock(),r=runtime(db,actor,{fetcher:fake.fetcher,clock:time.clock});const first=await save(r);const before=await readConnection(db,actor.id,'youtube');time.tick();
  await assert.rejects(save(r,'youtube','invalid-replacement-key',first.connection.version),rejected('KEY_REJECTED'));
  const after=await readConnection(db,actor.id,'youtube');assert.equal(after.credential_cipher,before.credential_cipher);assert.equal(after.version,before.version);assert.equal(after.status,'verified');
}));
test('disconnect clears the encrypted key and cannot be undone by a late first-time verification',()=>withScreeningDb(async({db,actor})=>{
  const held=latch();const fake=fakeProviders({beforeResponse:async()=>{held.entered();await held.gate;}});
  const r=runtime(db,actor,{fetcher:fake.fetcher});const pending=save(r);await held.ready;
  await integrationOperation({...r,operation:'disconnect',provider:'youtube',input:{expectedVersion:0}});held.release();
  await assert.rejects(pending,rejected('CONFLICT'));
  const row=await readConnection(db,actor.id,'youtube');assert.equal(row.status,'disconnected');assert.equal(row.credential_cipher,null);assert.equal(row.key_hint,'');
}));
test('a stale browser cannot replace a newer key and repeated disconnect remains idempotent',()=>withScreeningDb(async({db,actor})=>{
  const fake=fakeProviders(),time=fakeClock(),r=runtime(db,actor,{fetcher:fake.fetcher,clock:time.clock});const first=await save(r);time.tick();const next=await save(r,'youtube','fake-youtube-new-key',first.connection.version);
  await assert.rejects(save(r,'youtube','fake-stale-key',first.connection.version),rejected('CONFLICT'));
  const disconnected=await integrationOperation({...r,operation:'disconnect',provider:'youtube',input:{expectedVersion:next.connection.version}});
  const again=await integrationOperation({...r,operation:'disconnect',provider:'youtube',input:{expectedVersion:next.connection.version}});assert.equal(again.connection.version,disconnected.connection.version);
  assert.equal(fake.calls.length,2);
}));
test('late revalidation cannot restore an earlier key or overwrite its replacement',()=>withScreeningDb(async({db,actor})=>{
  const time=fakeClock(),initial=fakeProviders(),r=runtime(db,actor,{fetcher:initial.fetcher,clock:time.clock});const first=await save(r);time.tick();
  const held=latch(),delayed=fakeProviders({beforeResponse:async()=>{held.entered();await held.gate;}});
  const pending=integrationOperation({...r,fetcher:delayed.fetcher,operation:'verify',provider:'youtube',input:{expectedVersion:first.connection.version}});await held.ready;time.tick();
  const replacement=await save(r,'youtube','fake-youtube-replaced-key',first.connection.version);held.release();await assert.rejects(pending,rejected('CONFLICT'));
  const row=await readConnection(db,actor.id,'youtube');assert.equal(row.version,replacement.connection.version);assert.equal((await decryptCredential({row,masterKey:TEST_MASTER_KEY,siteId:r.siteId})).apiKey,'fake-youtube-replaced-key');
}));
test('Nox connection verification reads only quota and pricing using the personal key',()=>withScreeningDb(async({db,actor})=>{
  const fake=fakeProviders(),r=runtime(db,actor,{fetcher:fake.fetcher});const saved=await save(r,'nox','fake-nox-alice-key');
  assert.equal(saved.connection.checks.remaining,40);assert.deepEqual(fake.calls.map(c=>c.path).sort(),['/api/v1/pricing/tools','/api/v1/quota']);
  assert.ok(fake.calls.every(c=>c.method==='GET'&&c.key==='fake-nox-alice-key'));
}));
test('reverification errors update only the checked version and disclose no provider body',()=>withScreeningDb(async({db,actor})=>{
  const fake=fakeProviders(),time=fakeClock(),r=runtime(db,actor,{fetcher:fake.fetcher,clock:time.clock});const first=await save(r);time.tick();
  await assert.rejects(integrationOperation({...r,operation:'verify',provider:'youtube',input:{expectedVersion:first.connection.version},fetcher:async()=>Response.json({private:key},{status:403})}),error=>error.code==='PERMISSION_DENIED'&&!JSON.stringify(error.details).includes(key));
  const row=await readConnection(db,actor.id,'youtube');assert.equal(row.status,'needs_attention');assert.equal(row.credential_revision,first.connection.credentialRevision);
}));
test('unknown models require a selection and no upstream model can reflect a full key',()=>withScreeningDb(async({db,actor})=>{
  const time=fakeClock();const fake=fakeProviders({models:['unrecognized-model']}),r=runtime(db,actor,{fetcher:fake.fetcher,clock:time.clock});
  await assert.rejects(save(r,'deepseek','fake-deepseek-key'),error=>error.code==='MODEL_SELECTION_REQUIRED'&&error.details.models[0].id==='unrecognized-model');
  time.tick();const reflected=runtime(db,actor,{clock:time.clock,fetcher:async()=>Response.json({data:[{id:'fake-reflected-secret',name:'fake-reflected-secret'}]})});
  await assert.rejects(save(reflected,'deepseek','fake-reflected-secret'),rejected('INVALID_RESPONSE'));
}));
test('credential management does not alter manual CRM operations or synthetic screening',()=>withScreeningDb(async({db,actor,project})=>{
  const r=runtime(db,actor,{masterKey:''});const state=await integrationOperation({...r,operation:'list'});assert.equal(state.storageReady,false);
  const trimmed=await createConnectionRuntime({db,actor,env:{PROVIDER_CREDENTIALS_KEY:`  ${TEST_MASTER_KEY} \n`}}).describeConnections();
  assert.equal(trimmed.storageReady,true);
  const crm=await operate(db,actor,'state');assert.ok(crm.projects.some(p=>p.id===project.id));
}));
