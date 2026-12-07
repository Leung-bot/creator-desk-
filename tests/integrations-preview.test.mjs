import test from 'node:test';
import assert from 'node:assert/strict';
import { withPersonalApiPreview } from './helpers/personal-api-preview.mjs';

test('the reproducible loopback preview serves real UI and handlers with an ephemeral member-scoped database',async()=>{
  await withPersonalApiPreview(async({url})=>{
    const page=await fetch(url+'/workspace.html#integrations');assert.equal(page.status,200);
    const pageHtml=await page.text();assert.match(pageHtml,/本地模拟验收/);assert.match(pageHtml,/127\.0\.0\.1:5173/);
    const frontendModule=await fetch(url+'/crm-integrations.mjs');assert.equal(frontendModule.status,200);assert.match(frontendModule.headers.get('content-type'),/javascript/);
    const initialMeta=await fetch(url+'/api/integrations').then(r=>r.json());assert.equal(initialMeta.previewMode,true);
    const put=(provider,key)=>fetch(url+`/api/integrations/${provider}`,{method:'PUT',headers:{origin:url,'content-type':'application/json'},body:JSON.stringify({apiKey:key,expectedVersion:0})});
    const realKey='AIzaSyFakeRealKeyMustNeverEcho9876';
    for(const [path,method,body] of [
      ['/api/integrations/youtube','PUT',{apiKey:realKey,expectedVersion:0}],
      ['/api/integrations/nox','PUT',{apiKey:realKey,expectedVersion:0}],
      ['/api/integrations/deepseek/models','POST',{apiKey:realKey}],
    ]){
      const rejected=await fetch(url+path,{method,headers:{origin:url,'content-type':'application/json'},body:JSON.stringify(body)});
      assert.equal(rejected.status,400);
      assert.equal(rejected.headers.get('cache-control'),'private, no-store');
      assert.equal(rejected.headers.get('x-content-type-options'),'nosniff');
      assert.equal(rejected.headers.get('referrer-policy'),'no-referrer');
      const raw=await rejected.text();
      assert.doesNotMatch(raw,/服务商未接受/);
      assert.ok(!raw.includes(realKey));
      const payload=JSON.parse(raw);
      assert.equal(payload.code,'PREVIEW_ONLY');
      assert.match(payload.message,/demo-/);
    }
    const first=await put('youtube','demo-youtube-key');assert.equal(first.status,200);assert.equal((await first.json()).connection.status,'verified');
    const metadata=await fetch(url+'/api/integrations').then(r=>r.json());assert.equal(metadata.previewMode,true);assert.equal(metadata.connections.find(c=>c.provider==='youtube').status,'verified');assert.doesNotMatch(JSON.stringify(metadata),/demo-youtube-key|credential_cipher/);
    const admin=await fetch(url+'/api/integrations?previewUser=admin').then(r=>r.json());assert.equal(admin.connections.find(c=>c.provider==='youtube').status,'missing');
    const state=await fetch(url+'/api/crm?action=state').then(r=>r.json());assert.equal(state.me.email,'alice@example.com');assert.doesNotMatch(JSON.stringify(state),/demo-youtube-key/);
    const blocked=await fetch(url+'/api/integrations/deepseek',{method:'PUT',headers:{origin:'https://evil.example','content-type':'application/json'},body:JSON.stringify({apiKey:realKey,expectedVersion:0})});assert.equal(blocked.status,403);
    const badJson=await fetch(url+'/api/integrations/youtube',{method:'PUT',headers:{origin:url,'content-type':'application/json'},body:'{bad json'});assert.equal(badJson.status,422);
    const tooLarge=await fetch(url+'/api/integrations/youtube',{method:'PUT',headers:{origin:url,'content-type':'application/json'},body:JSON.stringify({apiKey:'x'.repeat(20000),expectedVersion:0})});assert.equal(tooLarge.status,413);
  });
  await withPersonalApiPreview(async({url})=>{
    const state=await fetch(url+'/api/integrations').then(r=>r.json());assert.ok(state.connections.every(c=>c.status==='missing'));
  });
});
