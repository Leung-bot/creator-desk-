import test from 'node:test';
import assert from 'node:assert/strict';
import { createNoxSearchUI } from '../public/nox-search.mjs';

const project = { id: 'paid-project', name: 'Paid operations', brief: 'Find US makeup creators' };
const otherProject = { ...project, id: 'other-project' };
const masked = id => ({ noxId: id, platform: 'YouTube', name: '未公开名称', followers: 150000, avgViews: 20000, countryCode: 'US', niche: 'Makeup', crmMatch: null });
const profile = id => ({ ...masked(id), name: `Unlocked ${id}`, handle: `@${id}`, profileUrl: `https://youtube.com/@${id}` });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const form = () => ({ dataset: { noxForm: 'search' }, elements: { keywords: { value: 'makeup' } } });
const search = (ui, p = project) => ui.handleSubmit({ target: form(), preventDefault() {} }, p);
const click = (ui, action, id, p = project) => ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: action, noxId: id } }) } }, p);
const html = (ui, p = project) => ui.render({ project: p, writable: true });
const spent = (ui, amount, p = project) => assert.ok(html(ui, p).includes(`本轮探底 ${amount} / 15 分`), `Expected ${amount} credits on ${p.id}`);

function setup({ searchItems = () => [masked('one'), masked('two')], paid }) {
  const calls = [];
  const ui = createNoxSearchUI({
    api: async () => ({}), refreshCRM: async () => {}, toast() {}, onRepaint() {},
    fetcher: async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      calls.push({ url, body });
      if (url.endsWith('/status')) return Response.json({ connected: true, remaining: 100, searchPrice: 0.15, profilePrice: 0.4, audiencePrice: 0.6, canPlan: true, modelConfigured: true });
      if (url.endsWith('/search')) return Response.json({ items: searchItems(body), credits: { used: 1.5 } });
      if (url.endsWith('/plan')) return Response.json({ plan: { platform: 'YouTube', lanes: [{ label: 'New makeup lane', keywords: ['makeup'], keywordMatch: 'any' }], filters: {}, excludeKeywords: [] } });
      return paid(url, body);
    },
  });
  return { ui, calls };
}

for (const [operation, action, cost] of [['profile', 'unlock_profile', 0.4], ['audience', 'verify_audience', 0.6]]) {
  test(`${operation} settles credits and clears its busy marker after a newer search`, async () => {
    const pending = deferred(); let paidCalls = 0;
    const { ui } = setup({ paid: async () => ++paidCalls === 1 ? pending.promise : Response.json({ profile: profile('two'), audience: { regions: [{ code: 'US', pct: 60 }], topCountryCode: 'US', topPct: 60 }, credits: { used: cost } }) });
    await ui.refreshStatus(); await search(ui);
    const first = click(ui, action, 'one');
    await search(ui);
    pending.resolve(Response.json({ profile: profile('one'), audience: { regions: [{ code: 'US', pct: 60 }], topCountryCode: 'US', topPct: 60 }, credits: { used: cost } }));
    await first;
    spent(ui, 3 + cost);
    assert.match(html(ui), /Unlocked one/);
    await click(ui, action, 'two');
    assert.equal(paidCalls, 2, 'A retired generation must not strand the next paid operation');
    spent(ui, 3 + cost * 2);
    await search(ui);
    assert.match(html(ui), /Unlocked one/);
    assert.match(html(ui), /Unlocked two/);
    if (operation === 'profile') {
      await click(ui, action, 'one');
      assert.equal(paidCalls, 2, 'Cached paid profiles must not be purchased again');
    }
  });

  test(`${operation} releases its busy marker after a retired request fails without charging again`, async () => {
    const pending = deferred(); let paidCalls = 0;
    const { ui } = setup({ paid: async () => ++paidCalls === 1 ? pending.promise : Response.json({ profile: profile('two'), credits: { used: cost } }) });
    await ui.refreshStatus(); await search(ui);
    const first = click(ui, action, 'one'); await search(ui);
    pending.resolve(Response.json({ message: 'Retired provider failure' }, { status: 502 })); await first;
    assert.doesNotMatch(html(ui), /Retired provider failure/);
    spent(ui, 3);
    await click(ui, action, 'two');
    assert.equal(paidCalls, 2);
    spent(ui, 3 + cost);
  });

  test(`${operation} also settles after a new DeepSeek plan changes the page generation`, async () => {
    const pending = deferred(); let paidCalls = 0;
    const { ui } = setup({ paid: async (_url, body) => ++paidCalls === 1 ? pending.promise : Response.json({ profile: profile(body.id), credits: { used: cost } }) });
    await ui.refreshStatus(); await search(ui);
    const first = click(ui, action, 'one');
    await click(ui, 'generate_plan');
    pending.resolve(Response.json({ profile: profile('one'), credits: { used: cost } })); await first;
    assert.match(html(ui), /Unlocked one/); spent(ui, 1.5 + cost);
    await click(ui, action, 'two');
    assert.equal(paidCalls, 2); spent(ui, 1.5 + cost * 2);
  });
}

