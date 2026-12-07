import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationsUI,renderConnections } from '../public/crm-integrations.mjs';

test('the connection page explains optional providers and exposes only masked metadata',()=>{
  const html=renderConnections({storageReady:true,canManage:true,connections:[{provider:'deepseek',status:'verified',keyHint:'••••abcd',model:'deepseek-flash',checks:{note:'模型列表通过'}}]});
  assert.match(html,/我的 API/);assert.match(html,/聚星可以稍后配置/);assert.match(html,/••••abcd/);assert.match(html,/替换 Key/);assert.match(html,/基础验证不代表/);assert.doesNotMatch(html,/value="sk-/);
});
test('connection cards escape upstream labels and verification errors',()=>{
  const html=renderConnections({storageReady:true,canManage:true,connections:[{provider:'deepseek',status:'verified',model:'<script>bad</script>',keyHint:'<img>',checks:{note:'<svg onload=bad>'}}]},{error:'<script>error</script>'});
  assert.doesNotMatch(html,/<script>|<svg onload|<img>/);assert.match(html,/&lt;script&gt;/);
});
test('the frontend loads only personal metadata and never sends keys in query parameters',async()=>{
  const calls=[];let rendered='';const state={storageReady:true,canManage:true,connections:[]};
  const ui=createIntegrationsUI({fetcher:async(url,options)=>{calls.push({url,options});return Response.json(state);},getView:()=> 'integrations',render:()=>{},getRoot:()=>null,getDialog:()=>null,openModal:(_title,_description,html)=>{rendered=html;}});
  await ui.load();await ui.open('youtube');assert.equal(calls.length,2);assert.ok(calls.every(c=>c.url==='/api/integrations'&&c.options.method==='GET'));
  assert.match(rendered,/type="password"/);assert.match(rendered,/autocomplete="off"/);assert.doesNotMatch(rendered,/value="fake/);
});
test('viewers and unavailable secure storage cannot open a key entry form',async()=>{
  for(const state of [{storageReady:false,canManage:true,connections:[]},{storageReady:true,canManage:false,connections:[]}]){
    let opened=0;const ui=createIntegrationsUI({fetcher:async()=>Response.json(state),getView:()=>'',getRoot:()=>null,getDialog:()=>null,openModal:()=>opened++,toast:()=>{}});await ui.load();await ui.open('youtube');assert.equal(opened,0);
  }
});
test('operator presets are labelled unverified and cannot claim saved personal revalidation',()=>{
  const html=renderConnections({storageReady:true,canManage:true,connections:[{provider:'youtube',status:'configured',source:'owner-env',keyHint:'••••abcd',checks:{note:'尚未执行基础验证'}}]});
  assert.match(html,/站点预置 · 未验证/);assert.match(html,/仅部署者的站点预置/);assert.match(html,/data-integration-disconnect="youtube"/);assert.doesNotMatch(html,/data-integration-verify="youtube"/);
});

const deferred = () => { let resolve; const promise = new Promise(done=>{resolve=done;}); return {promise,resolve}; };
test('a newer connection dialog wins when metadata requests finish out of order',async()=>{
  const first=deferred(),second=deferred(),opened=[];let requests=0;
  const state={storageReady:true,canManage:true,connections:[]};
  const ui=createIntegrationsUI({fetcher:async()=>Response.json(await (++requests===1?first.promise:second.promise)),getView:()=>'',getRoot:()=>null,getDialog:()=>null,openModal:title=>opened.push(title)});
  const youtube=ui.open('youtube'),deepseek=ui.open('deepseek');
  second.resolve(state);await deepseek;first.resolve(state);await youtube;
  assert.deepEqual(opened,['连接 DeepSeek']);
});
test('closing a pending save clears input, prevents duplicate submission and refreshes capability without reopening the dialog',async()=>{
  const held=deferred(),calls=[];let changed=0,focused=0;
  const key={value:'demo-private-key',disabled:false,focus(){}},button={disabled:false};
  const feedback={textContent:'',className:''};
  const form={getAttribute:name=>name==='data-integration-form'?'youtube':null,hasAttribute:name=>name==='data-integration-form',reportValidity:()=>true,setAttribute(){},querySelector:selector=>selector==='[data-integration-key]'?key:selector==='[data-integration-feedback]'?feedback:null,querySelectorAll:()=>[key,button]};
  let closes=0;
  const dialog={open:true,querySelectorAll:()=>[key],querySelector:selector=>selector==='[data-integration-key]'?key:form,close(){this.open=false;closes++;},addEventListener(){}};
  const root={addEventListener(){},querySelector:()=>({focus:()=>focused++})};
  const ui=createIntegrationsUI({fetcher:async(url,options)=>{calls.push({url,options});if(options.method==='PUT')return held.promise;return Response.json({storageReady:true,canManage:true,connections:[]});},getView:()=>'',getRoot:()=>root,getDialog:()=>dialog,openModal:()=>{},onChange:()=>changed++,toast:()=>{}});
  await ui.open('youtube',{isConnected:false});key.value='demo-private-key';
  const pending=ui.submit(form);await ui.submit(form);assert.equal(calls.filter(c=>c.options.method==='PUT').length,1);
  ui.closeIfOpen();assert.equal(key.value,'');assert.equal(dialog.open,false);
  held.resolve(Response.json({connection:{status:'verified'}}));await pending;
  assert.equal(changed,1);assert.equal(closes,1);assert.equal(dialog.open,false);assert.ok(focused>0);
  assert.equal(calls.find(c=>c.options.method==='PUT').url,'/api/integrations/youtube');
});

test('previewMode renders clear preview warnings and blocks non-demo keys before sending network requests',async()=>{
  const prodHtml=renderConnections({storageReady:true,canManage:true,connections:[]});
  assert.doesNotMatch(prodHtml,/integration-preview-banner|本地模拟预览/);
  const previewHtml=renderConnections({previewMode:true,storageReady:true,canManage:true,connections:[]});
  assert.match(previewHtml,/class="notice integration-preview-banner"/);
  assert.match(previewHtml,/demo-youtube-key/);
  assert.match(previewHtml,/http:\/\/127\.0\.0\.1:5173/);

  let prodModal={};
  const prodUi=createIntegrationsUI({fetcher:async()=>Response.json({storageReady:true,canManage:true,connections:[]}),getView:()=>'',getRoot:()=>null,getDialog:()=>null,openModal:(title,_desc,html)=>{prodModal={title,html};}});
  await prodUi.open('youtube');
  assert.equal(prodModal.title,'连接 YouTube');
  assert.match(prodModal.html,/placeholder="粘贴你自己的 API Key"/);
  assert.match(prodModal.html,/验证读取一个公开频道，会使用 API 配额，不执行搜索。/);
  assert.doesNotMatch(prodModal.html,/integration-preview-banner/);

  const calls=[];let previewModal={};const dialogListeners={};
  const key={value:'sk-real-key-should-block',disabled:false,focus(){},reportValidity:()=>true};
  const feedback={textContent:'',className:''};
  const form={getAttribute:name=>name==='data-integration-form'?'deepseek':null,hasAttribute:name=>name==='data-integration-form',reportValidity:()=>true,setAttribute(){},querySelector:selector=>selector==='[data-integration-key]'?key:selector==='[data-integration-feedback]'?feedback:null,querySelectorAll:()=>[key]};
  const dialog={open:true,querySelectorAll:()=>[key],querySelector:()=>key,addEventListener:(type,fn)=>{dialogListeners[type]=fn;}};
  const previewUi=createIntegrationsUI({
    fetcher:async(url,options)=>{calls.push({url,options});return Response.json({previewMode:true,storageReady:true,canManage:true,connections:[]});},
    getView:()=>'',getRoot:()=>null,getDialog:()=>dialog,
    openModal:(title,_desc,html)=>{previewModal={title,html};},
  });
  await previewUi.open('deepseek');
  assert.equal(previewModal.title,'连接 DeepSeek（本地模拟预览）');
  assert.match(previewModal.html,/class="notice integration-preview-banner"/);
  assert.match(previewModal.html,/placeholder="输入 demo-deepseek-key（模拟预览请勿填真实 Key）"/);
  assert.match(previewModal.html,/仅模拟验证 demo- 开头的测试 Key/);

  await previewUi.submit(form);
  assert.equal(calls.filter(c=>c.options.method==='PUT').length,0);
  assert.match(feedback.textContent,/demo-/);
  assert.match(feedback.textContent,/5173/);
  assert.equal(feedback.className,'integration-error');

  feedback.textContent='';
  const modelsBtn={hasAttribute:name=>name==='data-integration-models',dataset:{},closest:selector=>selector==='button'?modelsBtn:selector==='[data-integration-form]'?form:null};
  await dialogListeners.click({target:modelsBtn});
  assert.equal(calls.filter(c=>c.options.method==='POST').length,0);
  assert.match(feedback.textContent,/demo-/);
  assert.match(feedback.textContent,/5173/);
});
