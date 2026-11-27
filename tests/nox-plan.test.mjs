import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { operate } from '../lib/crm.mjs';
import {
  searchBody, lookalikesBody, normalizeCreator, findLookalikes, NOX_ORIGIN,
} from '../lib/nox.mjs';
import { planNoxSearch } from '../lib/nox-plan.mjs';
import { handleNoxRequest } from '../lib/nox-http.mjs';
import { createNoxSearchUI } from '../public/nox-search.mjs';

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

let sqlite, db, admin, viewer, projectId;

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
  projectId = (await operate(db, admin, 'project.save', { name: 'Sheglam US/DE' })).id;
  const blockedId = (await operate(db, admin, 'creator.save', {
    name: 'DNC TikTok', platform: 'TikTok', handle: 'dnc_tt', profile_url: 'https://www.tiktok.com/@dnc_tt',
  })).id;
  const row = sqlite.prepare('SELECT version FROM crm_creators WHERE id=?').get(blockedId);
  await operate(db, admin, 'creator.block', { id: blockedId, version: row.version, block: true, reason: '明确拒联' });
});

test('searchBody maps audience filters, UK->GB normalization, pagination cursor and platform-only guards', () => {
  const tt = searchBody({
    platform: 'TikTok',
    keywords: 'grwm makeup, everyday makeup',
    excludeKeywords: 'cosplay, sfx',
    followerCountry: 'UK',
    followerFemalePctMin: '40',
    followerLanguage: '英语',
    gender: 'female',
    viewPerFollowersMin: '0.3',
    excludeDisputed: true,
    excludeOfficial: true,
    youtubeLength: 'long', // must be ignored on TikTok
    count: 10,
    pageNum: 2,
    searchAfter: [123.5, 'tt_1'],
  });
  assert.deepEqual(tt, {
    platform: 'tiktok',
    keywords: ['grwm makeup', 'everyday makeup'],
    keyword_match: 'any',
    page_size: 10,
    page_num: 2,
    search_after: [123.5, 'tt_1'],
    exclude_keywords: ['cosplay', 'sfx'],
    view_per_followers_min: 0.3,
    channel_type_infos: ['no_official'],
    exclude_disputed: true,
    follower_countries: ['GB'],
    follower_female_pct_min: 40,
    follower_language: ['en'],
    gender: 'female',
  });
  assert.equal('video_type' in tt, false);
  assert.equal('primary_video_length_type' in tt, false);

  const yt = searchBody({ platform: 'YouTube', keywords: 'desk setup', youtubeLength: 'long', count: 10 });
  assert.equal(yt.video_type, 2);
  assert.equal(yt.primary_video_length_type, 'long');

  assert.throws(() => searchBody({ platform: 'YouTube', keywords: 'a', pageNum: 1, searchAfter: [1, 'a'] }), /翻页游标/);
  assert.throws(() => searchBody({ platform: 'YouTube', keywords: 'a', followerFemalePctMin: '150' }), /女性受众/);

  const ukCreator = normalizeCreator({ id: 'uk1', nickname: 'UK Creator', country: 'UK' }, 'TikTok');
  assert.equal(ukCreator.country, '英国');
  assert.equal(ukCreator.countryCode, 'GB');
});

