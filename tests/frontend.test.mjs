import { createIntegrationsUI } from '../public/crm-integrations.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseCSV, csvText, headers as csvHeaders } from '../public/crm-csv.mjs';
import { createDiscoveryWorkspace, parseDiscoveryRoute, discoveryHash } from '../public/discovery-workspace.mjs';

const crmSource = readFileSync(new URL('../public/crm.js', import.meta.url), 'utf8')
  .replace(/^import .*\n/gm, '')
  .replace(/\nstart\(\);\s*$/, '');
const mailSource = readFileSync(new URL('../public/crm-mail.mjs', import.meta.url), 'utf8')
  .replace(/^export /gm, '');

function dom() {
  const nodes = new Map(), handlers = new Map(), downloads = [];
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      id: selector.slice(1), innerHTML: '', textContent: '', disabled: false, open: false,
      classList: { add() {}, remove() {} },
      addEventListener() {}, close() { this.open = false; }, showModal() { this.open = true; },
    });
    return nodes.get(selector);
  }
  const document = {
    hidden: false,
    querySelector: node,
    addEventListener(type, handler) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(handler);
    },
    createElement() {
      return { click() { downloads.push({ name: this.download, url: this.href }); } };
    },
  };
  async function dispatch(type, target) {
    for (const handler of handlers.get(type) || []) await handler({ target });
  }
  return {
    node, document, downloads, dispatch,
    click: dataset => dispatch('click', { dataset, closest() { return this; }, hasAttribute() { return false; } }),
  };
}

function teamState() {
  return {
    me: { id: 'admin', name: 'Admin', role: 'admin' },
    members: [{ id: 'admin', name: 'Admin', role: 'admin', active: 1 }, { id: 'other', name: 'Maya', role: 'member', active: 1 }],
    creators: [{ id: 'c1', name: 'Alex', handle: 'alex', email: 'alex@example.test', niche: 'Tech', source: 'Referral', owner_id: 'admin', updated_at: '2026-10-30T00:00:00Z' }],
    projects: [{ id: 'pa', name: 'A', owner_id: 'admin' }, { id: 'pb', name: 'B', owner_id: 'admin' }],
    links: [{ id: 'la', creator_id: 'c1', project_id: 'pa', owner_id: 'admin', status: '待联系' }, { id: 'lb', creator_id: 'c1', project_id: 'pb', owner_id: 'admin', status: '已合作' }],
    serverTime: '2026-10-30T00:00:00Z',
  };
}

