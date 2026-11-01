import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gmail, base64url, parseMessage } from '../lib/gmail.mjs';

const config = { clientId: 'fixture-client', clientSecret: 'fixture-secret' };
const encoded = text => base64url(new TextEncoder().encode(text));
const message = payload => ({ id: 'message1', threadId: 'thread1', internalDate: String(Date.now() - 1000), labelIds: ['INBOX'], payload });
const part = (mimeType = 'text/plain', extra = {}) => ({ mimeType, body: { attachmentId: 'body1', size: 100 }, ...extra });

test('Google requests use redirect modes supported by Workers', async () => {
  const calls = [];
  const gmail = new Gmail(config, async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    return Response.json(url.endsWith('/token') ? { access_token: 'fixture-access' } : { emailAddress: 'me@example.test' });
  });
  await gmail.token({ grant_type: 'refresh_token', refresh_token: 'fixture-refresh' });
  await gmail.profile('fixture-access');
  assert.equal(await gmail.revoke('fixture-refresh'), true);
  assert.equal(calls.length, 3);
});

test('Google redirect responses never cause a second credentialed request', async () => {
  for (const operation of ['token', 'profile', 'revoke']) {
    let calls = 0;
    const gmail = new Gmail(config, async (_url, options) => {
      calls++;
      assert.equal(options.redirect, 'manual');
      return new Response(null, { status: 302, headers: { Location: 'https://untrusted.example/' } });
    });
    if (operation === 'token') await assert.rejects(() => gmail.token({}), error => error.details.code === 'provider_redirect');
    if (operation === 'profile') await assert.rejects(() => gmail.profile('fixture-access'), error => error.details.code === 'provider_redirect');
    if (operation === 'revoke') assert.equal(await gmail.revoke('fixture-refresh'), false);
    assert.equal(calls, 1);
  }
});

test('a redirect after a send request retains unknown-outcome protection', async () => {
  let calls = 0;
  const gmail = new Gmail(config, async () => { calls++; return new Response(null, { status: 307, headers: { Location: 'https://untrusted.example/' } }); });
  await assert.rejects(() => gmail.send('fixture-access', 'fixture-raw'), error => error.details.code === 'send_unknown' && error.providerStatus === 307);
  assert.equal(calls, 1);
});

test('an unreadable redirect body cannot make a send outcome retryable', async () => {
  const gmail = new Gmail(config, async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('private stream reset')); } }), { status: 307, headers: { Location: 'https://untrusted.example/' } }));
  await assert.rejects(() => gmail.send('fixture-access', 'fixture-raw'), error => error.details?.code === 'send_unknown' && error.providerStatus === 307);
});

for (const [status, body, code, expectedStatus] of [
  [503, { error: 'temporarily_unavailable' }, 'provider_error', 502],
  [429, { error: 'rate_limit_exceeded' }, 'rate_limited', 429],
  [400, { error: 'invalid_grant' }, 'reauthorize', 401],
  [401, { error: 'invalid_client' }, 'provider_configuration', 503],
]) {
  test(`token error ${status}/${body.error} has the correct recovery action`, async () => {
    const gmail = new Gmail(config, async () => Response.json(body, { status }));
    await assert.rejects(() => gmail.token({}), error => error.details.code === code && error.status === expectedStatus && error.providerStatus === status);
  });
}

test('successful token responses without an access token are provider errors', async () => {
  const gmail = new Gmail(config, async () => Response.json({}));
  await assert.rejects(() => gmail.token({}), error => error.details.code === 'provider_error');
});

test('external plain-text MIME bodies are fetched and decoded before parsing', async () => {
  const calls = [];
  const gmail = new Gmail(config, async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.Authorization, 'Bearer fixture-access');
    return Response.json(url.includes('/attachments/') ? { data: encoded('真实的达人回复') } : message(part()));
  });
  const parsed = parseMessage(await gmail.message('fixture-access', 'message1'), 'me@example.test');
  assert.equal(parsed.body, '真实的达人回复');
  assert.equal(parsed.truncated, false);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].endsWith('/messages/message1/attachments/body1'));
});