test('lookalikesBody validates source selector, rejects unsafe URLs and builds cross-platform request', async () => {
  const byUrl = lookalikesBody({
    sourceUrl: 'https://www.tiktok.com/@seedbeauty',
    targetPlatform: 'Instagram',
    country: '德国',
    language: '德语',
    followerMin: '100000',
    avgViewMin: '10000',
    sortField: 'last10VideoAvgViews',
    count: 10,
  });
  assert.deepEqual(byUrl, {
    target_platform: 'instagram',
    url: 'https://www.tiktok.com/@seedbeauty',
    page_size: 10,
    page_num: 1,
    country: ['DE'],
    language: ['de'],
    follower_min: 100000,
    avg_view_min: 10000,
    sort_field: 'last10VideoAvgViews',
  });

  const byId = lookalikesBody({ sourceCreatorId: 'opaque_seed_1', targetPlatform: 'TikTok' });
  assert.equal(byId.source_creator_id, 'opaque_seed_1');
  assert.equal(byId.page_size, 10);
  assert.equal(byId.sort_field, 'related');

  assert.throws(() => lookalikesBody({ targetPlatform: 'TikTok' }), /标杆达人/);
  assert.throws(() => lookalikesBody({ sourceUrl: 'https://evil.example/@x', targetPlatform: 'TikTok' }), /主页链接/);
  assert.throws(() => lookalikesBody({ sourceCreatorId: 'id1', sourceUrl: 'https://www.tiktok.com/@a', targetPlatform: 'TikTok' }), /标杆达人/);

  let seenUrl = '';
  const result = await findLookalikes('nox_key', { sourceCreatorId: 'seed_1', targetPlatform: 'TikTok' }, async (url, init) => {
    seenUrl = url;
    assert.equal(init.redirect, 'manual');
    return Response.json({
      success: true,
      credits: { used: 1.5, remaining: 4998.5 },
      data: { items: [{ id: 'lk1', nickname: 'Sim Glow', handle: 'simglow', followers: 140000, avg_views: 25000, country: 'US', profile_url: 'https://www.tiktok.com/@simglow' }] },
    });
  });
  assert.equal(seenUrl, NOX_ORIGIN + '/api/v1/creators/lookalikes');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].platform, 'TikTok');
});

test('planNoxSearch parses and sanitizes DeepSeek JSON plan and round-2 calibration', async () => {
  const samplePlan = {
    lanes: [
      { label: '德区平价彩妆', keywords: ['schminken', 'drogerie makeup', 'grwm deutsch'], keywordMatch: 'any', rationale: '使用德语本地词定位真实日常化妆达人。' },
      { label: '开架实测', keywords: ['dm haul makeup', 'makeup test'], keywordMatch: 'any', rationale: '定位高性价比开架测评。' },
    ],
    excludeKeywords: ['cosplay', 'sfx', 'lash tech', 'cosplay'],
    filters: {
      followerCountry: 'DE',
      country: null,
      followerLanguage: 'de',
      followerFemalePctMin: 40,
      gender: 'female',
      followerMin: 100000,
      followerMax: 50000, // invalid max < min must be dropped
      avgViewMin: 10000,
      publishedWithinDays: 30,
      accurate: '0.6',
      excludeOfficial: true,
      excludeDisputed: true,
      hasEmail: false,
      youtubeLength: 'long', // must be cleared on TikTok
    },
    manualCheckNotes: ['需抽看 10 秒原片确认真实口播上脸与滤镜程度。'],
    calibrationSummary: '已根据打回的特效妆样本新增 cosplay / sfx 排除词，并将搜索词收敛到德语日常妆容。',
  };

  let capturedBody = null;
  const out = await planNoxSearch({
    apiKey: 'ds_test_key',
    model: 'deepseek-chat',
    input: {
      platform: 'TikTok',
      brief: '寻找德国 10 万粉以上彩妆口播达人，近 30 天均播 1 万以上，女性受众 40% 以上',
      rejectedSamples: [{ name: 'FX Artist', niche: 'SFX', reason: '纯特效妆，不是日常彩妆' }],
    },
    fetcher: async (url, init) => {
      assert.equal(url, 'https://api.deepseek.com/chat/completions');
      capturedBody = JSON.parse(init.body);
      return Response.json({
        model: 'deepseek-chat',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(samplePlan) } }],
      });
    },
  });

  assert.ok(capturedBody.messages[1].content.includes('FX Artist'));
  assert.equal(out.plan.filters.followerCountry, '德国');
  assert.equal(out.plan.filters.followerLanguage, '德语');
  assert.equal(out.plan.filters.followerMax, '');
  assert.equal(out.plan.filters.youtubeLength, 'all');
  assert.deepEqual(out.plan.excludeKeywords, ['cosplay', 'sfx', 'lash tech']);
  assert.match(out.plan.calibrationSummary, /cosplay/);

  await assert.rejects(() => planNoxSearch({ apiKey: '', model: '', input: { platform: 'TikTok', brief: '寻找美妆达人 10 万粉' } }), e => e.status === 503);
});

