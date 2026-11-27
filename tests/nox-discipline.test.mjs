import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { operate } from '../lib/crm.mjs';
import { searchBody, creatorAudience, NOX_ORIGIN } from '../lib/nox.mjs';
import { planNoxSearch } from '../lib/nox-plan.mjs';
import { handleNoxRequest } from '../lib/nox-http.mjs';
import { createNoxSearchUI } from '../public/nox-search.mjs';
import {
  evaluateCreatorTier,
  buildFallbackSteps,
  diagnosePoolHealth,
  estimateActionCredits,
  sortTieredItems,
} from '../public/shared/nox-tiering.mjs';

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

let sqlite, db, admin, projectId;

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const sql of migrations.flatMap(m => m.split('--> statement-breakpoint'))) {
    if (sql.trim()) sqlite.exec(sql);
  }
  db = d1(sqlite);
  const now = new Date().toISOString();
  sqlite.prepare('INSERT INTO crm_members (id,email,name,role,active,created_at) VALUES (?,?,?,?,1,?)').run('u-admin', 'admin@team.test', 'Admin', 'admin', now);
  admin = { id: 'u-admin', email: 'admin@team.test', name: 'Admin', role: 'admin', active: 1 };
  projectId = (await operate(db, admin, 'project.save', { name: 'xTool C1 EU' })).id;
  const blockedId = (await operate(db, admin, 'creator.save', {
    name: 'Blocked Craft', platform: 'Instagram', handle: 'blocked_craft', profile_url: 'https://www.instagram.com/blocked_craft',
  })).id;
  const row = sqlite.prepare('SELECT version FROM crm_creators WHERE id=?').get(blockedId);
  await operate(db, admin, 'creator.block', { id: blockedId, version: row.version, block: true, reason: '明确拒联' });
});