function crmHarness(onImport = rows => Response.json({ items: rows.map((row, i) => ({ row: i + 1, status: row.handle === 'bad' ? 'error' : 'created', message: row.handle === 'bad' ? 'invalid handle' : '' })) })) {
  const d = dom(), state = teamState(), requests = [], blobs = new Map();
  const context = vm.createContext({
    document: d.document,
    window: { addEventListener() {}, matchMedia: () => ({ matches: false }) },
    location: { hash: '' },
    setTimeout: () => 1, clearTimeout() {},
    parseCSV, csvText, csvHeaders, Blob,
    createDiscoveryWorkspace,parseDiscoveryRoute,discoveryHash,
    URL: { createObjectURL(blob) { const id = 'blob:' + blobs.size; blobs.set(id, blob); return id; }, revokeObjectURL() {} },
    createIntegrationsUI, createMailUI: () => ({ loadStatus: async () => {}, afterRender() {} }),
    createScreeningUI: () => ({open:async()=>{},render:()=>'',afterRender(){},leave(){}}),
    fetch: async (_url, options) => {
      if (options?.method !== 'POST') return Response.json(state);
      const { action, input } = JSON.parse(options.body);
      assert.equal(action, 'import');
      requests.push(input.rows);
      return onImport(input.rows, requests.length);
    },
  });
  vm.runInContext(crmSource + `
    globalThis.frontend = {
      filteredCreators, importModal, runImport,
      set(values) {
        if (values.data) data = values.data;
        if (values.projectFilter !== undefined) projectFilter = values.projectFilter;
        if (values.statusFilter !== undefined) statusFilter = values.statusFilter;
        if (values.ownerFilter !== undefined) ownerFilter = values.ownerFilter;
        if (values.query !== undefined) query = values.query;
      },
      get() { return { importRows, importResults, busy }; }
    };`, context);
  const api = context.frontend;
  api.set({ data: state });
  async function file(rows, text) {
    const target = d.node('#importFile');
    target.files = [{ size: 200, text: text || (async () => csvText([csvHeaders, ...rows.map(r => [r.name, r.platform || 'YouTube', r.handle])])) }];
    await d.dispatch('change', target);
  }
  return { ...d, api, state, requests, file, async report() { await d.dispatch('click', { id: 'downloadImportReport', dataset: {}, closest() { return this; }, hasAttribute() { return false; } }); return blobs.get(d.downloads.at(-1).url).text(); } };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function message(id, creatorId = 'c1', extra = {}) {
  return { id, creatorId, kind: 'inbound', subject: 'Subject ' + id, from: [creatorId + '@example.test'], to: ['me@example.test'], cc: [], body: 'Body ' + id, attachments: [], occurredAt: '2026-10-30T00:00:00Z', ...extra };
}

async function mailHarness(onMessages, { view = 'detail', onSync, onDrafts, team } = {}) {
  const d = dom(), requests = [], modals = [], renders = [];
  let selectedId = 'c1';
  const data = team || { creators: [{ id: 'c1', name: 'Alex', email: 'alex@example.test' }, { id: 'c2', name: 'Maya', email: 'maya@example.test' }], projects: [], links: [] };
  const h = {
    esc: value => String(value ?? ''), glyph: () => '',
    action: (label, attrs) => `<button ${attrs}>${label}</button>`,
    badge: String, heading: String, empty: String, dateTime: String,
    openModal: (...args) => modals.push(args), toast() {},
    getData: () => data, getView: () => view, getSelectedId: () => selectedId,
    canEdit: () => true, isAdmin: () => true,
    render: () => renders.push(selectedId), refresh: async () => {}, go() {}, isBusy: () => false, setBusy() {},
  };
  let syncRequests = 0;
  const context = vm.createContext({
    h, document: d.document, URLSearchParams,
    setInterval: () => 1, queueMicrotask,
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/mail/status') return Response.json({ canConnect: true, configured: true, mailbox: { email: 'me@example.test', status: 'connected' }, counts: { pending: 0 } });
      if (url === '/api/mail/sync') return onSync(++syncRequests);
      if (url === '/api/mail/drafts') return onDrafts();
      assert.ok(url.startsWith('/api/mail/messages?'));
      const params = new URL(url, 'https://example.test').searchParams;
      return onMessages ? onMessages(params) : Response.json({ items: [], nextOffset: null });
    },
  });
  vm.runInContext(mailSource + '\nglobalThis.ui = createMailUI(h);', context);
  const ui = context.ui;
  await ui.loadStatus();
  return { ...d, ui, requests, modals, renders, state:data, panel: (id = selectedId) => ui.creatorPanel(data.creators.find(c => c.id === id)), select(id) { selectedId = id; } };
}

test('editing a removed-project draft preserves its original scope and blocks implicit generic mail',async()=>{
  const team={creators:[{id:'c1',name:'Alex',email:'alex@example.test'}],projects:[{id:'pa',name:'Campaign A'}],links:[],archivedLinks:[{creator_id:'c1',project_id:'pa',archived_at:'2026-11-09'}]};
  const draft={id:'draft-a',creatorId:'c1',projectId:'pa',subject:'A subject',body:'A original body',status:'draft',version:1};
  const h=await mailHarness(null,{view:'mail',team,onDrafts:()=>Response.json({items:[draft]})});
  await h.click({mail:'filter',kind:'drafts'});await h.click({mail:'draft-open',id:draft.id});
  const html=h.modals.at(-1)[2];assert.match(html,/Campaign A/);assert.match(html,/A original body/);assert.match(html,/已移出|关联.*失效/);
  assert.doesNotMatch(html,/data-mail-form/);assert.doesNotMatch(html,/name="projectId".*通用往来/);assert.doesNotMatch(html,/data-mail="send"/);
  h.state.links.push({creator_id:'c1',project_id:'pa'});await h.click({mail:'draft-open',id:draft.id});assert.match(h.modals.at(-1)[2],/value="pa" selected/);assert.match(h.modals.at(-1)[2],/A original body/);
});