test('handleNoxRequest serves plan (0 Nox credits) and lookalikes with CRM DNC enrichment and audit', async () => {
  const fetcher = async (url) => {
    if (url.startsWith('https://api.deepseek.com/')) {
      return Response.json({
        model: 'deepseek-chat',
        choices: [{
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              lanes: [{ label: '美区日常彩妆', keywords: ['grwm makeup', 'full face makeup'], keywordMatch: 'any', rationale: '聚焦日常全脸化妆。' }],
              excludeKeywords: ['cosplay', 'sfx'],
              filters: { followerCountry: 'US', followerFemalePctMin: 40, followerMin: 100000, avgViewMin: 10000, publishedWithinDays: 30, accurate: '0.6' },
              manualCheckNotes: ['需核实真实上脸效果与报价。'],
            }),
          },
        }],
      });
    }
    if (url.endsWith('/api/v1/creators/lookalikes')) {
      return Response.json({
        success: true,
        credits: { used: 1.5, remaining: 6000 },
        data: {
          items: [
            { id: 'lk-dnc', nickname: 'DNC TikTok', handle: 'dnc_tt', followers: 120000, avg_views: 18000, country: 'US', profile_url: 'https://www.tiktok.com/@dnc_tt' },
            { id: 'lk-ok', nickname: 'Clean Beauty', handle: 'cleanbeauty', followers: 180000, avg_views: 35000, country: 'US', profile_url: 'https://www.tiktok.com/@cleanbeauty' },
          ],
        },
      });
    }
    throw Error('unexpected ' + url);
  };

  // Viewer blocked from plan
  const vPlan = await handleNoxRequest(new Request('https://crm.example/api/nox/plan', {
    method: 'POST', headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'TikTok', brief: '寻找美国彩妆达人', projectId }),
  }), 'plan', { db, actor: viewer, apiKey: 'nox_secret', deepseekApiKey: 'ds_secret', deepseekModel: 'deepseek-chat', fetcher });
  assert.equal(vPlan.status, 403);

  // Admin plan works without calling Nox API
  const okPlan = await handleNoxRequest(new Request('https://crm.example/api/nox/plan', {
    method: 'POST', headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'TikTok', brief: '寻找美国 10 万粉彩妆口播达人', projectId }),
  }), 'plan', { db, actor: admin, apiKey: '', deepseekApiKey: 'ds_secret', deepseekModel: 'deepseek-chat', fetcher });
  assert.equal(okPlan.status, 200);
  const planBody = await okPlan.json();
  assert.equal(planBody.plan.filters.followerCountry, '美国');

  // Lookalikes enriches DNC and writes audit
  const okLk = await handleNoxRequest(new Request('https://crm.example/api/nox/lookalikes', {
    method: 'POST', headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceUrl: 'https://www.tiktok.com/@seed1', targetPlatform: 'TikTok', projectId }),
  }), 'lookalikes', { db, actor: admin, apiKey: 'nox_secret', deepseekApiKey: 'ds_secret', deepseekModel: 'deepseek-chat', fetcher });
  assert.equal(okLk.status, 200);
  const lkBody = await okLk.json();
  assert.equal(lkBody.items[0].crmMatch.doNotContact, true);
  assert.equal(lkBody.items[1].crmMatch, null);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM crm_audit WHERE action='nox.plan'").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM crm_audit WHERE action='nox.lookalikes'").get().n, 1);
});

