import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { operate } from '../lib/crm.mjs';
import { searchBody, normalizeCreator, searchCreators, creatorProfile, noxRequest, noxStatus, safeExternalUrl, NOX_ORIGIN } from '../lib/nox.mjs';
import { handleNoxRequest } from '../lib/nox-http.mjs';
import { createNoxSearchUI } from '../public/nox-search.mjs';
import { discoveryHash, parseDiscoveryRoute } from '../public/discovery-workspace.mjs';

const mock = data => async () => Response.json({ success: true, data });

test('search maps only supported criteria and caps chargeable result count', () => {
  assert.deepEqual(searchBody({ platform: 'YouTube', keywords: 'projector，home theater', country: '美国', size: '10万以下', count: 5, hasEmail: true, requirement: 'budget 800', api_key: 'ignored' }), {
    platform: 'youtube', keywords: ['projector', 'home theater'], keyword_match: 'any', page_size: 5, page_num: 1,
    country: ['US'], follower_max: 99999, has_email: true,
  });
  for (const invalid of [{ count: 100 }, { platform: 'shell' }, { keywords: '' }, { country: 'bogus' }])
    assert.throws(() => searchBody({ platform: 'YouTube', keywords: 'home', ...invalid }));
});

test('saved sourcing rules become explicit Nox filters, not free-text instructions', () => {
  assert.deepEqual(searchBody({
    platform: 'YouTube', keywords: 'projector,home theater', keywordMatch: 'all',
    excludeKeywords: 'gaming，shorts', accurate: '0.6', avgViewMin: '10000',
    publishedWithinDays: '90', excludeOfficial: true, count: 5,
  }), {
    platform: 'youtube', keywords: ['projector', 'home theater'], keyword_match: 'all',
    exclude_keywords: ['gaming', 'shorts'], accurate: 0.6, avg_view_min: 10000,
    published_within_days: 90, channel_type_infos: ['no_official'], page_size: 5, page_num: 1,
  });
  for (const patch of [{ keywordMatch: 'maybe' }, { accurate: '60' }, { avgViewMin: '-1' }, { publishedWithinDays: '999' }])
    assert.throws(() => searchBody({ platform: 'YouTube', keywords: 'projector', ...patch }));
});

test('unknown metrics remain unknown; masked names and opaque IDs are preserved', () => {
  const c = normalizeCreator({ id: 'opaque_123', nickname: 'Pro***ews', followers: 113000, avg_views: null, tags: ['projector'], country: 'US', has_email: null }, 'YouTube');
  assert.equal(c.noxId, 'opaque_123'); assert.equal(c.name, 'Pro***ews');
  assert.equal(c.avgViews, null); assert.equal(c.hasEmail, null); assert.equal(c.handle, '');
  assert.equal(c.profileUrl, '');
});

test('profile returns only documented display fields, never credentials or raw payload', async () => {
  const result = await creatorProfile('secret', { id: 'opaque', platform: 'YouTube' }, mock({
    creator_id: 'opaque', creator_name: 'Projector Reviews', channel_handle: 'projectorreviews',
    channel_url: 'https://www.youtube.com/channel/UCqHxIwwvjLDBHwDoSAD957w',
    api_key: 'secret', private_notes: 'not for client',
  }));
  assert.equal(result.profile.name, 'Projector Reviews');
  assert.ok(result.profile.profileUrl.startsWith('https://www.youtube.com/'));
  assert.equal(JSON.stringify(result).includes('secret'), false);
  assert.equal(JSON.stringify(result).includes('private_notes'), false);
});

test('external links reject javascript, credentialed and misleading hosts', () => {
  for (const url of ['javascript:alert(1)', 'https://youtube.com.evil.test/a', 'https://user@youtube.com/a', 'http://youtube.com/a'])
    assert.equal(safeExternalUrl(url), '');
  assert.equal(safeExternalUrl('https://www.youtube.com/@MKBHD'), 'https://www.youtube.com/@MKBHD');
});

test('requests send credentials only to fixed Nox origin and do not follow redirects', async () => {
  let calls = 0;
  const result = await searchCreators('private-key', { platform: 'YouTube', keywords: 'projector' }, async (url, init) => {
    calls++;
    assert.equal(url, NOX_ORIGIN + '/api/v1/creators/search');
    assert.equal(init.headers.Authorization, 'Bearer private-key');
    assert.equal(init.redirect, 'manual');
    return Response.json({ success: true, data: { items: [] }, credits: { used: 0, remaining: 50 } });
  });
  assert.equal(calls, 1); assert.deepEqual(result.items, []);
  assert.equal(JSON.stringify(result).includes('private-key'), false);
});