test('evaluateCreatorTier enforces L0 redlines, strict T1 vs honest T2 misses, free tag pre-screening and verified audience', () => {
  const baseline = {
    platform: 'Instagram',
    keywords: 'cricut, loklik',
    excludeKeywords: 'resin, woodworking',
    followerCountry: '美国',
    country: '不限',
    followerMin: '50000',
    avgViewMin: '10000',
    hasEmail: true,
  };

  // T1: passes all baseline gates + direct tag match + verified US>=40%
  const t1 = evaluateCreatorTier({
    noxId: 'c1', name: 'Cricut Maker Pro', handle: 'cricutpro', followers: 80000, avgViews: 25000,
    engagementRate: 0.045, niche: 'cricut · craft · vinyl', hasEmail: true,
    audience: { regions: [{ code: 'US', label: '美国', pct: 58.2 }, { code: 'DE', label: '德国', pct: 18.1 }], topCountryCode: 'US', topPct: 58.2 },
  }, baseline);
  assert.equal(t1.tier, 'T1');
  assert.equal(t1.recommendUnlock, true);
  assert.equal(t1.misses.length, 0);

  // T2: misses only follower threshold (36K < 50K) -> honest T2, still recommended to inspect
  const t2Followers = evaluateCreatorTier({
    noxId: 'c2', name: 'Lul Craft', handle: 'lulcraft', followers: 36000, avgViews: 14500,
    niche: 'cricut · tutorials', hasEmail: true,
    audience: { regions: [{ code: 'US', pct: 58.2 }] },
  }, baseline);
  assert.equal(t2Followers.tier, 'T2');
  assert.equal(t2Followers.misses.length, 1);
  assert.match(t2Followers.misses[0].label, /粉丝 3\.6万 < 原门槛 5\.0万/);
  assert.equal(t2Followers.recommendUnlock, true);

  // T2 off-topic fuzzy match (e.g. cricket/pottery when searching cricut) -> recommendUnlock=false (saves credits!)
  const t2Fuzzy = evaluateCreatorTier({
    noxId: 'c3', name: 'Pottery Studio', handle: 'pottery', followers: 90000, avgViews: 20000,
    niche: 'ceramics · pottery · stoneware', hasEmail: true,
    audience: { regions: [{ code: 'US', pct: 58.2 }] },
  }, baseline);
  assert.equal(t2Fuzzy.tier, 'T2');
  assert.equal(t2Fuzzy.tagMiss, true);
  assert.equal(t2Fuzzy.recommendUnlock, false);

  // T2 verified audience miss (US 36.8% < 40%)
  const t2Aud = evaluateCreatorTier({
    noxId: 'c4', name: 'Idea Craft', handle: 'ideacraft', followers: 160000, avgViews: 15000,
    niche: 'cricut · diy', hasEmail: true,
    audience: { regions: [{ code: 'US', label: '美国', pct: 36.8 }, { code: 'SE', label: '瑞典', pct: 19 }], topCountryCode: 'US', topCountryLabel: '美国', topPct: 36.8 },
  }, baseline);
  assert.equal(t2Aud.tier, 'T2');
  assert.match(t2Aud.misses[0].label, /目标受众 美国 仅 36\.8%/);

  // L0 excluded: hits excludeKeywords even with strong metrics
  const l0Exclude = evaluateCreatorTier({
    noxId: 'c5', name: 'Resin Cricut', handle: 'resincraft', followers: 200000, avgViews: 50000,
    niche: 'cricut · epoxy resin · diy', hasEmail: true,
  }, baseline);
  assert.equal(l0Exclude.tier, 'excluded');
  assert.equal(l0Exclude.tierLabel, 'L0 排除');
  assert.equal(l0Exclude.recommendUnlock, false);

  // L0 excluded: CRM DNC
  const l0Dnc = evaluateCreatorTier({
    noxId: 'c6', name: 'Blocked', handle: 'blocked', followers: 200000, avgViews: 50000,
    niche: 'cricut', hasEmail: true, crmMatch: { doNotContact: true },
  }, baseline);
  assert.equal(l0Dnc.tier, 'excluded');

  // Sorting orders T1 before T2 before excluded
  const map = new Map([['c1', t1], ['c2', t2Followers], ['c5', l0Exclude]]);
  const sorted = sortTieredItems([{ noxId: 'c5' }, { noxId: 'c2' }, { noxId: 'c1' }], map);
  assert.deepEqual(sorted.map(x => x.noxId), ['c1', 'c2', 'c5']);
});

test('buildFallbackSteps prioritizes YouTube hasEmail pitfall and merges AI + rule steps cleanly', () => {
  const form = {
    platform: 'YouTube',
    keywords: 'cricut',
    excludeKeywords: 'woodworking, resin, sewing, painting',
    accurate: '0.8',
    followerCountry: '美国',
    country: '德国',
    followerLanguage: '英语',
    followerMin: '50000',
    publishedWithinDays: '30',
    hasEmail: true,
  };
  const plan = {
    criteriaTiers: {
      l1FallbackSteps: [
        { title: 'AI 建议降粉至 2 万', changeSummary: '5万 → 2万', rationale: '中腰部高转化', patch: { followerMin: '20000' } },
      ],
    },
  };
  const steps = buildFallbackSteps(form, form, plan);
  assert.ok(steps.length >= 3);
  assert.equal(steps[0].patch.hasEmail, false);
  assert.match(steps[0].title, /YouTube/);
  assert.equal(steps[1].patch.followerMin, '20000');

  const health = diagnosePoolHealth({
    items: [], total: 0, tieredMap: new Map(), form, budgetSpent: 0, budgetCap: 15,
  });
  assert.equal(health.status, 'exhausted');
  assert.equal(health.shouldEarlyStop, true);
  assert.ok(health.bottlenecks.some(b => /YouTube/.test(b)));
});