test('an already opened draft cannot proceed to send after its project association is removed',async()=>{
  const team={creators:[{id:'c1',name:'Alex',email:'alex@example.test'}],projects:[{id:'pa',name:'Campaign A'}],links:[{creator_id:'c1',project_id:'pa'}]};
  const draft={id:'a',creatorId:'c1',projectId:'pa',subject:'A',body:'A body',status:'draft',version:1};
  const h=await mailHarness(null,{view:'mail',team,onDrafts:()=>Response.json({items:[draft]})});await h.click({mail:'filter',kind:'drafts'});await h.click({mail:'draft-open',id:'a'});
  h.state.links=[];const before=h.requests.length;await h.click({mail:'send',id:'a'});assert.equal(h.requests.length,before);assert.match(h.modals.at(-1)[2],/关联已失效|已移出/);
});

test('active project drafts keep their selection and ordinary generic drafts remain editable',async()=>{
  const team={creators:[{id:'c1',name:'Alex',email:'alex@example.test'}],projects:[{id:'pa',name:'Campaign A'}],links:[{creator_id:'c1',project_id:'pa'}]};
  const ds=[{id:'a',creatorId:'c1',projectId:'pa',subject:'A',body:'A',status:'draft',version:1},{id:'generic',creatorId:'c1',projectId:null,subject:'General',body:'General',status:'draft',version:1}];
  const h=await mailHarness(null,{view:'mail',team,onDrafts:()=>Response.json({items:ds})});await h.click({mail:'filter',kind:'drafts'});
  await h.click({mail:'draft-open',id:'a'});assert.match(h.modals.at(-1)[2],/value="pa" selected/);
  await h.click({mail:'draft-open',id:'generic'});assert.match(h.modals.at(-1)[2],/data-mail-form/);
});

test('project and cooperation status must match the same creator link', () => {
  const h = crmHarness();
  h.api.set({ projectFilter: 'pa', statusFilter: '已合作' });
  assert.equal(h.api.filteredCreators().length, 0);
  h.api.set({ projectFilter: 'pb' });
  assert.deepEqual(Array.from(h.api.filteredCreators(), c => c.id), ['c1']);
});

test('creator filters preserve status-only, project-only, blocked, owner and query meanings', () => {
  const h = crmHarness();
  h.state.creators.push({ ...h.state.creators[0], id: 'c2', name: 'Maya', handle: 'maya', email: 'maya@example.test', owner_id: 'other', do_not_contact: 1 });
  h.api.set({ statusFilter: '已合作' });
  assert.deepEqual(Array.from(h.api.filteredCreators(), c => c.id), ['c1']);
  h.api.set({ statusFilter: '', projectFilter: 'pa' });
  assert.deepEqual(Array.from(h.api.filteredCreators(), c => c.id), ['c1']);
  h.api.set({ projectFilter: '', statusFilter: 'blocked' });
  assert.deepEqual(Array.from(h.api.filteredCreators(), c => c.id), ['c2']);
  h.api.set({ projectFilter: 'pa' });
  assert.equal(h.api.filteredCreators().length, 0);
  h.state.creators[0].do_not_contact = 1;
  assert.deepEqual(Array.from(h.api.filteredCreators(), c => c.id), ['c1']);
  h.api.set({ projectFilter: '', statusFilter: '', ownerFilter: 'other', query: 'TECH' });
  assert.deepEqual(Array.from(h.api.filteredCreators(), c => c.id), ['c2']);
  h.api.set({ query: 'Alex' });
  assert.equal(h.api.filteredCreators().length, 0);
});