test('redirect responses are rejected without a second credentialed request', async () => {
  let calls = 0;
  await assert.rejects(noxRequest('private-key', '/api/v1/quota', undefined, async (url, init) => {
    calls++;
    assert.equal(init.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'https://example.com/' } });
  }), error => error.status === 502);
  assert.equal(calls, 1);
});

test('quota/auth/permission failures are distinguishable and never retried', async () => {
  for (const [code, expected] of [['INSUFFICIENT_CREDIT', 402], ['INVALID_API_KEY', 401], ['FORBIDDEN', 403]]) {
    let calls = 0;
    await assert.rejects(noxRequest('secret', '/api/v1/quota', undefined, async (_url, init) => {
      calls++;
      assert.equal(init.headers['Content-Type'], undefined);
      return Response.json({ success: false, error_code: code, summary: 'secret must not be echoed' });
    }), e => e.status === expected && !e.message.includes('secret'));
    assert.equal(calls, 1);
  }
  for (const status of [401, 403, 429]) {
    await assert.rejects(noxRequest('secret', '/api/v1/quota', undefined, async () => new Response('<html>gateway</html>', { status })), e => e.status === status && !e.message.includes('secret'));
  }
  await assert.rejects(noxRequest('secret', '/api/v1/quota', undefined, async () => new Response('<html>not json</html>', { status: 200 })), e => e.status === 502 && e.code === 'INVALID_RESPONSE');
});

const migrations = [
  '../drizzle/0000_free_leo.sql',
  '../drizzle/0001_rainy_wildside.sql',
  '../drizzle/0002_youtube_screening.sql',
  '../drizzle/0003_colorful_pixie.sql',
  '../drizzle/0004_identity_and_indexes.sql',
].map(file => readFileSync(new URL(file, import.meta.url), 'utf8'));

function d1(sqlite) {
  const prep = (sql, args = []) => ({
    bind: (...next) => prep(sql, next),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => { const r = sqlite.prepare(sql).run(...args); return { meta: { changes: r.changes } }; },
    exec: () => sqlite.prepare(sql).run(...args),
  });
  return {
    prepare: sql => prep(sql),
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const results = statements.map(s => { const r = s.exec(); return { meta: { changes: r.changes } }; }); sqlite.exec('COMMIT'); return results; }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
}

let sqlite, db, admin, viewer, projectId, existingCreatorId, blockedCreatorId;

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const sql of migrations.flatMap(m => m.split('--> statement-breakpoint'))) {
    if (sql.trim()) sqlite.exec(sql);
  }
  db = d1(sqlite);
  const now = new Date().toISOString();
  sqlite.prepare('INSERT INTO crm_members (id,email,name,role,active,created_at) VALUES (?,?,?,?,1,?)').run('u-admin', 'admin@team.test', 'Admin', 'admin', now);
  sqlite.prepare('INSERT INTO crm_members (id,email,name,role,active,created_at) VALUES (?,?,?,?,1,?)').run('u-view', 'view@team.test', 'Viewer', 'viewer', now);
  admin = { id: 'u-admin', email: 'admin@team.test', name: 'Admin', role: 'admin', active: 1 };
  viewer = { id: 'u-view', email: 'view@team.test', name: 'Viewer', role: 'viewer', active: 1 };
  projectId = (await operate(db, admin, 'project.save', { name: 'US Beauty' })).id;
  existingCreatorId = (await operate(db, admin, 'creator.save', {
    name: 'Existing Glow', platform: 'YouTube', handle: 'existingglow', profile_url: 'https://www.youtube.com/@existingglow',
  })).id;
  blockedCreatorId = (await operate(db, admin, 'creator.save', {
    name: 'Blocked Creator', platform: 'Instagram', handle: 'blocked_ig', profile_url: 'https://www.instagram.com/blocked_ig',
  })).id;
  const blockedRow = sqlite.prepare('SELECT version FROM crm_creators WHERE id=?').get(blockedCreatorId);
  await operate(db, admin, 'creator.block', { id: blockedCreatorId, version: blockedRow.version, block: true, reason: '明确拒联' });
});