test('searchBody accepts expanded EU countries (PL/BE/AT/SE/DK) and planNoxSearch sanitizes criteriaTiers', async () => {
  for (const [label, code] of [['波兰', 'PL'], ['比利时', 'BE'], ['奥地利', 'AT'], ['瑞典', 'SE'], ['丹麦', 'DK']]) {
    const body = searchBody({ platform: 'YouTube', keywords: 'cricut', country: label, count: 10 });
    assert.deepEqual(body.country, [code]);
  }

  const out = await planNoxSearch({
    apiKey: 'ds_key',
    model: 'deepseek-chat',
    input: { platform: 'YouTube', brief: '找波兰和德国的 Cricut 切割机真机博主，美国受众为主，粉丝 3000 以上' },
    fetcher: async () => Response.json({
      model: 'deepseek-chat',
      choices: [{
        finish_reason: 'stop',
        message: {
          content: JSON.stringify({
            lanes: [{ label: 'Cricut 真机教学', keywords: ['cricut', 'cricut maker'], keywordMatch: 'any', rationale: '锁定真机词' }],
            excludeKeywords: ['cricket', 'woodworking'],
            filters: { followerCountry: 'US', country: 'PL', followerMin: 3000, publishedWithinDays: 30, accurate: '0.8', hasEmail: false },
            criteriaTiers: {
              l0Redlines: ['必须为真实切割机用户', '排除乌俄与木工/树脂'],
              l1FallbackSteps: [
                { title: '放开所在国扩英国', changeSummary: '波兰 → 英国', rationale: '欧洲英语区池子更大', patch: { country: 'GB', accurate: '0.6' } },
              ],
              l2BonusSignals: ['标签含 Cricut 或 Silhouette'],
              probeBudget: 12,
            },
            manualCheckNotes: ['需人工核验近期 10 条视频确认真机实操。'],
          }),
        },
      }],
    }),
  });
  assert.equal(out.plan.filters.country, '波兰');
  assert.equal(out.plan.criteriaTiers.probeBudget, 12);
  assert.equal(out.plan.criteriaTiers.l0Redlines.length, 2);
  assert.equal(out.plan.criteriaTiers.l1FallbackSteps[0].patch.country, '英国');
  assert.equal(out.plan.criteriaTiers.l1FallbackSteps[0].patch.accurate, '0.6');
});

test('POST /api/nox/audience normalizes regions/genders, enriches CRM DNC, writes audit and never leaks key', async () => {
  const fakeFetcher = async (url, init) => {
    assert.equal(url, NOX_ORIGIN + '/api/v1/creators/opaque_ig_1/audience/detail');
    assert.equal(init.redirect, 'manual');
    return Response.json({
      success: true,
      credits: { used: 0.6, remaining: 6317.8 },
      data: {
        creator_id: 'opaque_ig_1',
        creator_name: 'Blocked Craft',
        channel_handle: 'blocked_craft',
        channel_url: 'https://www.instagram.com/blocked_craft',
        country: 'DE',
        regions: [{ key: 'US', value: 0.385 }, { key: 'UK', value: 0.142 }, { key: 'DE', value: 0.12 }],
        genders: [{ key: 'female', value: 0.812 }, { key: 'male', value: 0.188 }],
        languages: [{ key: 'en', value: 0.74 }],
        secret_leak_guard: 'nox_secret_val',
      },
    });
  };

  const direct = await creatorAudience('nox_secret_val', { id: 'opaque_ig_1', platform: 'Instagram' }, fakeFetcher);
  assert.equal(direct.audience.topCountryCode, 'US');
  assert.equal(direct.audience.topPct, 38.5);
  assert.equal(direct.audience.regions[1].code, 'GB');
  assert.equal(direct.audience.femalePct, 81.2);
  assert.equal(JSON.stringify(direct).includes('nox_secret_val'), false);

  const res = await handleNoxRequest(new Request('https://crm.example/api/nox/audience', {
    method: 'POST',
    headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'opaque_ig_1', platform: 'Instagram', projectId }),
  }), 'audience', { db, actor: admin, apiKey: 'nox_secret_val', fetcher: fakeFetcher });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.profile.crmMatch.doNotContact, true);
  assert.equal(body.audience.topPct, 38.5);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM crm_audit WHERE action='nox.audience'").get().n, 1);
});