for (const failures of [[2], [2, 3, 5, 6]]) {
  test(`import retries preserve all 205 report rows and original error numbers after failures ${failures}`, async () => {
    const successfulBatches = [];
    const h = crmHarness((rows, attempt) => {
      if (failures.includes(attempt)) return Response.json({ message: 'temporary failure' }, { status: 503 });
      successfulBatches.push(rows.map(r => r.name));
      return Response.json({ items: rows.map((row, i) => ({ row: i + 1, status: row.handle === 'bad' ? 'error' : 'created', message: row.handle === 'bad' ? 'invalid handle' : '' })) });
    });
    await h.file(Array.from({ length: 205 }, (_, i) => ({ name: 'Creator ' + (i + 1), handle: i === 9 || i === 100 ? 'bad' : 'user' + (i + 1) })));
    for (let i = 0; i <= failures.length; i++) await h.api.runImport();
    const results = h.api.get().importResults;
    assert.equal(results.length, 205);
    assert.equal(results.filter(row => row.status === 'created').length, 203);
    assert.deepEqual(Array.from(results.filter(row => row.status === 'error'), row => row.row), [10, 101]);
    assert.deepEqual(successfulBatches.map(rows => rows.length), [100, 100, 5]);
    assert.equal(new Set(successfulBatches.flat()).size, 205, 'completed rows must not be submitted again');
    assert.match(h.node('#importPreview').innerHTML, /新增 203 位，重复跳过 0 位，失败 2 位/);
    assert.match(h.node('#importPreview').innerHTML, /第 10 行 \/ invalid handle/);
    assert.match(h.node('#importPreview').innerHTML, /第 101 行 \/ invalid handle/);
    assert.equal(h.node('#runImport').disabled, true);
    assert.equal(h.node('#importFile').disabled, false);
    const report = await h.report();
    assert.equal(report.split('\r\n').length, 206);
    assert.match(report, /"10","error","invalid handle"/);
    assert.match(report, /"101","error","invalid handle"/);
  });
}

test('a new CSV file and a new import modal start clean reports', async () => {
  const h = crmHarness();
  await h.file([{ name: 'Old', handle: 'old' }]);
  await h.api.runImport();
  assert.equal(h.api.get().importResults.length, 1);
  await h.file([{ name: 'New', handle: 'new' }, { name: 'Another', handle: 'another' }]);
  assert.equal(h.api.get().importResults.length, 0);
  assert.equal(h.node('#runImport').textContent, '开始导入');
  assert.equal(h.node('#runImport').disabled, false);
  await h.api.runImport();
  assert.equal(h.api.get().importResults.length, 2);
  h.api.importModal();
  assert.equal(h.api.get().importResults.length, 0);
  assert.equal(h.api.get().importRows.length, 0);
});

test('the CSV chooser stays disabled until an active import settles', async () => {
  const gate = deferred();
  const h = crmHarness(() => gate.promise);
  await h.file([{ name: 'Original', handle: 'original' }]);
  const importing = h.api.runImport();
  assert.equal(h.node('#runImport').disabled, true);
  assert.equal(h.node('#importFile').disabled, true);
  gate.resolve(Response.json({ items: [{ row: 1, status: 'created' }] }));
  await importing;
  assert.equal(h.node('#importFile').disabled, false);
});

test('file-change events cannot replace rows during an active import', async () => {
  const gate = deferred();
  const h = crmHarness(() => gate.promise);
  await h.file([{ name: 'Original', handle: 'original' }]);
  const importing = h.api.runImport();
  await h.file([{ name: 'Replacement', handle: 'replacement' }]);
  assert.equal(h.api.get().importRows[0].handle, 'original');
  gate.resolve(Response.json({ items: [{ row: 1, status: 'created' }] }));
  await importing;
});

