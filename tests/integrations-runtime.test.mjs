import test from 'node:test';
import assert from 'node:assert/strict';
import { withScreeningDb } from './helpers/d1.mjs';
import { TEST_MASTER_KEY, fakeProviders, fakeClock } from './helpers/integrations.mjs';
import { integrationOperation } from '../lib/integrations/service.mjs';
import { createConnectionRuntime } from '../lib/integrations/runtime.mjs';
import { readConnection } from '../lib/integrations/store.mjs';
import { authenticate, operate } from '../lib/crm.mjs';
import { handleNoxRequest } from '../lib/nox-http.mjs';
import { getEvaluatorSample } from '../lib/evaluator/service.mjs';
import { BACKUP_TABLES } from '../lib/backup.mjs';

const siteId = 'local-isolated-site';
const channelId = 'UC' + 'X'.repeat(22);
const rubric = { product:'Speaker', content_goal:'Outdoor tests', target_markets:[], target_languages:[], explicit_requirements:[], unknowns:[] };
const rejected = code => error => error.code === code;
const invoke = (ctx, actor, runtime, action, input) => operate(ctx.db, actor, 'screening.' + action, input, runtime);

function harness(ctx) {
  const time = fakeClock(), verification = fakeProviders();
  const env = { PROVIDER_CREDENTIALS_KEY:TEST_MASTER_KEY, INITIAL_ADMIN_EMAIL:ctx.admin.email, YOUTUBE_API_KEY:'fake-owner-youtube-key', DEEPSEEK_API_KEY:'fake-owner-model-key', DEEPSEEK_MODEL:'deepseek-flash', NOXINFLUENCER_API_KEY:'fake-owner-nox-key', YOUTUBE_EVALUATOR_ANALYTICS_APPROVED:'true' };
  const config = actor => ({ db:ctx.db, actor, siteId, masterKey:TEST_MASTER_KEY, fetcher:verification.fetcher, clock:time.clock });
  return {
    env, verification,
    runtime:(actor, fetcher, extra={}) => createConnectionRuntime({ db:ctx.db, actor, env:{...env,...extra}, siteId, fetcher }),
    async connect(actor, provider, key = `fake-${actor.id}-${provider}-key`, model) {
      time.tick(); const row = await readConnection(ctx.db, actor.id, provider);
      return integrationOperation({ ...config(actor), operation:'save', provider, input:{ apiKey:key, expectedVersion:row?.version||0, ...(model ? {model} : {}) } });
    },
    async disconnect(actor, provider) {
      const row = await readConnection(ctx.db, actor.id, provider);
      return integrationOperation({ ...config(actor), operation:'disconnect', provider, input:{expectedVersion:row?.version||0} });
    },
  };
}
function workload({beforeResponse} = {}) {
  const calls = [];
  const fetcher = async (raw, init={}) => {
    const url=new URL(raw), endpoint=url.pathname.split('/').at(-1);
    calls.push({ origin:url.origin, endpoint, key:url.searchParams.get('key') || String(init.headers?.Authorization||'').replace(/^Bearer /,''), model:init.body ? JSON.parse(init.body).model : undefined });
    assert.equal(init.redirect,'manual');
    await beforeResponse?.({url,init});
    if(url.origin === 'https://api.deepseek.com') {
      const body=JSON.parse(init.body), noxPlan=body.messages[0].content.includes('NoxInfluencer');
      const output=noxPlan ? {lanes:[{label:'户外评测',keywords:['outdoor speaker review'],rationale:'寻找真实使用评测'}],manualCheckNotes:['核对内容和受众']} : rubric;
      return Response.json({model:body.model,usage:{prompt_tokens:12,completion_tokens:8,total_tokens:20},choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(output)}}]});
    }
    if(url.origin === 'https://skill.noxinfluencer.com') return Response.json({success:true,data:{items:[]},credits:{used:0.15}});
    assert.equal(url.origin,'https://www.googleapis.com');
    if(endpoint === 'channels') return Response.json({items:[{id:channelId,snippet:{title:'Synthetic speaker reviews',description:'Outdoor product tests',customUrl:'@synthetic'},statistics:{subscriberCount:'120000'},contentDetails:{relatedPlaylists:{uploads:'UU'+'X'.repeat(22)}}}]});
    if(endpoint === 'playlistItems') return Response.json({items:Array.from({length:Number(url.searchParams.get('maxResults'))},(_,i)=>({contentDetails:{videoId:String(i).padStart(11,'0')}}))});
    if(endpoint === 'videos') return Response.json({items:url.searchParams.get('id').split(',').map(id=>({id,snippet:{channelId,title:'Synthetic outdoor test',description:'Portable speaker',publishedAt:'2026-11-01T00:00:00Z'},statistics:{viewCount:'15000'},contentDetails:{duration:'PT5M'}}))});
    assert.fail('Unexpected fake workload endpoint');
  };
  return {fetcher,calls};
}
const create = (ctx, runtime, requestId=crypto.randomUUID(), actor=ctx.actor, projectId=ctx.project.id) => invoke(ctx,actor,runtime,'create',{project_id:projectId,request_id:requestId,input_text:'https://www.youtube.com/channel/'+channelId});
const postNox = (operation, input) => new Request('https://desk.test/api/nox/'+operation,{method:'POST',headers:{origin:'https://desk.test','content-type':'application/json'},body:JSON.stringify(input)});

