import test from 'node:test';
import assert from 'node:assert/strict';
import { searchBody, normalizeCreator, searchCreators, creatorProfile, noxRequest, safeExternalUrl, NOX_ORIGIN } from '../lib/nox.mjs';

const mock = data => async () => Response.json({ success: true, data });
test('search maps only supported criteria and caps chargeable result count', () => {
  assert.deepEqual(searchBody({ platform: 'YouTube', keywords: 'projector，home theater', country: '美国', size: '10万以下', count: 5, hasEmail: true, requirement: 'budget 800', api_key: 'ignored' }), {
    platform: 'youtube', keywords: ['projector', 'home theater'], keyword_match: 'any', page_size: 5, page_num: 1,
    country: ['US'], follower_max: 99999, has_email: true
  });
  for (const invalid of [{ count: 100 }, { platform: 'shell' }, { keywords: '' }, { country: 'bogus' }])
    assert.throws(() => searchBody({ platform: 'YouTube', keywords: 'home', ...invalid }));
});
test('saved sourcing rules become explicit Nox filters, not free-text instructions', () => {
  assert.deepEqual(searchBody({
    platform: 'YouTube', keywords: 'projector,home theater', keywordMatch: 'all',
    excludeKeywords: 'gaming，shorts', accurate: '0.6', avgViewMin: '10000',
    publishedWithinDays: '90', excludeOfficial: true, count: 5
  }), {
    platform: 'youtube', keywords: ['projector', 'home theater'], keyword_match: 'all',
    exclude_keywords: ['gaming', 'shorts'], accurate: 0.6, avg_view_min: 10000,
    published_within_days: 90, channel_type_infos: ['no_official'], page_size: 5, page_num: 1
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
    api_key: 'secret', private_notes: 'not for client'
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
    await assert.rejects(noxRequest('secret', '/api/v1/quota', undefined, async () => {
      calls++; return Response.json({ success: false, error_code: code, summary: 'secret must not be echoed' });
    }), e => e.status === expected && !e.message.includes('secret'));
    assert.equal(calls, 1);
  }
});