test('an older file read cannot overwrite a new file or import session', async () => {
  const h = crmHarness(), oldFile = deferred();
  const pending = h.file([], () => oldFile.promise);
  await h.file([{ name: 'Newest', handle: 'newest' }]);
  oldFile.resolve('name,handle\nOld,old');
  await pending;
  assert.equal(h.api.get().importRows[0].handle, 'newest');
  const previousSession = deferred();
  const reading = h.file([], () => previousSession.promise);
  h.api.importModal();
  previousSession.resolve('name,handle\nPrevious,previous');
  await reading;
  assert.equal(h.api.get().importRows.length, 0);
});

test('a creator panel offers earlier mail pages and appends without duplicate messages', async () => {
  const first = Array.from({ length: 50 }, (_, i) => message('m' + i));
  const h = await mailHarness(params => Response.json(Number(params.get('offset')) === 50 ? { items: [message('m49'), message('m50')], nextOffset: null } : { items: first, nextOffset: 50 }));
  await h.ui.loadCreator('c1');
  assert.equal(h.requests.filter(r => r.url.startsWith('/api/mail/messages')).length, 1, 'opening a panel loads only one page');
  assert.match(h.panel(), /data-mail="creator-more"[^>]*data-id="c1"/);
  await h.click({ mail: 'creator-more', id: 'c1' });
  assert.equal((h.panel().match(/class="mail-row"/g) || []).length, 51);
  assert.equal((h.panel().match(/Subject m49</g) || []).length, 1);
  assert.doesNotMatch(h.panel(), /data-mail="creator-more"/);
  assert.equal(h.requests.filter(r => r.url.startsWith('/api/mail/messages')).length, 2);
});

test('an in-flight earlier-page load disables its control and ignores duplicate requests', async () => {
  const gate = deferred();
  const h = await mailHarness(params => Number(params.get('offset')) === 50 ? gate.promise : Response.json({ items: [message('m1')], nextOffset: 50 }));
  await h.ui.loadCreator('c1');
  const first = h.ui.loadCreator('c1', true), second = h.ui.loadCreator('c1', true);
  assert.equal(h.requests.filter(r => r.url.startsWith('/api/mail/messages')).length, 2);
  assert.match(h.panel(), /data-mail="creator-more"[^>]*disabled/);
  gate.resolve(Response.json({ items: [message('m2')], nextOffset: null }));
  await Promise.all([first, second]);
  assert.match(h.panel(), /Subject m1/);
  assert.match(h.panel(), /Subject m2/);
});

test('an earlier-page failure keeps prior messages and retries the same cursor', async () => {
  let pages = 0;
  const h = await mailHarness(params => {
    if (!Number(params.get('offset'))) return Response.json({ items: [message('m1')], nextOffset: 50 });
    pages++;
    return pages === 1 ? Response.json({ message: 'temporary failure' }, { status: 503 }) : Response.json({ items: [message('m2')], nextOffset: null });
  });
  await h.ui.loadCreator('c1');
  await h.ui.loadCreator('c1', true);
  assert.match(h.panel(), /Subject m1/);
  assert.match(h.panel(), /temporary failure/);
  assert.match(h.panel(), /data-mail="creator-more"/);
  await h.click({ mail: 'creator-more', id: 'c1' });
  assert.match(h.panel(), /Subject m1/);
  assert.match(h.panel(), /Subject m2/);
  assert.doesNotMatch(h.panel(), /temporary failure/);
  const offsets = h.requests.filter(r => r.url.startsWith('/api/mail/messages')).map(r => Number(new URL(r.url, 'https://example.test').searchParams.get('offset')));
  assert.deepEqual(offsets, [0, 50, 50]);
});

test('a creator first-page failure has a working retry control', async () => {
  let attempts = 0;
  const h = await mailHarness(() => ++attempts === 1 ? Response.json({ message: 'temporary failure' }, { status: 503 }) : Response.json({ items: [message('recovered')], nextOffset: null }));
  await h.ui.loadCreator('c1');
  assert.match(h.panel(), /data-mail="creator-reload"[^>]*data-id="c1"/);
  await h.click({ mail: 'creator-reload', id: 'c1' });
  assert.match(h.panel(), /Subject recovered/);
  assert.doesNotMatch(h.panel(), /temporary failure/);
});