test('leaving keeps the old charge on its project and does not release a newer operation', async () => {
  const old = deferred(), current = deferred(); let paidCalls = 0;
  const { ui } = setup({ paid: async () => ++paidCalls === 1 ? old.promise : current.promise });
  await ui.refreshStatus(); await search(ui);
  const first = click(ui, 'unlock_profile', 'one');
  ui.leave(); await search(ui, otherProject);
  const second = click(ui, 'unlock_profile', 'one', otherProject);
  old.resolve(Response.json({ profile: profile('one'), credits: { used: 0.4 } })); await first;
  spent(ui, 1.9); spent(ui, 1.5, otherProject);
  assert.doesNotMatch(html(ui, otherProject), /Unlocked one/);
  await click(ui, 'unlock_profile', 'two', otherProject);
  assert.equal(paidCalls, 2, 'Old finally must not clear the new request ownership');
  current.resolve(Response.json({ profile: profile('one'), credits: { used: 0.4 } })); await second;
  spent(ui, 1.9, otherProject);
  await click(ui, 'unlock_profile', 'two', otherProject);
  assert.equal(paidCalls, 3);
});

test('paid public details survive searches without overwriting current do-not-contact metadata', async () => {
  const pending = deferred(); let searches = 0;
  const dnc = { id: 'blocked', name: 'Blocked creator', doNotContact: true, inProject: false };
  const { ui } = setup({ searchItems: () => [{ ...masked('one'), followers: ++searches === 1 ? 150000 : 160000, crmMatch: searches > 1 ? dnc : null }], paid: () => pending.promise });
  await ui.refreshStatus(); await search(ui);
  const first = click(ui, 'unlock_profile', 'one'); await search(ui);
  pending.resolve(Response.json({ profile: { ...profile('one'), crmMatch: null }, credits: { used: 0.4 } })); await first;
  assert.match(html(ui), /Unlocked one/);
  assert.match(html(ui), /不再联系/);
  assert.doesNotMatch(html(ui), /data-nox-action="join"/);
  assert.match(html(ui), /160K/);
  await search(ui);
  assert.match(html(ui), /Unlocked one/);
  assert.match(html(ui), /不再联系/);
});

test('older paid responses cannot overwrite a newer paid profile after leaving and returning', async () => {
  const old = deferred(), current = deferred(); let paidCalls = 0;
  const { ui } = setup({ paid: async () => ++paidCalls === 1 ? old.promise : current.promise });
  await ui.refreshStatus(); await search(ui);
  const first = click(ui, 'unlock_profile', 'one'); ui.leave();
  const second = click(ui, 'unlock_profile', 'one');
  current.resolve(Response.json({ profile: { ...profile('one'), name: 'Newer paid identity' }, credits: { used: 0.4 } })); await second;
  old.resolve(Response.json({ profile: { ...profile('one'), name: 'Older paid identity' }, credits: { used: 0.4 } })); await first;
  spent(ui, 2.3);
  assert.match(html(ui), /Newer paid identity/);
  assert.doesNotMatch(html(ui), /Older paid identity/);
});

test('paid details are not reused for the same opaque ID on another platform', async () => {
  const { ui, calls } = setup({
    searchItems: body => [{ ...masked('one'), platform: body.platform }],
    paid: async (_url, body) => Response.json({ profile: { ...profile(body.id), name: `Paid ${body.platform}` }, credits: { used: 0.4 } }),
  });
  await ui.refreshStatus(); await search(ui); await click(ui, 'unlock_profile', 'one');
  assert.match(html(ui), /Paid YouTube/);
  const next = form(); next.elements.platform = { value: 'TikTok' };
  await ui.handleSubmit({ target: next, preventDefault() {} }, project);
  assert.doesNotMatch(html(ui), /Paid YouTube/);
  await click(ui, 'unlock_profile', 'one');
  assert.match(html(ui), /Paid TikTok/);
  assert.deepEqual(calls.filter(call => call.url.endsWith('/profile')).map(call => call.body.platform), ['YouTube', 'TikTok']);
  spent(ui, 3.8);
});

test('a search interrupting a bulk unlock releases the batch without unlocking retired rows', async () => {
  const pending = deferred(); let paidCalls = 0;
  const { ui } = setup({ paid: async (_url, body) => ++paidCalls === 1 ? pending.promise : Response.json({ profile: profile(body.id), credits: { used: 0.4 } }) });
  await ui.refreshStatus(); await search(ui);
  const bulk = click(ui, 'unlock_all'); await search(ui);
  pending.resolve(Response.json({ profile: profile('one'), credits: { used: 0.4 } })); await bulk;
  assert.equal(paidCalls, 1, 'Do not continue buying profiles for a replaced result list');
  await click(ui, 'unlock_all');
  assert.equal(paidCalls, 2);
  spent(ui, 3.8);
});