test('searchBody validates follower range, country codes and count=20', () => {
  const payload = searchBody({
    platform: 'YouTube',
    keywords: 'makeup, skincare tutorial',
    excludeKeywords: 'gaming',
    country: 'US',
    followerMin: '100000',
    followerMax: '500000',
    avgViewMin: '10000',
    publishedWithinDays: '90',
    accurate: '0.6',
    count: 20,
    hasEmail: true,
    excludeOfficial: true,
  });
  assert.deepEqual(payload, {
    platform: 'youtube',
    keywords: ['makeup', 'skincare tutorial'],
    keyword_match: 'any',
    page_size: 20,
    page_num: 1,
    exclude_keywords: ['gaming'],
    accurate: 0.6,
    avg_view_min: 10000,
    published_within_days: 90,
    channel_type_infos: ['no_official'],
    country: ['US'],
    follower_min: 100000,
    follower_max: 500000,
    has_email: true,
  });
  assert.throws(() => searchBody({ platform: 'YouTube', keywords: 'a', followerMin: '500', followerMax: '100' }), /粉丝上限不能低于下限/);
});

test('noxStatus reports unconfigured state and configured quota/pricing with extension capabilities', async () => {
  const missing = await noxStatus('');
  assert.equal(missing.connected, false);
  assert.equal(missing.code, 'NOT_CONFIGURED');
  assert.equal(missing.capabilities.search, true);
  assert.equal(missing.capabilities.audience, true);
  assert.equal(missing.capabilities.email, false);

  const ok = await noxStatus('nox_test_secret_123', async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer nox_test_secret_123');
    assert.equal(new URL(url).origin, NOX_ORIGIN);
    if (url.endsWith('/api/v1/quota')) return Response.json({ success: true, data: { remaining_credit: 6800.55, used_credit: 1199.45 } });
    if (url.endsWith('/api/v1/pricing/tools')) return Response.json({ success: true, data: { items: [{ action: 'discover_creators', unit_credit: 0.4 }] } });
    throw Error('unexpected url ' + url);
  });
  assert.equal(ok.connected, true);
  assert.equal(ok.remaining, 6800.55);
  assert.equal(ok.searchPrice, 0.4);
  assert.ok(!JSON.stringify(ok).includes('nox_test_secret_123'));
});

test('handleNoxRequest enforces auth, CSRF, viewer block, enriches CRM matches and logs audit', async () => {
  const fakeFetcher = async (url) => {
    if (url.endsWith('/api/v1/quota')) return Response.json({ success: true, data: { remaining_credit: 5000 } });
    if (url.endsWith('/api/v1/pricing/tools')) return Response.json({ success: true, data: { items: [{ action: 'discover_creators', unit_credit: 0.4 }] } });
    if (url.endsWith('/api/v1/creators/search')) {
      return Response.json({
        success: true,
        credits: { used: 0.4, remaining: 4999.6 },
        data: {
          items: [
            { id: 'nox-1', nickname: 'Existing Glow', handle: '@existingglow', followers: 180000, avg_views: 25000, engagement_rate: 0.042, country: 'US', tags: ['Beauty', 'Makeup'], has_email: true, profile_url: 'https://www.youtube.com/@existingglow' },
            { id: 'nox-2', nickname: 'Fresh Creator', handle: 'freshcreator', followers: 120000, avg_views: 15000, engagement_rate: 0.05, country: 'US', tags: ['Skincare'], has_email: false, profile_url: 'https://www.youtube.com/channel/UC1234567890123456789012' },
          ],
        },
      });
    }
    throw Error('unexpected ' + url);
  };

  const anon = await handleNoxRequest(new Request('https://crm.example/api/nox/status'), 'status', { db, actor: null, apiKey: 'nox_secret', fetcher: fakeFetcher });
  assert.equal(anon.status, 401);

  const viewerStatus = await handleNoxRequest(new Request('https://crm.example/api/nox/status'), 'status', { db, actor: viewer, apiKey: 'nox_secret', fetcher: fakeFetcher });
  assert.equal(viewerStatus.status, 200);
  assert.equal((await viewerStatus.json()).canSearch, false);

  const viewerSearch = await handleNoxRequest(new Request('https://crm.example/api/nox/search', {
    method: 'POST', headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'YouTube', keywords: 'makeup' }),
  }), 'search', { db, actor: viewer, apiKey: 'nox_secret', fetcher: fakeFetcher });
  assert.equal(viewerSearch.status, 403);

  const foreign = await handleNoxRequest(new Request('https://crm.example/api/nox/search', {
    method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'YouTube', keywords: 'makeup' }),
  }), 'search', { db, actor: admin, apiKey: 'nox_secret', fetcher: fakeFetcher });
  assert.equal(foreign.status, 403);

  const res = await handleNoxRequest(new Request('https://crm.example/api/nox/search', {
    method: 'POST', headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'YouTube', keywords: 'makeup', projectId }),
  }), 'search', { db, actor: admin, apiKey: 'nox_secret', fetcher: fakeFetcher });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items.length, 2);
  assert.equal(body.items[0].crmMatch.id, existingCreatorId);
  assert.equal(body.items[0].crmMatch.inProject, false);
  assert.equal(body.items[1].crmMatch, null);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM crm_audit WHERE action='nox.search'").get().n, 1);

  const igRes = await handleNoxRequest(new Request('https://crm.example/api/nox/search', {
    method: 'POST', headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'Instagram', keywords: 'beauty', projectId }),
  }), 'search', {
    db, actor: admin, apiKey: 'nox_secret',
    fetcher: async () => Response.json({
      success: true, credits: { used: 0.4, remaining: 4999.2 },
      data: { items: [{ id: 'nox-ig', nickname: 'Blocked IG', handle: 'blocked_ig', followers: 90000, profile_url: 'https://www.instagram.com/blocked_ig' }] },
    }),
  });
  const igBody = await igRes.json();
  assert.equal(igBody.items[0].crmMatch.doNotContact, true);
});

