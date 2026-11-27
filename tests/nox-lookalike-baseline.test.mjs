import test from 'node:test';
import assert from 'node:assert/strict';
import { createNoxSearchUI } from '../public/nox-search.mjs';

const project = { id: 'baseline-project', name: 'Baseline', brief: 'Find suitable creators for a campaign' };
const form = (mode, values) => ({ dataset: { noxForm: mode }, elements: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === 'boolean' ? { checked: value } : { value }])) });
const submit = (ui, mode, values) => ui.handleSubmit({ target: form(mode, values), preventDefault() {} }, project);
const click = (ui, values) => ui.handleClick({ target: { closest: () => ({ dataset: values }) } }, project);
const strict = { keywords: 'makeup', country: '美国', followerMin: '100000', followerMax: '500000', avgViewMin: '30000', hasEmail: true, followerCountry: '美国' };
const similar = { targetPlatform: 'TikTok', sourceUrl: 'https://www.tiktok.com/@seed', country: '德国', followerMin: '50000', avgViewMin: '20000' };
const result = { noxId: 'craft', name: 'Craft creator', platform: 'TikTok', followers: 65000, avgViews: 25000, country: '德国', countryCode: 'DE', niche: 'Cricut', hasEmail: false };

async function setup() {
  const calls = [];
  const ui = createNoxSearchUI({
    api: async () => ({}), refreshCRM: async () => {}, toast() {}, onRepaint() {},
    fetcher: async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null; calls.push({ url, body });
      if (url.endsWith('/status')) return Response.json({ connected: true, searchPrice: 0.15, canPlan: true, modelConfigured: true });
      if (url.endsWith('/plan')) return Response.json({ plan: { platform: 'YouTube', lanes: [{ label: 'New strict plan', keywords: ['makeup'], keywordMatch: 'any' }], filters: strict, excludeKeywords: ['cricut'] } });
      return Response.json({ items: [result], credits: { used: 1.5 } });
    },
  });
  await ui.refreshStatus(); return { ui, calls };
}

test('cross-platform lookalikes are graded against their own executed filters, not an earlier search', async () => {
  const { ui, calls } = await setup();
  await submit(ui, 'search', strict);
  await click(ui, { noxAction: 'switch_mode', noxMode: 'lookalikes' });
  await submit(ui, 'lookalikes', similar);
  const request = calls.find(c => c.url.endsWith('/lookalikes')).body;
  assert.equal(request.targetPlatform, 'TikTok'); assert.equal(request.country, '德国');
  let html = ui.render({ project, writable: true });
  assert.match(html, /data-nox-tier="T1"[^>]*>T1 严格达标 <em>1<\/em>/);
  assert.doesNotMatch(html, /粉丝 65,000 &lt; 100,000|标签未命中关键词|缺少真实受众/);
  await click(ui, { noxAction: 'generate_plan' });
  html = ui.render({ project, writable: true });
  assert.match(html, /data-nox-tier="T1"[^>]*>T1 严格达标 <em>1<\/em>/);
  await click(ui, { noxAction: 'set_tier_filter', noxTier: 'T1' });
  assert.match(ui.render({ project, writable: true }), /Craft creator/);
});

test('a generated plan cannot regrade an already executed normal-search result', async () => {
  const { ui } = await setup();
  await submit(ui, 'search', { keywords: 'cricut', country: '德国', followerMin: '50000', avgViewMin: '20000', hasEmail: false });
  assert.match(ui.render({ project, writable: true }), /data-nox-tier="T1"[^>]*>T1 严格达标 <em>1<\/em>/);
  await click(ui, { noxAction: 'generate_plan' });
  assert.match(ui.render({ project, writable: true }), /data-nox-tier="T1"[^>]*>T1 严格达标 <em>1<\/em>/);
});

test('lookalike grading still enforces its own country and numeric thresholds', async () => {
  const { ui } = await setup();
  await submit(ui, 'lookalikes', { ...similar, country: '美国', followerMin: '100000', avgViewMin: '30000' });
  const html = ui.render({ project, writable: true });
  assert.match(html, /data-nox-tier="T1"[^>]*>T1 严格达标 <em>0<\/em>/);
  assert.match(html, /data-nox-tier="excluded"[^>]*>排除\/偏差 <em>1<\/em>/);
});
