import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCreatorTier, sortTieredItems, diagnosePoolHealth } from '../public/shared/nox-tiering.mjs';
import { createNoxSearchUI } from '../public/nox-search.mjs';

const baseline = { keywords: 'makeup', country: '美国', followerMin: '100000', followerMax: '500000', avgViewMin: '10000', hasEmail: true };
const known = { noxId: 'known', name: 'Known creator', platform: 'YouTube', handle: 'known', followers: 150000, avgViews: 20000, countryCode: 'US', niche: 'makeup', hasEmail: true };

test('unknown required metrics remain pending with explicit gaps instead of passing T1', () => {
  const result = evaluateCreatorTier({ noxId: 'unknown', followers: null, avgViews: null, countryCode: 'OTHERS', hasEmail: null }, baseline);
  assert.equal(result.tier, 'pending');
  assert.equal(result.tierLabel, '待核实');
  assert.deepEqual(result.missing.map(m => m.field), ['followers', 'avgViews', 'country', 'hasEmail', 'tags']);
  assert.deepEqual(result.misses, [], 'unknown data is separate from a verified failure');
  assert.equal(evaluateCreatorTier(known, baseline).tier, 'T1');
});

test('non-finite required metrics cannot pass while real zero values remain known failures', () => {
  for (const value of [null, undefined, NaN, Infinity, '150000']) {
    const result = evaluateCreatorTier({ ...known, followers: value }, baseline);
    assert.equal(result.tier, 'pending');
    assert.deepEqual(result.missing.map(m => m.field), ['followers']);
  }
  for (const field of ['followers', 'avgViews']) {
    const result = evaluateCreatorTier({ ...known, [field]: 0 }, baseline);
    assert.equal(result.tier, 'T2');
    assert.equal(result.missing.length, 0);
    assert.equal(result.misses.length, 1);
  }
});

test('a verified miss and an unresolved requirement cannot be described as only one miss', () => {
  const result = evaluateCreatorTier({ ...known, followers: 90000, avgViews: null }, baseline);
  assert.equal(result.tier, 'pending');
  assert.equal(result.misses.length, 1);
  assert.deepEqual(result.missing.map(m => m.field), ['avgViews']);
  const excluded = evaluateCreatorTier({ ...known, followers: 90000, countryCode: 'GB', avgViews: null }, baseline);
  assert.equal(excluded.tier, 'excluded', 'multiple verified misses retain their existing exclusion priority');
});

test('audience country and gender are independently marked unknown until the requested evidence is present', () => {
  const form = { ...baseline, followerCountry: '美国', followerFemalePctMin: '60' };
  const missing = evaluateCreatorTier(known, form);
  assert.equal(missing.tier, 'pending');
  assert.deepEqual(missing.missing.map(m => m.field), ['followerCountry', 'followerFemalePctMin']);
  const partial = evaluateCreatorTier({ ...known, audience: { femalePct: 80 } }, form);
  assert.deepEqual(partial.missing.map(m => m.field), ['followerCountry']);
  const verified = evaluateCreatorTier({ ...known, audience: { femalePct: 80, regions: [{ code: 'US', pct: 58 }] } }, form);
  assert.equal(verified.tier, 'T1');
  assert.equal(verified.missing.length, 0);
});

test('pending data is counted separately from excluded candidates and does not invent unrequested gaps', () => {
  assert.equal(evaluateCreatorTier({}, {}).missing.length, 0);
  const pending = evaluateCreatorTier({ ...known, noxId: 'pending', avgViews: null }, baseline);
  const t2 = evaluateCreatorTier({ ...known, noxId: 't2', avgViews: 5000 }, baseline);
  const excluded = evaluateCreatorTier({ ...known, noxId: 'excluded', followers: 90000, avgViews: 5000 }, baseline);
  const map = new Map([['known', evaluateCreatorTier(known, baseline)], ['pending', pending], ['t2', t2], ['excluded', excluded]]);
  const items = [{ noxId: 'excluded' }, { noxId: 'pending' }, { noxId: 't2' }, known];
  assert.deepEqual(sortTieredItems(items, map).map(x => x.noxId), ['known', 't2', 'pending', 'excluded']);
  const health = diagnosePoolHealth({ items, tieredMap: map });
  assert.equal(health.pendingCount, 1);
  assert.equal(health.excludedCount, 1);
  assert.equal(health.t1Count, 1);
  assert.equal(health.t2Count, 1);
});

test('the result list, pending filter and drawer expose gaps without claiming full qualification', async () => {
  const project = { id: 'tier-project', name: 'Review', brief: 'Find US makeup creators' };
  const ui = createNoxSearchUI({
    api: async () => ({}), refreshCRM: async () => {}, toast() {}, onRepaint() {},
    fetcher: async url => url.endsWith('/status')
      ? Response.json({ connected: true, remaining: 100, searchPrice: 0.15 })
      : Response.json({ items: [known, { ...known, noxId: 'unknown', name: 'Unknown creator', followers: null, avgViews: null, countryCode: '' }], credits: { used: 0.3, remaining: 99.7 } }),
  });
  await ui.refreshStatus();
  const form = { dataset: { noxForm: 'search' }, elements: Object.fromEntries(Object.entries(baseline).map(([key, value]) => [key, key === 'hasEmail' ? { checked: value } : { value }])) };
  await ui.handleSubmit({ target: form, preventDefault() {} }, project);
  const click = data => ui.handleClick({ target: { closest: () => ({ dataset: data }) } }, project);
  let html = ui.render({ project, writable: true });
  assert.match(html, /data-nox-tier="pending"[^>]*>待核实 <em>1<\/em>/);
  assert.match(html, /缺少粉丝数/);
  await click({ noxAction: 'set_tier_filter', noxTier: 'pending' });
  html = ui.render({ project, writable: true });
  assert.match(html, /Unknown creator/);
  assert.doesNotMatch(html, /Known creator/);
  await click({ noxAction: 'open_drawer', noxId: 'unknown' });
  html = ui.render({ project, writable: true });
  assert.match(html, /缺少粉丝数/);
  assert.doesNotMatch(html, /完全符合当前原始严格标准/);
});
