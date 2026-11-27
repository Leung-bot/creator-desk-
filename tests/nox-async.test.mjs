import test from 'node:test';
import assert from 'node:assert/strict';
import { createNoxSearchUI } from '../public/nox-search.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const project = { id: 'async-project', name: 'US beauty', brief: 'Find US makeup creators for a product launch.' };
const result = () => Response.json({
  items: [{ noxId: 'async-creator', name: 'Returned creator', platform: 'YouTube', handle: 'makeup', profileUrl: 'https://youtube.com/@makeup', followers: 120000, avgViews: 20000, niche: 'makeup' }],
  credits: { used: 0.15, remaining: 99.85 },
});
const form = { dataset: { noxForm: 'search' }, elements: { keywords: { value: 'makeup' } } };
const submit = ui => ui.handleSubmit({ target: form, preventDefault() {} }, project);
const html = ui => ui.render({ project, writable: true });
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(fetchOperation) {
  const calls = [];
  const ui = createNoxSearchUI({
    api: async () => ({}), refreshCRM: async () => {}, toast() {}, onRepaint() {},
    fetcher: async (url, init) => {
      calls.push(url);
      if (url.endsWith('/status')) {
        const override = await fetchOperation?.('status', init);
        return override || Response.json({ connected: true, modelConfigured: true, remaining: 100, searchPrice: 0.15 });
      }
      return fetchOperation(url.split('/').at(-1), init);
    },
  });
  return { ui, calls };
}

test('refreshing credits during a paid search preserves its result and releases the search button', async () => {
  const pending = deferred();
  const { ui, calls } = harness(async op => op === 'search' ? pending.promise : undefined);
  await ui.refreshStatus();
  const search = submit(ui);
  await tick();
  assert.match(html(ui), /搜索中…/);
  await ui.refreshStatus();
  pending.resolve(result());
  await search;
  assert.match(html(ui), /Returned creator/);
  assert.doesNotMatch(html(ui), /搜索中…/);
  assert.equal(calls.filter(url => url.endsWith('/search')).length, 1, 'status refresh never replays a paid search');
  await submit(ui);
  assert.equal(calls.filter(url => url.endsWith('/search')).length, 2, 'a subsequent explicit search remains available');
});

test('a search failure after a credit refresh is shown and remains manually retryable', async () => {
  const pending = deferred();
  const { ui, calls } = harness(async op => op === 'search' ? pending.promise : undefined);
  await ui.refreshStatus();
  const search = submit(ui);
  await tick();
  await ui.refreshStatus();
  pending.resolve(Response.json({ message: 'Synthetic provider failure' }, { status: 502 }));
  await search;
  assert.match(html(ui), /Synthetic provider failure/);
  assert.doesNotMatch(html(ui), /搜索中…/);
  assert.equal(calls.filter(url => url.endsWith('/search')).length, 1);
});

test('starting a search while credits are refreshing does not strand the refresh button', async () => {
  const status = deferred();
  let statusCalls = 0;
  const { ui } = harness(async op => {
    if (op === 'status') return ++statusCalls === 1 ? undefined : status.promise;
    return result();
  });
  await ui.refreshStatus();
  const refresh = ui.refreshStatus();
  await tick();
  await submit(ui);
  status.resolve(Response.json({ connected: true, modelConfigured: true, remaining: 99.85 }));
  await refresh;
  assert.match(html(ui), /Returned creator/);
  assert.doesNotMatch(html(ui).match(/<button[^>]*data-nox-action="refresh_status"[^>]*>/)?.[0] || '', /disabled/);
});

test('refreshing credits does not discard an in-flight AI search plan', async () => {
  const pending = deferred();
  const { ui } = harness(async op => op === 'plan' ? pending.promise : undefined);
  await ui.refreshStatus();
  const plan = ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'generate_plan' } }) } }, project);
  await tick();
  await ui.refreshStatus();
  pending.resolve(Response.json({ plan: {
    platform: 'YouTube', lanes: [{ label: 'Makeup reviews', keywords: ['makeup'], keywordMatch: 'any', rationale: 'Product reviews' }],
    filters: {}, excludeKeywords: [], manualCheckNotes: [],
  } }));
  await plan;
  assert.match(html(ui), /Makeup reviews/);
  assert.doesNotMatch(html(ui), /策划中…/);
});

test('leaving invalidates an old status response without disabling status refresh on return', async () => {
  const pending = deferred();
  let statusCalls = 0;
  const { ui } = harness(async op => op === 'status' && ++statusCalls === 1 ? pending.promise : undefined);
  const previous = ui.refreshStatus();
  await tick();
  ui.leave();
  await ui.refreshStatus();
  pending.resolve(Response.json({ connected: false }));
  await previous;
  assert.match(html(ui), /聚星已连接/);
  assert.doesNotMatch(html(ui).match(/<button[^>]*data-nox-action="refresh_status"[^>]*>/)?.[0] || '', /disabled/);
});