test('only the initial deployment administrator can use environment keys; other members never fall back',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload();
  for(const actor of [ctx.actor,ctx.viewer]) {
    const r=h.runtime(actor,p.fetcher),status=await r.getConnectionStatus();
    assert.equal(status.youtubeConfigured,false);
    await assert.rejects(r.resolveActorCredentials(['youtube']),rejected(actor.role==='viewer'?'FORBIDDEN':'NOT_CONNECTED'));
  }
  await operate(ctx.db,ctx.admin,'member.save',{email:'other-admin@example.com',name:'Other admin',role:'admin'});
  const other=await authenticate(ctx.db,{userId:'other-admin',email:'other-admin@example.com'},ctx.admin.email);
  await assert.rejects(h.runtime(other,p.fetcher).resolveActorCredentials(['youtube']),rejected('NOT_CONNECTED'));
  const owner=h.runtime(ctx.admin,p.fetcher),state=await owner.getConnectionStatus();
  assert.equal(state.connections.find(c=>c.provider==='youtube').source,'owner-env');
  assert.equal(state.connections.find(c=>c.provider==='youtube').status,'configured');
  assert.equal((await owner.resolveActorCredentials(['youtube'])).youtubeKey,h.env.YOUTUBE_API_KEY);
  assert.equal(p.calls.length,0);
}));
test('personal connections override owner presets and explicit disconnect cannot resurrect a preset',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload(),r=h.runtime(ctx.admin,p.fetcher);
  const before=await r.resolveActorCredentials(['youtube']);
  await h.connect(ctx.admin,'youtube','fake-personal-owner-key');
  assert.equal((await r.resolveActorCredentials(['youtube'])).youtubeKey,'fake-personal-owner-key');
  await assert.rejects(before.fetcher('https://www.googleapis.com/youtube/v3/channels'),rejected('CONNECTION_CHANGED'));
  await h.disconnect(ctx.admin,'youtube');
  await assert.rejects(r.resolveActorCredentials(['youtube']),rejected('NOT_CONNECTED'));
  assert.equal((await r.getConnectionStatus()).youtubeConfigured,false);assert.equal(p.calls.length,0);
}));
test('two members send only their own credentials through the real screening service and adapters',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload();
  for(const actor of [ctx.actor,ctx.admin]){
    await h.connect(actor,'youtube',`fake-${actor.id}-yt-private`);await h.connect(actor,'deepseek',`fake-${actor.id}-ds-private`);
    const project=actor.id===ctx.actor.id?ctx.project:await operate(ctx.db,actor,'project.save',{name:'Other project',brief:'Speaker for hiking'});
    const r=h.runtime(actor,p.fetcher);let run=await create(ctx,r,crypto.randomUUID(),actor,project.id);
    run=await invoke(ctx,actor,r,'plan',{run_id:run.id,version:run.version});assert.equal(run.status,'needs_confirmation');
    run=await invoke(ctx,actor,r,'confirm_brief',{run_id:run.id,version:run.version,rubric});
    run=await invoke(ctx,actor,r,'advance',{run_id:run.id,version:run.version});assert.equal(run.candidates[0].stage,'research');
    const calls=p.calls.splice(0);assert.ok(calls.some(c=>c.key===`fake-${actor.id}-ds-private`));assert.ok(calls.some(c=>c.key===`fake-${actor.id}-yt-private`));
    assert.ok(calls.every(c=>c.key.startsWith(`fake-${actor.id}-`)));
    const stored=ctx.sqlite.prepare('SELECT settings_json,manifest_json FROM screening_runs WHERE id=?').get(run.id);
    const bindings=JSON.parse(stored.settings_json).credentialBindings;assert.equal(bindings.length,2);assert.ok(bindings.every(b=>b.ownerId===actor.id&&b.connectionId&&b.revision===1));
    for(const value of [JSON.stringify(run),JSON.stringify(stored),JSON.stringify(ctx.sqlite.prepare('SELECT * FROM screening_events').all())])assert.doesNotMatch(value,/-yt-private|-ds-private|credential_cipher/);
  }
  assert.ok(!BACKUP_TABLES.includes('crm_provider_connections'));
}));
test('replayed creation retains its original binding; rotating or removing keys pauses execution without a provider request',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload();await h.connect(ctx.actor,'youtube');await h.connect(ctx.actor,'deepseek');
  const r=h.runtime(ctx.actor,p.fetcher),requestId=crypto.randomUUID();const run=await create(ctx,r,requestId);
  const original=ctx.sqlite.prepare('SELECT settings_json FROM screening_runs WHERE id=?').get(run.id).settings_json;
  await h.connect(ctx.actor,'deepseek','fake-replaced-model-key');
  assert.equal((await create(ctx,r,requestId)).id,run.id);assert.equal(ctx.sqlite.prepare('SELECT settings_json FROM screening_runs WHERE id=?').get(run.id).settings_json,original);
  await assert.rejects(invoke(ctx,ctx.actor,r,'plan',{run_id:run.id,version:run.version}),rejected('CONNECTION_CHANGED'));
  assert.equal(ctx.sqlite.prepare('SELECT status FROM screening_runs WHERE id=?').get(run.id).status,'paused');assert.equal(p.calls.length,0);
  const next=await create(ctx,r);await h.disconnect(ctx.actor,'youtube');
  await assert.rejects(invoke(ctx,ctx.actor,r,'plan',{run_id:next.id,version:next.version}),rejected('CONNECTION_CHANGED'));assert.equal(p.calls.length,0);
}));
test('changing a selected model invalidates an existing task even if the key value is the same',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload();await h.connect(ctx.actor,'youtube');await h.connect(ctx.actor,'deepseek','fake-same-model-key');
  const r=h.runtime(ctx.actor,p.fetcher),run=await create(ctx,r);await h.connect(ctx.actor,'deepseek','fake-same-model-key','deepseek-v4-pro');
  await assert.rejects(invoke(ctx,ctx.actor,r,'plan',{run_id:run.id,version:run.version}),rejected('CONNECTION_CHANGED'));assert.equal(p.calls.length,0);
}));
test('an administrator can read and pause another member task but cannot execute it with either key',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload();await h.connect(ctx.actor,'youtube');await h.connect(ctx.actor,'deepseek');
  const run=await create(ctx,h.runtime(ctx.actor,p.fetcher)),adminRuntime=h.runtime(ctx.admin,p.fetcher);
  assert.equal((await invoke(ctx,ctx.admin,adminRuntime,'get',{run_id:run.id})).id,run.id);
  await assert.rejects(invoke(ctx,ctx.admin,adminRuntime,'plan',{run_id:run.id,version:run.version}),rejected('OWNER_MISMATCH'));
  assert.equal(p.calls.length,0);assert.equal(ctx.sqlite.prepare('SELECT status FROM screening_runs WHERE id=?').get(run.id).status,'paused');
}));
test('a disconnect between YouTube HTTP reads stops the next read and releases the screening lease',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx);await h.connect(ctx.actor,'youtube');await h.connect(ctx.actor,'deepseek');
  const p=workload({beforeResponse:async({url})=>{if(url.pathname.endsWith('/channels'))await h.disconnect(ctx.actor,'youtube');}});
  const r=h.runtime(ctx.actor,p.fetcher);let run=await create(ctx,r);
  run=await invoke(ctx,ctx.actor,r,'confirm_brief',{run_id:run.id,version:run.version,rubric});
  await assert.rejects(invoke(ctx,ctx.actor,r,'advance',{run_id:run.id,version:run.version}),rejected('CONNECTION_CHANGED'));
  assert.deepEqual(p.calls.map(c=>c.endpoint),['channels']);
  const saved=ctx.sqlite.prepare('SELECT status,lease_token FROM screening_runs WHERE id=?').get(run.id);
  assert.equal(saved.status,'paused');assert.ok(!saved.lease_token);
}));
test('disabled members and unexpected upstream origins cannot use a previously resolved connection',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload();await h.connect(ctx.actor,'youtube');const r=h.runtime(ctx.actor,p.fetcher);
  const resolved=await r.resolveActorCredentials(['youtube']);
  await assert.rejects(resolved.fetcher('https://example.com/steal'),rejected('FORBIDDEN'));
  ctx.sqlite.prepare('UPDATE crm_members SET active=0 WHERE id=?').run(ctx.actor.id);
  await assert.rejects(resolved.fetcher('https://www.googleapis.com/youtube/v3/channels'),rejected('FORBIDDEN'));assert.equal(p.calls.length,0);
}));
test('unbound legacy tasks require the original operator and get a binding before their first request',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload(),r=h.runtime(ctx.admin,p.fetcher);
  const project=await operate(ctx.db,ctx.admin,'project.save',{name:'Legacy owner project',brief:'Speaker for hiking'});
  let run=await create(ctx,r,crypto.randomUUID(),ctx.admin,project.id);
  ctx.sqlite.prepare("UPDATE screening_runs SET settings_json=json_remove(settings_json,'$.credentialBindings') WHERE id=?").run(run.id);
  run=await invoke(ctx,ctx.admin,r,'plan',{run_id:run.id,version:run.version});assert.equal(run.status,'needs_plan');assert.equal(p.calls.length,0);
  assert.equal(JSON.parse(ctx.sqlite.prepare('SELECT settings_json FROM screening_runs WHERE id=?').get(run.id).settings_json).credentialBindings[0].source,'owner-env');
  run=await invoke(ctx,ctx.admin,r,'plan',{run_id:run.id,version:run.version});assert.equal(run.status,'needs_confirmation');assert.equal(p.calls.length,1);
  await h.connect(ctx.actor,'youtube');await h.connect(ctx.actor,'deepseek');const personal=h.runtime(ctx.actor,p.fetcher),other=await create(ctx,personal);
  ctx.sqlite.prepare("UPDATE screening_runs SET settings_json=json_remove(settings_json,'$.credentialBindings') WHERE id=?").run(other.id);
  await assert.rejects(invoke(ctx,ctx.actor,personal,'plan',{run_id:other.id,version:other.version}),rejected('CONNECTION_CHANGED'));assert.equal(p.calls.length,1);
}));
test('an environment key rotation invalidates existing operator bindings without switching credentials',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload(),r=h.runtime(ctx.admin,p.fetcher),resolved=await r.resolveActorCredentials(['youtube','deepseek']);
  const rotated=h.runtime(ctx.admin,p.fetcher,{DEEPSEEK_API_KEY:'fake-rotated-owner-key'});
  await assert.rejects(rotated.resolveRunCredentials({owner_id:ctx.admin.id,settings:{credentialBindings:resolved.credentialBindings}}),rejected('CONNECTION_CHANGED'));assert.equal(p.calls.length,0);
}));
test('Nox searches use the caller key; Brief planning needs only their DeepSeek and checks project access first',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload(),r=h.runtime(ctx.actor,p.fetcher),options={db:ctx.db,actor:ctx.actor,connections:r};
  let response=await handleNoxRequest(postNox('search',{projectId:ctx.project.id,keywords:'speaker'}),'search',options);
  assert.equal(response.status,503);assert.deepEqual((await response.json()).requiredProviders,['nox']);assert.equal(p.calls.length,0);
  await h.connect(ctx.actor,'deepseek','fake-alice-plan-only-key');
  response=await handleNoxRequest(postNox('plan',{projectId:ctx.project.id,platform:'YouTube',brief:'Speaker for hiking content'}),'plan',options);
  assert.equal(response.status,200,JSON.stringify(await response.clone().json()));assert.equal(p.calls[0].key,'fake-alice-plan-only-key');assert.equal(p.calls[0].origin,'https://api.deepseek.com');
  await h.connect(ctx.actor,'nox','fake-alice-nox-search-key');
  response=await handleNoxRequest(postNox('search',{projectId:ctx.project.id,platform:'YouTube',keywords:'speaker'}),'search',options);
  assert.equal(response.status,200);assert.equal(p.calls.at(-1).key,'fake-alice-nox-search-key');
  const count=p.calls.length,foreign=await operate(ctx.db,ctx.admin,'project.save',{name:'Foreign project'});
  response=await handleNoxRequest(postNox('search',{projectId:foreign.id,keywords:'speaker'}),'search',options);assert.equal(response.status,403);assert.equal(p.calls.length,count);
}));
test('personal YouTube connections can run live evaluation with their own key unless explicitly disabled',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload();await h.connect(ctx.actor,'youtube','fake-personal-alice-youtube');
  const r=h.runtime(ctx.actor,p.fetcher);assert.equal((await r.resolveEvaluatorCredentials()).evaluatorApproved,true);
  const live=await getEvaluatorSample({db:ctx.db,actor:ctx.actor,rawInput:{input:channelId,source:'youtube'},runtime:r});
  assert.equal(live.snapshot.source,'youtube');assert.ok(p.calls.length>0);assert.ok(p.calls.every(c=>c.key==='fake-personal-alice-youtube'));
  const disabled=h.runtime(ctx.actor,p.fetcher,{YOUTUBE_EVALUATOR_ANALYTICS_APPROVED:'false'});
  assert.equal((await disabled.resolveEvaluatorCredentials()).evaluatorApproved,false);
  await assert.rejects(getEvaluatorSample({db:ctx.db,actor:ctx.actor,rawInput:{input:channelId,source:'youtube'},runtime:disabled}),rejected('LIVE_NOT_ENABLED'));
  const mock=await getEvaluatorSample({db:ctx.db,actor:ctx.actor,rawInput:{input:'@creatordesk-demo',source:'mock'},runtime:disabled});
  assert.equal(mock.snapshot.source,'mock');
  await h.disconnect(ctx.actor,'youtube');await assert.rejects(r.resolveEvaluatorCredentials(),rejected('NOT_CONNECTED'));
}));
test('comparison tasks bind the administrator own connection and idempotent replay never adopts a replacement key',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),p=workload();await h.connect(ctx.actor,'youtube');await h.connect(ctx.actor,'deepseek');
  const personal=h.runtime(ctx.actor,p.fetcher);let source=await create(ctx,personal);
  source=await invoke(ctx,ctx.actor,personal,'confirm_brief',{run_id:source.id,version:source.version,rubric});
  source=await invoke(ctx,ctx.actor,personal,'advance',{run_id:source.id,version:source.version});
  await h.connect(ctx.admin,'youtube','fake-admin-comparison-youtube');await h.connect(ctx.admin,'deepseek','fake-admin-comparison-model');
  const adminRuntime=h.runtime(ctx.admin,p.fetcher),input={source_run_id:source.id,request_id:crypto.randomUUID(),evaluation_variant:'multi'};
  let run=await invoke(ctx,ctx.admin,adminRuntime,'compare',input);
  const before=ctx.sqlite.prepare('SELECT settings_json FROM screening_runs WHERE id=?').get(run.id).settings_json;
  assert.ok(JSON.parse(before).credentialBindings.every(b=>b.ownerId===ctx.admin.id));
  await h.connect(ctx.admin,'deepseek','fake-admin-comparison-replacement');
  assert.equal((await invoke(ctx,ctx.admin,adminRuntime,'compare',input)).id,run.id);
  assert.equal(ctx.sqlite.prepare('SELECT settings_json FROM screening_runs WHERE id=?').get(run.id).settings_json,before);
  run=await invoke(ctx,ctx.admin,adminRuntime,'confirm_brief',{run_id:run.id,version:run.version,rubric:run.rubric});
  const requests=p.calls.length;
  await assert.rejects(invoke(ctx,ctx.admin,adminRuntime,'advance',{run_id:run.id,version:run.version}),rejected('CONNECTION_CHANGED'));assert.equal(p.calls.length,requests);
}));
test('a provider authentication error stays with the personal key and never retries with deployment credentials',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),calls=[];await h.connect(ctx.actor,'youtube');await h.connect(ctx.actor,'deepseek','fake-rejected-after-verification');
  const r=h.runtime(ctx.actor,async(_url,init)=>{calls.push(init.headers.Authorization);return Response.json({error:'no access'},{status:401});});
  let run=await create(ctx,r);run=await invoke(ctx,ctx.actor,r,'plan',{run_id:run.id,version:run.version});
  assert.equal(run.settings.plan_error,'MODEL_AUTH_ERROR');assert.deepEqual(calls,['Bearer fake-rejected-after-verification']);
}));
test('Nox error metadata cannot reflect a personal credential through its code or account link',()=>withScreeningDb(async ctx=>{
  const h=harness(ctx),key='FAKE_NOX_KEY_REFLECTION';await h.connect(ctx.actor,'nox',key);
  const r=h.runtime(ctx.actor,async()=>Response.json({success:false,error_code:key,message:key,action:{url:'https://www.noxinfluencer.com/account?debug='+key}}));
  const response=await handleNoxRequest(postNox('search',{projectId:ctx.project.id,platform:'YouTube',keywords:'speaker'}),'search',{db:ctx.db,actor:ctx.actor,connections:r});
  assert.equal(response.status,502);const body=await response.json();assert.equal(body.code,'UPSTREAM_ERROR');assert.equal(body.actionUrl,'');assert.doesNotMatch(JSON.stringify(body),new RegExp(key));
}));