test('Nox UI supports DeepSeek plan generation, lane switching, pagination, rejection calibration and lookalike seeding', async () => {
  const requests = [];
  const project = { id: 'p-agency', name: 'Sheglam', brief: '寻找美国 TikTok 10 万粉以上彩妆口播达人，女性受众 40% 以上' };
  const ui = createNoxSearchUI({
    api: async () => ({ id: 'c-new' }),
    refreshCRM: async () => {},
    toast: () => {},
    onRepaint: () => {},
    onSendToScreening: () => {},
    fetcher: async (url, init) => {
      const parsed = init?.body ? JSON.parse(init.body) : null;
      requests.push([url, parsed]);
      if (url === '/api/nox/status') {
        return Response.json({ connected: true, remaining: 5000, searchPrice: 0.6, lookalikesPrice: 0.6, canSearch: true, canPlan: true, modelConfigured: true });
      }
      if (url === '/api/nox/plan') {
        const isCal = Boolean(parsed?.rejectedSamples?.length);
        return Response.json({
          model: 'deepseek-chat',
          plan: {
            platform: parsed.platform,
            lanes: [
              { label: isCal ? '校准后日常口播' : '日常全脸 GRWM', keywords: isCal ? ['everyday makeup talk', 'real skin makeup'] : ['grwm makeup', 'full face makeup'], keywordMatch: 'any', rationale: '聚焦真实上脸。' },
              { label: '开架测评', keywords: ['drugstore makeup', 'affordable makeup'], keywordMatch: 'any', rationale: '平价定位。' },
            ],
            excludeKeywords: isCal ? ['cosplay', 'sfx', 'heavy filter'] : ['cosplay', 'sfx'],
            filters: { followerCountry: '美国', followerFemalePctMin: '40', followerMin: '100000', avgViewMin: '10000', publishedWithinDays: '30', accurate: '0.6', excludeOfficial: true, excludeDisputed: true },
            manualCheckNotes: ['请抽看 10 秒原片核实滤镜。'],
            calibrationSummary: isCal ? '已新增 heavy filter 排除词并转向日常口播。' : '',
          },
        });
      }
      if (url === '/api/nox/search') {
        if (parsed.pageNum === 2) {
          return Response.json({
            credits: { used: 1.5, remaining: 4997 },
            pageNum: 2,
            searchAfter: null,
            items: [{ noxId: 'tt-2', name: 'Page2 Creator', platform: 'TikTok', handle: 'p2glow', followers: 130000, avgViews: 22000, country: '美国', profileUrl: 'https://www.tiktok.com/@p2glow', crmMatch: null }],
          });
        }
        return Response.json({
          credits: { used: 1.5, remaining: 4998.5 },
          pageNum: 1,
          searchAfter: [99.1, 'tt-1'],
          total: 240,
          items: [{ noxId: 'tt-1', name: 'First Creator', platform: 'TikTok', handle: 'firstglow', followers: 150000, avgViews: 30000, country: '美国', niche: 'Makeup', profileUrl: 'https://www.tiktok.com/@firstglow', crmMatch: null }],
        });
      }
      if (url === '/api/nox/lookalikes') {
        return Response.json({
          credits: { used: 1.5, remaining: 4995.5 },
          pageNum: 1,
          items: [{ noxId: 'lk-1', name: 'Twin Creator', platform: 'TikTok', handle: 'twinglow', followers: 160000, avgViews: 28000, country: '美国', profileUrl: 'https://www.tiktok.com/@twinglow', crmMatch: null }],
        });
      }
      throw Error('unexpected ' + url);
    },
  });

  await ui.refreshStatus();
  // 1. Generate DeepSeek plan
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'generate_plan' } }) }, preventDefault() {} }, project);
  let html = ui.render({ project, writable: true });
  assert.match(html, /日常全脸 GRWM/);
  assert.match(html, /grwm makeup, full face makeup/);

  // 2. Switch lane chip
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'select_lane', noxLane: '1' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /drugstore makeup, affordable makeup/);

  // 3. Submit search + paginate next page
  await ui.handleSubmit({ target: { closest: sel => sel === '[data-nox-form="search"]' ? { dataset: { noxForm: 'search' }, elements: {} } : null }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /First Creator/);
  assert.match(html, /加载第 2 页/);

  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'next_page' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /Page2 Creator/);

  // 4. Mark rejected + add reason + calibrate plan
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'toggle_reject', noxId: 'tt-1' } }) }, preventDefault() {} }, project);
  ui.handleInput({ target: { dataset: { noxRejectReason: 'tt-1' }, value: '滤镜太重' } }, project);
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'calibrate_plan' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /已新增 heavy filter 排除词/);
  const calCall = requests.filter(([u]) => u === '/api/nox/plan')[1];
  assert.equal(calCall[1].rejectedSamples[0].reason, '滤镜太重');

  // 5. Seed lookalike from card & submit
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'seed_lookalike', noxId: 'tt-2' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /已选标杆达人：<strong>Page2 Creator/);
  await ui.handleSubmit({ target: { closest: sel => sel === '[data-nox-form="lookalikes"]' ? { dataset: { noxForm: 'lookalikes' }, elements: {} } : null }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /Twin Creator/);
});