test('external HTML bodies stay inert and named file attachments are not fetched', async () => {
  const fetched = [];
  const payload = { mimeType: 'multipart/mixed', parts: [part('text/html'), part('text/plain', { filename: 'notes.txt', body: { attachmentId: 'file1', size: 100 } })] };
  const gmail = new Gmail(config, async url => {
    if (!url.includes('/attachments/')) return Response.json(message(payload));
    fetched.push(url);
    return Response.json({ data: encoded('<script>unsafe()</script><p>Hello &amp; welcome</p>') });
  });
  const parsed = parseMessage(await gmail.message('fixture-access', 'message1'), 'me@example.test');
  assert.equal(parsed.body, 'Hello & welcome');
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].id, 'file1');
  assert.equal(fetched.length, 1);
});

test('external text preserves the MIME charset', async () => {
  const gmail = new Gmail(config, async url => Response.json(url.includes('/attachments/')
    ? { data: base64url(new Uint8Array([0x63, 0x61, 0x66, 0xe9])) }
    : message(part('text/plain', { headers: [{ name: 'Content-Type', value: 'text/plain; charset=iso-8859-1' }] }))));
  assert.equal(parseMessage(await gmail.message('fixture-access', 'message1'), 'me@example.test').body, 'café');
});

test('oversized external bodies remain visibly incomplete without downloading them', async () => {
  let calls = 0;
  const gmail = new Gmail(config, async () => { calls++; return Response.json(message(part('text/plain', { body: { attachmentId: 'large', size: 9_000_000 } }))); });
  const parsed = parseMessage(await gmail.message('fixture-access', 'message1'), 'me@example.test');
  assert.equal(parsed.body, '');
  assert.equal(parsed.truncated, true);
  assert.equal(calls, 1);
});

test('oversized external responses cannot bypass the declared body size', async () => {
  const gmail = new Gmail(config, async url => Response.json(url.includes('/attachments/') ? { data: 'A'.repeat(1_000_000) } : message(part())));
  const parsed = parseMessage(await gmail.message('fixture-access', 'message1'), 'me@example.test');
  assert.equal(parsed.body, '');
  assert.equal(parsed.truncated, true);
});

test('external-body transient failures remain retryable rather than saving empty text', async () => {
  const gmail = new Gmail(config, async url => url.includes('/attachments/') ? Response.json({}, { status: 503 }) : Response.json(message(part())));
  await assert.rejects(() => gmail.message('fixture-access', 'message1'), error => error.providerStatus === 503);
});

test('a message and its external text share one cancellation deadline', async t => {
  const controllers = [];
  t.mock.method(AbortSignal, 'timeout', () => { const controller = new AbortController(); controllers.push(controller); return controller.signal; });
  const payload = { mimeType: 'multipart/mixed', parts: [part(), part('text/html', { body: { attachmentId: 'body2', size: 100 } })] };
  const gmail = new Gmail(config, async (url, options) => {
    if (options.signal.aborted) throw new Error('message deadline elapsed');
    if (!url.includes('/attachments/')) return Response.json(message(payload));
    controllers[0].abort();
    return Response.json({ data: encoded('First body part') });
  });
  await assert.rejects(() => gmail.message('fixture-access', 'message1'), error => error.details.code === 'network_error');
  assert.equal(controllers.length, 1);
});

test('a missing external body does not discard other readable MIME text', async () => {
  const payload = { mimeType: 'multipart/mixed', parts: [part(), { mimeType: 'text/plain', body: { data: encoded('Readable part') } }] };
  const gmail = new Gmail(config, async url => url.includes('/attachments/') ? Response.json({}, { status: 404 }) : Response.json(message(payload)));
  const parsed = parseMessage(await gmail.message('fixture-access', 'message1'), 'me@example.test');
  assert.equal(parsed.body, 'Readable part');
  assert.equal(parsed.truncated, true);
});