test('discovery route supports source=nox and Nox UI supports search, CRM join and send-to-AI-screening', async () => {
  assert.equal(discoveryHash('p1', 'nox'), 'discovery/p1?source=nox');
  assert.deepEqual(parseDiscoveryRoute('#discovery/p1?source=nox'), { projectId: 'p1', sourceType: 'nox' });

  const crmCalls = [], sent = [], toasts = [];
  const project = { id: 'p1', name: 'US Beauty', brief: 'Beauty brief' };
  const ui = createNoxSearchUI({
    api: async (action, input) => { crmCalls.push([action, input]); return { id: 'created-c1' }; },
    refreshCRM: async () => {},
    toast: msg => toasts.push(msg),
    onRepaint: () => {},
    onSendToScreening: (text, count) => sent.push({ text, count }),
    fetcher: async (url) => {
      if (url === '/api/nox/status') return Response.json({ connected: true, remaining: 6800, searchPrice: 0.4, canSearch: true, capabilities: { search: true } });
      if (url === '/api/nox/search') {
        return Response.json({
          credits: { used: 0.4, remaining: 6799.6 },
          items: [
            { noxId: 'n1', name: '<script>Glow</script>', platform: 'YouTube', handle: 'glowyt', followers: 150000, avgViews: 20000, engagementRate: 0.05, country: '美国', niche: 'Beauty', hasEmail: true, profileUrl: 'https://www.youtube.com/@glowyt', crmMatch: null },
            { noxId: 'n2', name: 'Blocked', platform: 'YouTube', handle: 'dncyt', followers: 80000, avgViews: 10000, engagementRate: 0.03, country: '美国', niche: '', hasEmail: false, profileUrl: 'https://www.youtube.com/@dncyt', crmMatch: { id: 'c-dnc', name: 'Blocked', doNotContact: true, inProject: false } },
          ],
        });
      }
      throw Error('unexpected ' + url);
    },
  });

  await ui.refreshStatus();
  assert.match(ui.render({ project, writable: true }), /聚星已连接 · 剩余 6,800 积分/);

  const formEl = {
    dataset: { noxForm: 'search' },
    elements: {
      platform: { value: 'YouTube' }, keywords: { value: 'beauty' }, keywordMatch: { value: 'any' },
      excludeKeywords: { value: '' }, accurate: { value: '0' }, country: { value: '美国' },
      followerMin: { value: '100000' }, followerMax: { value: '' }, avgViewMin: { value: '' },
      publishedWithinDays: { value: '不限' }, count: { value: '5' },
      hasEmail: { checked: false }, excludeOfficial: { checked: false },
    },
  };
  await ui.handleSubmit({ target: formEl, preventDefault() {} }, project);
  const html = ui.render({ project, writable: true });
  assert.doesNotMatch(html, /<script>Glow/);
  assert.match(html, /&lt;script&gt;Glow/);
  assert.match(html, /不再联系/);
  assert.match(html, /data-nox-action="join" data-nox-id="n1"/);
  assert.doesNotMatch(html, /data-nox-action="join" data-nox-id="n2"/);

  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'join', noxId: 'n1' } }) }, preventDefault() {} }, project);
  assert.equal(crmCalls[0][0], 'creator.save');
  assert.equal(crmCalls[0][1].project_id, 'p1');
  assert.equal(crmCalls[0][1].source, '聚星数据库');
  assert.doesNotMatch(html, /送入 AI 深筛/);
});