test('POST /api/nox/profile unlocks masked creators, enriches CRM DNC, logs audit and enables profile links in UI', async () => {
  const fetcher = async (url) => {
    if (url.includes('/api/v1/creators/opaque_dnc/profile')) {
      return Response.json({
        success: true,
        credits: { used: 0.4, remaining: 6456.5 },
        data: { creator_id: 'opaque_dnc', creator_name: 'DNC TikTok', channel_handle: 'dnc_tt', description: 'Beauty creator bio', country: 'US' },
      });
    }
    throw Error('unexpected ' + url);
  };
  const res = await handleNoxRequest(new Request('https://crm.example/api/nox/profile', {
    method: 'POST', headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'opaque_dnc', platform: 'TikTok', projectId }),
  }), 'profile', { db, actor: admin, apiKey: 'nox_secret', fetcher });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.profile.name, 'DNC TikTok');
  assert.equal(body.profile.profileUrl, 'https://www.tiktok.com/@dnc_tt');
  assert.equal(body.profile.crmMatch.doNotContact, true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM crm_audit WHERE action='nox.profile'").get().n, 1);

  const project = { id: 'p-mask', name: 'Beauty', brief: 'Beauty brief' };
  const ui = createNoxSearchUI({
    api: async () => ({ id: 'c1' }),
    refreshCRM: async () => {},
    toast: () => {},
    onRepaint: () => {},
    onSendToScreening: () => {},
    fetcher: async (url) => {
      if (url === '/api/nox/status') return Response.json({ connected: true, remaining: 6456.9, searchPrice: 0.6, profilePrice: 0.4, canSearch: true });
      if (url === '/api/nox/search') {
        return Response.json({
          credits: { used: 0.15, remaining: 6456.75 },
          pageNum: 1,
          items: [{ noxId: 'masked_yt', name: '未公开名称', platform: 'YouTube', handle: '', profileUrl: '', followers: 658000, avgViews: 303196, engagementRate: 0.0134, country: 'OTHERS', niche: 'makeup · beauty', hasEmail: true, crmMatch: null }],
        });
      }
      if (url === '/api/nox/profile') {
        return Response.json({
          credits: { used: 0.4, remaining: 6456.35 },
          profile: { noxId: 'masked_yt', name: 'Real Glow YT', handle: 'realglowyt', platform: 'YouTube', profileUrl: 'https://www.youtube.com/@realglowyt', bio: 'Everyday makeup tutorials', crmMatch: null },
        });
      }
      throw Error('unexpected ' + url);
    },
  });

  await ui.refreshStatus();
  await ui.handleSubmit({ target: { dataset: { noxForm: 'search' }, elements: { platform: { value: 'YouTube' }, keywords: { value: 'makeup' } } }, preventDefault() {} }, project);
  let html = ui.render({ project, writable: true });
  assert.match(html, /解锁真名与主页（参考 0.4 分）/);
  assert.match(html, /解锁本页 1 位主页（约 0.4 分）/);
  assert.doesNotMatch(html, /data-nox-action="join"/);

  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'unlock_profile', noxId: 'masked_yt' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /Real Glow YT/);
  assert.match(html, /https:\/\/www\.youtube\.com\/@realglowyt/);
  assert.match(html, /打开达人主页/);
  assert.match(html, /Everyday makeup tutorials/);
  assert.match(html, /data-nox-action="join" data-nox-id="masked_yt"/);
  assert.doesNotMatch(html, /送入 AI 深筛/);

  // Slide-over detail drawer & platform pill & more filters popover
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'open_drawer', noxId: 'masked_yt' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /class="nox-drawer"/);
  assert.match(html, /V\/F 活跃比/);
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'close_drawer' } }) }, preventDefault() {} }, project);
  assert.doesNotMatch(ui.render({ project, writable: true }), /class="nox-drawer"/);

  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'pick_platform', noxPlatform: 'TikTok' } }) }, preventDefault() {} }, project);
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'toggle_more' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /nox-plat-pill is-tt is-active/);
  assert.match(html, /class="nox-more-popover"/);
});