for (const staleError of [false, true]) {
  test(`a stale creator request cannot overwrite a newer refresh (${staleError ? 'error' : 'success'})`, async () => {
    const old = deferred(), current = deferred();
    let attempts = 0;
    const h = await mailHarness(() => ++attempts === 1 ? old.promise : current.promise);
    const pending = h.ui.loadCreator('c1'), refreshed = h.ui.loadCreator('c1');
    current.resolve(Response.json({ items: [message('newest')], nextOffset: null }));
    await refreshed;
    if (staleError) old.reject(Error('stale failure'));
    else old.resolve(Response.json({ items: [message('outdated')], nextOffset: 50 }));
    await pending;
    assert.match(h.panel(), /Subject newest/);
    assert.doesNotMatch(h.panel(), /Subject outdated|stale failure|data-mail="creator-more"/);
  });
}

test('creator page cursors stay separate and another creator response cannot repaint the selected panel', async () => {
  const old = deferred();
  const h = await mailHarness(params => params.get('creatorId') === 'c1' ? old.promise : Response.json({ items: [message('maya', 'c2')], nextOffset: 100 }));
  const pending = h.ui.loadCreator('c1');
  h.select('c2');
  await h.ui.loadCreator('c2');
  const renders = h.renders.length;
  old.resolve(Response.json({ items: [message('alex')], nextOffset: 50 }));
  await pending;
  assert.equal(h.renders.length, renders);
  assert.match(h.panel(), /Subject maya/);
  assert.doesNotMatch(h.panel(), /Subject alex/);
  assert.match(h.panel('c1'), /Subject alex/);
});

test('a first-page refresh replaces previously appended creator mail', async () => {
  let page = 0;
  const h = await mailHarness(() => Response.json(++page === 1 ? { items: [message('old1')], nextOffset: 50 } : page === 2 ? { items: [message('old2')], nextOffset: null } : { items: [message('refreshed')], nextOffset: 50 }));
  await h.ui.loadCreator('c1');
  await h.ui.loadCreator('c1', true);
  await h.ui.loadCreator('c1');
  assert.match(h.panel(), /Subject refreshed/);
  assert.doesNotMatch(h.panel(), /Subject old1|Subject old2/);
  assert.match(h.panel(), /data-mail="creator-more"/);
});

test('sync counts skipped mail across batches and directs the user to Gmail', async () => {
  const h = await mailHarness(null, { view: 'mail', onSync: attempt => Response.json({ imported: attempt, skipped: attempt + 1, complete: attempt === 2, scannedContacts: attempt, totalContacts: 2 }) });
  await h.click({ mail: 'sync' });
  assert.match(h.ui.render(), /新增 3 条往来/);
  assert.match(h.ui.render(), /跳过 5 封/);
  assert.match(h.ui.render(), /Gmail 查看/);
});

test('an interrupted sync preserves the skipped count and Gmail guidance', async () => {
  const h = await mailHarness(null, { view: 'mail', onSync: attempt => attempt === 1 ? Response.json({ imported: 2, skipped: 3, complete: false, scannedContacts: 1, totalContacts: 2 }) : Response.json({ message: 'temporary failure' }, { status: 503 }) });
  await h.click({ mail: 'sync' });
  assert.match(h.ui.render(), /已新增 2 条/);
  assert.match(h.ui.render(), /跳过 3 封/);
  assert.match(h.ui.render(), /Gmail 查看/);
});

test('partial mail body guidance covers unavailable content as well as long content', async () => {
  const h = await mailHarness(() => Response.json({ items: [message('partial', 'c1', { truncated: true })], nextOffset: null }));
  await h.ui.loadCreator('c1');
  await h.click({ mail: 'open', id: 'partial' });
  assert.match(h.modals.at(-1)[2], /部分正文未能显示，完整内容请在 Gmail 查看/);
});

