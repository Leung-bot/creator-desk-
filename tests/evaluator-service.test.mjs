import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKUP_TABLES } from '../lib/backup.mjs';
import { CrmError, operate } from '../lib/crm.mjs';
import { FRESH_MS } from '../lib/evaluator/cache.mjs';
import { handleEvaluatorRequest } from '../lib/evaluator/http.mjs';
import { parseEvaluatorReference } from '../lib/evaluator/input.mjs';
import { getEvaluatorSample } from '../lib/evaluator/service.mjs';
import { withScreeningDb } from './helpers/d1.mjs';

const channelId = 'UC' + 'V'.repeat(22);
const videoId = 'video000001';
const handle = '@evaluator-test';
const req = (body, origin = 'https://desk.example') => new Request('https://desk.example/api/evaluator', {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify(body),
});

function youtubeFixture() {
  const calls = [];
  const videos = [
    { id: videoId, views: '12000', duration: 'PT3M1S' },
    { id: 'video000002', views: '24000', duration: 'PT8M' },
    { id: 'video000003', views: '50000', duration: 'PT3M' },
    { id: 'video000004', views: '47000', duration: 'PT7M', live: {} },
    { id: 'video000005', views: null, duration: 'PT6M' },
  ];
  let failed = false;
  const runtime = {
    evaluatorApproved: true,
    youtubeKey: 'offline-fixture',
    async fetcher(url, options) {
      assert.equal(options.redirect, 'manual');
      const { pathname, searchParams, hostname } = new URL(url);
      assert.equal(hostname, 'www.googleapis.com');
      calls.push({ pathname, parts: searchParams.get('part'), size: searchParams.get('maxResults') });
      if (failed) return Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 });
      if (pathname.endsWith('/channels')) return Response.json({ items: [{
        id: channelId,
        snippet: { title: 'Offline test channel', customUrl: handle },
        statistics: { subscriberCount: '30000' },
        contentDetails: { relatedPlaylists: { uploads: 'uploads-fixture' } },
        brandingSettings: { channel: { unsubscribedTrailer: videoId } },
      }] });
      if (pathname.endsWith('/playlistItems')) return Response.json({
        items: videos.map(({ id }) => ({ contentDetails: { videoId: id } })),
      });
      if (searchParams.get('part') === 'snippet') return Response.json({ items: [{ id: videoId, snippet: { channelId } }] });
      assert.ok(pathname.endsWith('/videos'));
      return Response.json({
        items: videos.map((video, index) => ({
          id: video.id, snippet: { title: video.id, channelId, publishedAt: new Date(Date.UTC(2026, 10, 20 - index)).toISOString() },
          contentDetails: { duration: video.duration }, statistics: { viewCount: video.views },
          status: { privacyStatus: 'public' }, liveStreamingDetails: video.live,
        })),
      });
    },
  };
  return { runtime, calls, fail: () => { failed = true; } };
}

test('evaluator input normalizes a bare channel ID through the existing parser', () => {
  assert.deepEqual(parseEvaluatorReference(channelId), parseEvaluatorReference('https://www.youtube.com/channel/' + channelId));
  assert.deepEqual(parseEvaluatorReference('channel/' + channelId), parseEvaluatorReference(channelId));
  assert.throws(() => parseEvaluatorReference('https://example.com/' + channelId), { code: 'INVALID_REFERENCE' });
});

test('mock samples use D1 and an alias hit without calling a provider or entering CRM backups', () => withScreeningDb(async ctx => {
  const input = { source: 'mock', input: '@creatordesk-demo' };
  const offline = { fetcher() { assert.fail('mock requested a provider'); } };
  const first = await getEvaluatorSample({ db: ctx.db, actor: ctx.actor, rawInput: input, runtime: offline });
  const cached = await getEvaluatorSample({
    db: ctx.db, actor: ctx.actor, runtime: offline,
    rawInput: { ...input, input: first.snapshot.channel.id, quoteAmount: 500 },
  });
  assert.equal(first.snapshot.source, 'mock');
  assert.equal(first.cache, 'fresh');
  assert.equal(first.report.sampleCount, 10);
  assert.equal(cached.cache, 'cached');
  assert.equal(cached.snapshot.fetchedAt, first.snapshot.fetchedAt);
  assert.equal(ctx.sqlite.prepare('SELECT COUNT(*) AS n FROM evaluator_cache').get().n, 1);
  assert.equal(cached.crm.status, 'demo');
  assert.ok(!BACKUP_TABLES.includes('evaluator_cache') && !BACKUP_TABLES.includes('evaluator_aliases'));
  await assert.rejects(operate(ctx.db, ctx.actor, 'evaluator.save', {
    channelId: first.snapshot.channel.id, fetchedAt: first.snapshot.fetchedAt,
  }, { evaluatorApproved: true }), { status: 409 });
}));

test('approved YouTube adapter uses three calls, records the trailer, and reuses recognized URL forms', () => withScreeningDb(async ctx => {
  const { runtime, calls } = youtubeFixture();
  const sample = input => getEvaluatorSample({ db: ctx.db, actor: ctx.actor, rawInput: { input }, runtime });
  const first = await sample(handle);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].size, '50');
  assert.match(calls[0].parts, /brandingSettings/);
  assert.match(calls[2].parts, /liveStreamingDetails/);
  assert.equal(first.report.samples[0].trailer, true);
  assert.equal(first.report.medianViews, 18000);
  assert.equal(first.report.filtered.find(row => row.video.id === 'video000004').reason, 'live');
  assert.equal((await sample(channelId)).cache, 'cached');
  assert.equal((await sample('https://youtu.be/' + videoId)).cache, 'cached');
  assert.equal(calls.length, 3);
}));