test('Nox UI enforces probe budget early-stop, smart unlock skipping off-topic, L1 fallback preserving T1/T2, and drawer audience check', async () => {
  const calls = [];
  const project = { id: 'p-c1', name: 'xTool C1', brief: '找欧盟 Cricut 切割机达人，5 万粉以上，美国受众为主' };
  let searchCallCount = 0;

  const ui = createNoxSearchUI({
    api: async () => ({ id: 'c-new' }),
    refreshCRM: async () => {},
    toast: () => {},
    onRepaint: () => {},
    onSendToScreening: () => {},
    fetcher: async (url, init) => {
      const parsed = init?.body ? JSON.parse(init.body) : null;
      calls.push([url, parsed]);
      if (url === '/api/nox/status') {
        return Response.json({ connected: true, remaining: 6300, searchPrice: 0.15, profilePrice: 0.4, audiencePrice: 0.6, canSearch: true, canPlan: true, modelConfigured: true });
      }
      if (url === '/api/nox/plan') {
        return Response.json({
          model: 'deepseek-chat',
          plan: {
            platform: 'Instagram',
            lanes: [{ label: 'Cricut 真机', keywords: ['cricut'], keywordMatch: 'any', rationale: '精准品牌词' }],
            excludeKeywords: ['resin'],
            filters: { followerCountry: '美国', country: '德国', followerMin: '50000', accurate: '0.8', excludeOfficial: true, excludeDisputed: true },
            criteriaTiers: {
              l0Redlines: ['排除树脂与纯开箱'],
              l1FallbackSteps: [
                { title: '放宽粉丝下限至 2 万', changeSummary: '5万 → 2万', rationale: '中腰部真机号更多', patch: { followerMin: '20000' } },
              ],
              l2BonusSignals: ['高 V/F'],
              probeBudget: 5,
            },
            manualCheckNotes: ['核验真机视频'],
          },
        });
      }
      if (url === '/api/nox/search') {
        searchCallCount++;
        if (searchCallCount === 1) {
          // Strict search returns 1 T1 + 1 off-topic fuzzy match (total=2 -> narrow pool!)
          return Response.json({
            credits: { used: 1.5, remaining: 6298.5 },
            pageNum: 1,
            total: 2,
            items: [
              { noxId: 'real_cricut', name: '未公开名称', platform: 'Instagram', handle: '', profileUrl: '', followers: 62000, avgViews: 24000, engagementRate: 0.04, country: '德国', countryCode: 'DE', niche: 'cricut · craft', hasEmail: true, crmMatch: null },
              { noxId: 'fuzzy_pottery', name: '未公开名称', platform: 'Instagram', handle: '', profileUrl: '', followers: 88000, avgViews: 12000, engagementRate: 0.02, country: '德国', countryCode: 'DE', niche: 'ceramics · pottery', hasEmail: true, crmMatch: null },
            ],
          });
        }
        // Fallback search (followerMin=20000) returns a 36K creator -> MUST honestly show as T2 against original 50K baseline!
        return Response.json({
          credits: { used: 1.5, remaining: 6297 },
          pageNum: 1,
          total: 12,
          items: [
            { noxId: 'mid_cricut', name: 'Lul Craft', platform: 'Instagram', handle: 'lulcraft', profileUrl: 'https://www.instagram.com/lulcraft/', followers: 36000, avgViews: 14500, engagementRate: 0.05, country: '德国', countryCode: 'DE', niche: 'cricut · tutorial', hasEmail: true, crmMatch: null },
          ],
        });
      }
      if (url === '/api/nox/profile') {
        return Response.json({
          credits: { used: 0.4, remaining: 6298.1 },
          profile: { noxId: parsed.id, name: 'Real Cricut DE', handle: 'realcricutde', platform: 'Instagram', profileUrl: 'https://www.instagram.com/realcricutde/', country: '德国', countryCode: 'DE', crmMatch: null },
        });
      }
      if (url === '/api/nox/audience') {
        return Response.json({
          credits: { used: 0.6, remaining: 6296.4 },
          profile: { noxId: parsed.id, name: 'Lul Craft', handle: 'lulcraft', platform: 'Instagram', profileUrl: 'https://www.instagram.com/lulcraft/', country: '德国', countryCode: 'DE', crmMatch: null },
          audience: {
            regions: [{ code: 'US', label: '美国', pct: 58.6 }, { code: 'DE', label: '德国', pct: 21.4 }],
            topCountryCode: 'US', topCountryLabel: '美国', topPct: 58.6, femalePct: 86.2, malePct: 13.8, languages: [],
          },
        });
      }
      throw Error('unexpected ' + url);
    },
  });

  await ui.refreshStatus();
  // 1. Plan renders L0/L1/L2 contract & sets probe budget to 5
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'generate_plan' } }) }, preventDefault() {} }, project);
  let html = ui.render({ project, writable: true });
  assert.match(html, /L0 绝不退红线/);
  assert.match(html, /L1 弹性降级阶梯/);
  assert.match(html, /本轮探底 0 \/ 5 分/);

  // Audience is not verified by the list response: both candidates stay pending.
  await ui.handleSubmit({ target: { closest: sel => sel === '[data-nox-form="search"]' ? { dataset: { noxForm: 'search' }, elements: {} } : null }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /资料待核实 · 先补齐信息/);
  assert.match(html, /T1 严格达标 <em>0<\/em>/);
  assert.match(html, /T2 仅差 1 项 <em>0<\/em>/);
  assert.match(html, /待核实 <em>2<\/em>/);
  assert.match(html, /缺少受众地区分布/);
  assert.match(html, /仅解锁高潜 1 位主页/);

  // Smart bulk unlock unlocks ONLY real_cricut, NOT fuzzy_pottery!
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'unlock_all' } }) }, preventDefault() {} }, project);
  const profileCalls = calls.filter(([u]) => u === '/api/nox/profile');
  assert.equal(profileCalls.length, 1);
  assert.equal(profileCalls[0][1].id, 'real_cricut');

  // The original 50K baseline remains enforced; the unverified audience keeps the result pending.
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'apply_fallback', noxFallbackIdx: '0' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /当前按 L1 降级：放宽粉丝下限至 2 万/);
  assert.match(html, /粉丝 3\.6万 &lt; 原门槛 5\.0万/);
  assert.match(html, /待核实 <em>1<\/em>/);

  // 4. Drawer real audience check verifies US 58.6% and updates UI + budget (1.5 + 0.4 + 1.5 + 0.6 = 4.0 / 5)
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'open_drawer', noxId: 'mid_cricut' } }) }, preventDefault() {} }, project);
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'verify_audience', noxId: 'mid_cricut' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /已核验受众分布/);
  assert.match(html, /T2 仅差 1 项 <em>1<\/em>/);
  assert.match(html, /58\.6%/);
  assert.match(html, /本轮探底 4 \/ 5 分/);

  // 5. Next search (est 1.5 -> 4 + 1.5 = 5.5 > 5) MUST BE BLOCKED by early-stop budget guardrail (zero API call!)
  const beforeBlocked = calls.length;
  await ui.handleSubmit({ target: { closest: sel => sel === '[data-nox-form="search"]' ? { dataset: { noxForm: 'search' }, elements: {} } : null }, preventDefault() {} }, project);
  assert.equal(calls.length, beforeBlocked);
  html = ui.render({ project, writable: true });
  assert.match(html, /探底早停保护已拦截/);

  // 6. Raising budget (+20 -> cap 25) unblocks cleanly
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'raise_budget' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.match(html, /本轮探底 4 \/ 25 分/);
  assert.doesNotMatch(html, /探底早停保护已拦截/);

  // 7. Reset fallback restores original strict baseline (followerMin = 50000)
  await ui.handleClick({ target: { closest: () => ({ dataset: { noxAction: 'reset_fallback' } }) }, preventDefault() {} }, project);
  html = ui.render({ project, writable: true });
  assert.doesNotMatch(html, /当前按 L1 降级/);
  assert.equal(estimateActionCredits('audience', { status: { audiencePrice: 0.6 } }), 0.6);
});