test('header guide button opens the consolidated usage guide modal with workflow and boundary notes', async () => {
  const workspaceHtml = readFileSync(new URL('../public/workspace.html', import.meta.url), 'utf8');
  assert.match(workspaceHtml, /id="openGuide"[^>]*><span>使用说明<\/span>/);
  const h = await crmHarness();
  await h.dispatch('click', { id: 'openGuide', dataset: {}, closest() { return this; }, hasAttribute() { return false; } });
  const modal = h.node('#modal');
  assert.equal(modal.open, true);
  assert.match(modal.innerHTML, /使用说明/);
  assert.match(modal.innerHTML, /AI 达人发现与筛选/);
  assert.match(modal.innerHTML, /最近 10 条公开上传/);
  assert.match(modal.innerHTML, /不代表口播语言或受众分布/);
  assert.match(modal.innerHTML, /最多 5 次搜索预约/);
  assert.match(modal.innerHTML, /邮件工作台（飞书邮箱 \/ Gmail）/);
  assert.match(modal.innerHTML, /仅连接邮箱本人可见/);
});

test('mail workbench exposes quick Feishu Mail entry, setup checklist and connect payload', async () => {
  const d = dom(), requests = [], modals = [], navigated = [];
  const data = { creators: [], projects: [], links: [] };
  const h = {
    esc: value => String(value ?? ''), glyph: () => '',
    action: (label, attrs) => `<button ${attrs}>${label}</button>`,
    badge: String, heading: String, empty: String, dateTime: String,
    openModal: (...args) => modals.push(args), toast() {},
    getData: () => data, getView: () => 'mail', getSelectedId: () => '',
    canEdit: () => true, isAdmin: () => true,
    render() {}, refresh: async () => {}, go() {}, isBusy: () => false, setBusy() {},
  };
  let feishuConfigured = false;
  const context = vm.createContext({
    h, document: d.document, URLSearchParams,
    location: { origin: 'https://crm.example', href: 'https://crm.example/workspace#mail', assign: url => navigated.push(url) },
    setInterval: () => 1, queueMicrotask,
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/mail/status') return Response.json({
        provider: 'gmail', configured: false, canConnect: true, mailbox: null, counts: { total: 0, pending: 0 },
        providers: {
          gmail: { id: 'gmail', label: 'Gmail', configured: false, missing: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET'], redirectUri: 'https://crm.example/api/mail/callback', mailbox: null },
          feishu: { id: 'feishu', label: '飞书邮箱', configured: feishuConfigured, missing: feishuConfigured ? [] : ['FEISHU_APP_ID', 'FEISHU_APP_SECRET'], redirectUri: 'https://crm.example/api/mail/callback', mailbox: null },
        },
      });
      if (url === '/api/mail/connect') return Response.json({ url: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=s1' });
      return Response.json({ items: [], nextOffset: null });
    },
  });
  vm.runInContext(mailSource + '\nglobalThis.ui = createMailUI(h);', context);
  await context.ui.loadStatus();
  const unconfiguredHtml = context.ui.render();
  assert.match(unconfiguredHtml, /飞书邮箱/);
  assert.match(unconfiguredHtml, /data-mail="setup" data-provider="feishu"/);
  await d.click({ mail: 'setup', provider: 'feishu' });
  assert.equal(modals.at(-1)[0], '飞书邮箱接入设置');
  assert.match(modals.at(-1)[2], /FEISHU_APP_ID/);
  assert.match(modals.at(-1)[2], /mail:user_mailbox\.message:readonly/);
  assert.match(modals.at(-1)[2], /https:\/\/crm\.example\/api\/mail\/callback/);

  feishuConfigured = true;
  await context.ui.loadStatus();
  const readyHtml = context.ui.render();
  assert.match(readyHtml, /data-mail="connect" data-provider="feishu"/);
  await d.click({ mail: 'connect', provider: 'feishu' });
  const connectReq = requests.find(r => r.url === '/api/mail/connect');
  assert.deepEqual(JSON.parse(connectReq.options.body), { provider: 'feishu', send: false });
  assert.equal(navigated.at(-1), 'https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=s1');
});