test('refresh failures surface the sample timestamp and prunes expired cache and aliases', () => withScreeningDb(async ctx => {
  const { runtime, fail } = youtubeFixture();
  let time = Date.now();
  const sample = refresh => getEvaluatorSample({
    db: ctx.db, actor: ctx.actor, runtime, clock: () => new Date(time), rawInput: { input: handle, refresh },
  });
  const first = await sample(false);
  fail();
  const afterFailure = await sample(true);
  assert.equal(afterFailure.cache, 'stale');
  assert.equal(afterFailure.snapshot.fetchedAt, first.snapshot.fetchedAt);
  assert.match(afterFailure.refreshError, /配额/);
  time += 31 * FRESH_MS;
  await assert.rejects(sample(false), { code: 'YOUTUBE_QUOTA' });
  assert.equal(ctx.sqlite.prepare('SELECT COUNT(*) AS n FROM evaluator_cache').get().n, 0);
  assert.equal(ctx.sqlite.prepare('SELECT COUNT(*) AS n FROM evaluator_aliases').get().n, 0);
}));

test('sample API checks origin, sign-in, role, and live analytics approval before taking data', () => withScreeningDb(async ctx => {
  const { runtime, calls } = youtubeFixture();
  const body = { input: handle };
  const invoke = (request, authenticate, approved = false) => handleEvaluatorRequest(request, {
    db: ctx.db, authenticate, runtime: { ...runtime, evaluatorApproved: approved },
  });
  assert.equal((await invoke(req(body, 'https://elsewhere.example'), () => assert.fail('cross-origin authenticated'))).status, 403);
  assert.equal((await invoke(req(body), () => { throw new CrmError('Sign in', 401); })).status, 401);
  assert.equal((await invoke(req(body), () => ctx.viewer, true)).status, 403);
  const gated = await invoke(req(body), () => ctx.actor);
  assert.equal((await gated.json()).code, 'LIVE_NOT_ENABLED');
  assert.equal(calls.length, 0);
  const ok = await invoke(req({ input: '@creatordesk-demo', source: 'mock' }), () => ctx.actor);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'private, no-store');
}));

async function ready(ctx, runtime) {
  const sample = await getEvaluatorSample({ db: ctx.db, actor: ctx.actor, rawInput: { input: handle }, runtime });
  return { channelId, fetchedAt: sample.snapshot.fetchedAt, projectId: ctx.project.id, currency: 'USD', quoteAmount: 500 };
}

test('saving uses existing CRM handlers, quote belongs to the link, and replay preserves it', () => withScreeningDb(async ctx => {
  const { runtime } = youtubeFixture();
  const input = await ready(ctx, runtime);
  const result = await operate(ctx.db, ctx.actor, 'evaluator.save', input, runtime);
  assert.ok(result.creatorId && result.linkId);
  assert.deepEqual({ ...ctx.sqlite.prepare('SELECT quote,currency FROM crm_links WHERE id=?').get(result.linkId) }, { quote: '500.00', currency: 'USD' });
  const again = await operate(ctx.db, ctx.actor, 'evaluator.save', { ...input, quoteAmount: 900 }, runtime);
  assert.equal(again.alreadyLinked, true);
  assert.equal(ctx.sqlite.prepare('SELECT quote FROM crm_links WHERE id=?').get(result.linkId).quote, '500.00');
}));

test('DNC set after the page loads prevents both association and a duplicate creator via its alias', () => withScreeningDb(async ctx => {
  const { runtime } = youtubeFixture();
  const creator = await operate(ctx.db, ctx.actor, 'creator.save', { name: 'Existing alias', platform: 'YouTube', handle });
  const input = await ready(ctx, runtime);
  await operate(ctx.db, ctx.actor, 'creator.block', { id: creator.id, version: 1, reason: 'Declined' });
  await assert.rejects(operate(ctx.db, ctx.actor, 'evaluator.save', input, runtime), error => error.details?.code === 'DO_NOT_CONTACT');
  assert.equal(ctx.sqlite.prepare('SELECT COUNT(*) AS n FROM crm_creators').get().n, 1);
  assert.equal(ctx.sqlite.prepare('SELECT COUNT(*) AS n FROM crm_links').get().n, 0);
}));

test('existing link.save guard also rejects DNC set between server check and the write', () => withScreeningDb(async ctx => {
  const { runtime } = youtubeFixture();
  const creator = await operate(ctx.db, ctx.actor, 'creator.save', { name: 'Existing alias', platform: 'YouTube', handle });
  const input = await ready(ctx, runtime);
  const runBatch = ctx.db.batch;
  ctx.db.batch = statements => {
    ctx.db.batch = runBatch;
    ctx.sqlite.prepare('UPDATE crm_creators SET do_not_contact=1 WHERE id=?').run(creator.id);
    return runBatch(statements);
  };
  await assert.rejects(operate(ctx.db, ctx.actor, 'evaluator.save', input, runtime), { status: 409 });
  assert.equal(ctx.sqlite.prepare('SELECT COUNT(*) AS n FROM crm_links').get().n, 0);
}));
