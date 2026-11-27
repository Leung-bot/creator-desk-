import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { authenticate, operate, CrmError } from '../lib/crm.mjs';
import { Gmail, GmailError, READ_SCOPE, SEND_SCOPE, base64url, unbase64, randomSecret, seal, unseal, parseMessage, rawEmail } from '../lib/gmail.mjs';
import { mailConfig, mailOperation, beginOAuth, completeOAuth } from '../lib/mail.mjs';
import { handleMailRequest } from '../lib/mail-http.mjs';

let sqlite, db, boss, alice, charlie, viewer, creatorId, config, fake;
function adapter(sqlite) {
  return { prepare(sql) { let values = []; return { bind(...args) { values = args; return this; }, async first() { return sqlite.prepare(sql).get(...values) || null; }, async all() { return { results: sqlite.prepare(sql).all(...values) }; }, async run() { const result = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(result.changes) } }; } }; }, async batch(statements) { sqlite.exec('BEGIN'); try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
}
const reject = (fn, status) => assert.rejects(fn, error => error instanceof CrmError && error.status === status);
const textPart = value => base64url(new TextEncoder().encode(value));
const message = (id = 'm1', overrides = {}) => ({ id, threadId: 'thread1', internalDate: String(Date.now() - 1000), labelIds: ['INBOX'], payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Creator <alex@example.com>' }, { name: 'To', value: 'alice-mail@gmail.com' }, { name: 'Subject', value: 'Collaboration' }, { name: 'Message-ID', value: '<original@example.com>' }], body: { data: textPart('Creator reply, private to Alice.') } }, ...overrides });
const call = (actor, action, input = {}) => mailOperation(db, actor, action, input, config, fake);
async function connect(actor = alice, send = true, email = 'alice-mail@gmail.com') {
  const pending = await beginOAuth(db, actor, config, send);
  const oldProfile = fake.profile;
  fake.profile = async () => ({ emailAddress: email });
  const result = await completeOAuth(db, actor, config, new URLSearchParams({ state: pending.state, code: 'test-code' }), pending.state, fake);
  fake.profile = oldProfile;
  return result;
}
async function expireToken(actor = alice) {
  const box = sqlite.prepare('SELECT * FROM crm_mailboxes WHERE owner_id=?').get(actor.id);
  const saved = await unseal(box.token_cipher, config.encryptionKey, 'token:' + box.id);
  const expired = await seal({ ...saved, expires_at: 0 }, config.encryptionKey, 'token:' + box.id);
  sqlite.prepare('UPDATE crm_mailboxes SET token_cipher=? WHERE id=?').run(expired, box.id);
}
function pauseRefresh() {
  let reached, release;
  const started = new Promise(resolve => reached = resolve), gate = new Promise(resolve => release = resolve);
  fake.token = async () => { reached(); await gate; return { access_token: 'renewed', expires_in: 3600 }; };
  return { started, release };
}
const save = input => call(alice, 'draft-save', { creatorId, subject: 'A real human-written subject', body: 'Human-written outreach.', ...input });
test('a removed-project draft cannot be implicitly reclassified as generic or another project',async()=>{
  await connect();const a=await operate(db,alice,'project.save',{name:'Project A'}),b=await operate(db,alice,'project.save',{name:'Project B'});
  const link=await operate(db,alice,'link.save',{creator_id:creatorId,project_id:a.id});await operate(db,alice,'link.save',{creator_id:creatorId,project_id:b.id});
  const draft=await save({projectId:a.id});await operate(db,alice,'link.archive',{id:link.id,project_id:a.id,version:1});
  const before=sqlite.prepare('SELECT * FROM crm_mail_drafts WHERE id=?').get(draft.id);
  for(const projectId of ['',b.id])await reject(()=>save({id:draft.id,version:draft.version,projectId}),409);
  assert.deepEqual(sqlite.prepare('SELECT * FROM crm_mail_drafts WHERE id=?').get(draft.id),before);
  await operate(db,alice,'link.restore',{id:link.id,project_id:a.id,version:2});
  const restored=await save({id:draft.id,version:draft.version,projectId:a.id});assert.equal(restored.projectId,a.id);assert.equal(restored.version,draft.version+1);
});
test('project removal between validation and draft write cannot erase the original scope',async()=>{
  await connect();const p=await operate(db,alice,'project.save',{name:'Project A'}),link=await operate(db,alice,'link.save',{creator_id:creatorId,project_id:p.id});
  const draft=await save({projectId:p.id}),before=sqlite.prepare('SELECT * FROM crm_mail_drafts WHERE id=?').get(draft.id),prepare=db.prepare.bind(db);let once=true;
  db.prepare=sql=>{const statement=prepare(sql);if(sql.startsWith('UPDATE crm_mail_drafts SET creator_id=')){const run=statement.run.bind(statement);statement.run=async()=>{if(once){once=false;sqlite.prepare('UPDATE crm_links SET archived_at=?,version=version+1 WHERE id=?').run(new Date().toISOString(),link.id);}return run();};}return statement;};
  await reject(()=>save({id:draft.id,version:draft.version,projectId:''}),409);assert.equal(once,false);assert.deepEqual(sqlite.prepare('SELECT * FROM crm_mail_drafts WHERE id=?').get(draft.id),before);
});
test('removing a creator from a project blocks its stale draft without blocking another project',async()=>{
  await connect();const a=await operate(db,alice,'project.save',{name:'Project A'}),b=await operate(db,alice,'project.save',{name:'Project B'});
  const link=await operate(db,alice,'link.save',{creator_id:creatorId,project_id:a.id});await operate(db,alice,'link.save',{creator_id:creatorId,project_id:b.id});
  const draft=await save({projectId:a.id});await operate(db,alice,'link.archive',{id:link.id,project_id:a.id,version:1});
  let sends=0;fake.send=async()=>{sends++;return {id:'b-sent'};};
  await reject(()=>call(alice,'draft-send',{id:draft.id,version:draft.version,confirmed:true}),400);
  await reject(()=>save({projectId:a.id}),400);assert.equal(sends,0);
  const other=await save({projectId:b.id});assert.equal((await call(alice,'draft-send',{id:other.id,version:other.version,confirmed:true})).sent,true);assert.equal(sends,1);
});
test('project removal during token refresh blocks dispatch even when sender still owns the shared profile',async()=>{
  await connect();const p=await operate(db,alice,'project.save',{name:'Project'}),link=await operate(db,alice,'link.save',{creator_id:creatorId,project_id:p.id});
  const draft=await save({projectId:p.id});await expireToken();let sends=0;fake.send=async()=>{sends++;return {id:'must-not-send'};};
  const refresh=pauseRefresh(),sending=call(alice,'draft-send',{id:draft.id,version:draft.version,confirmed:true});await refresh.started;
  await operate(db,alice,'link.archive',{id:link.id,project_id:p.id,version:1});refresh.release();await reject(()=>sending,409);
  assert.equal(sends,0);assert.equal(sqlite.prepare('SELECT status FROM crm_mail_drafts WHERE id=?').get(draft.id).status,'draft');
});
beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:'); sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of readdirSync('drizzle').filter(f => f.endsWith('.sql')).sort()) sqlite.exec(readFileSync('drizzle/' + file, 'utf8').replaceAll('--> statement-breakpoint', ''));
  db = adapter(sqlite);
  boss = await authenticate(db, { userId: 'boss', email: 'boss@example.com' }, 'boss@example.com');
  for (const [email, role] of [['alice@example.com', 'member'], ['charlie@example.com', 'member'], ['viewer@example.com', 'viewer']]) await operate(db, boss, 'member.save', { email, name: email, role });
  alice = await authenticate(db, { userId: 'alice', email: 'alice@example.com' }, 'boss@example.com');
  charlie = await authenticate(db, { userId: 'charlie', email: 'charlie@example.com' }, 'boss@example.com');
  viewer = await authenticate(db, { userId: 'viewer', email: 'viewer@example.com' }, 'boss@example.com');
  creatorId = (await operate(db, alice, 'creator.save', { name: 'Alex', platform: 'YouTube', handle: 'alex', email: 'alex@example.com' })).id;
  config = mailConfig({ GMAIL_CLIENT_ID: 'test-client', GMAIL_CLIENT_SECRET: 'never-return-this-secret', MAIL_ENCRYPTION_KEY: randomSecret() }, 'https://crm.example');
  fake = { token: async fields => ({ access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 3600, scope: fields.grant_type === 'authorization_code' ? [READ_SCOPE, SEND_SCOPE].join(' ') : undefined }), profile: async () => ({ emailAddress: 'alice-mail@gmail.com' }), list: async () => ({ messages: [{ id: 'm1' }] }), message: async (_token, id) => message(id), send: async () => ({ id: 'sent1', threadId: 'thread1' }), revoke: async () => true, attachment: async () => ({ data: textPart('a file') }) };
});
afterEach(() => sqlite.close());

test('configuration and role status expose no credentials; invalid callback origin fails closed', async () => {
  const absent = mailConfig({}, 'https://crm.example');
  const status = await mailOperation(db, boss, 'status', {}, absent, fake);
  assert.equal(status.configured, false); assert.ok(status.missing.includes('GMAIL_CLIENT_ID'));
  assert.equal(mailConfig({ ...{ GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'secret', MAIL_ENCRYPTION_KEY: randomSecret() }, GMAIL_REDIRECT_URI: 'https://attacker.example/api/mail/callback' }, 'https://crm.example').ready, false);
  assert.equal((await call(viewer, 'status')).canConnect, false);
  await reject(() => call(viewer, 'connect'), 403);
  assert.ok(!JSON.stringify(await call(boss, 'status')).includes(config.clientSecret));
});
test('encrypted mailbox data is bound to its record and rejects tampering', async () => {
  const encrypted = await seal({ body: 'private content' }, config.encryptionKey, 'record1');
  assert.ok(!encrypted.includes('private content'));
  assert.deepEqual(await unseal(encrypted, config.encryptionKey, 'record1'), { body: 'private content' });
  await reject(() => unseal(encrypted, config.encryptionKey, 'record2'), 503);
});
test('OAuth binds state to the initiating member and cookie; state is single-use and tokens stay encrypted', async () => {
  const pending = await beginOAuth(db, alice, config, false), url = new URL(pending.url);
  assert.equal(url.origin, 'https://accounts.google.com'); assert.equal(url.searchParams.get('scope'), READ_SCOPE);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const params = new URLSearchParams({ state: pending.state, code: 'test-code' });
  await reject(() => completeOAuth(db, charlie, config, params, pending.state, fake), 403);
  await reject(() => completeOAuth(db, alice, config, params, 'wrong-cookie', fake), 403);
  await completeOAuth(db, alice, config, params, pending.state, fake);
  await reject(() => completeOAuth(db, alice, config, params, pending.state, fake), 403);
  const box = sqlite.prepare('SELECT * FROM crm_mailboxes').get();
  assert.ok(!JSON.stringify(box).includes('private-access')); assert.ok(!JSON.stringify(await call(alice, 'status')).includes('private-refresh'));
});
test('expired or denied Google consent cannot establish a mailbox', async () => {
  const pending = await beginOAuth(db, alice, config);
  sqlite.prepare('UPDATE crm_mail_oauth_states SET expires_at=0').run();
  await reject(() => completeOAuth(db, alice, config, new URLSearchParams({ state: pending.state, code: 'c' }), pending.state, fake), 403);
  const next = await beginOAuth(db, alice, config);
  await reject(() => completeOAuth(db, alice, config, new URLSearchParams({ state: next.state, error: 'access_denied' }), next.state, fake), 400);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM crm_mailboxes').get().n, 0);
});
test('one Gmail account cannot be attached to two members, and changing accounts needs disconnect', async () => {
  await connect();
  await reject(() => connect(charlie, true, 'alice-mail@gmail.com'), 409);
  await reject(() => connect(alice, true, 'other@gmail.com'), 409);
  assert.equal((await call(alice, 'status')).mailbox.email, 'alice-mail@gmail.com');
});
test('sync matches exact creator addresses, excludes unrelated content, deduplicates and preserves manual records', async () => {
  await connect();
  fake.list = async () => ({ messages: [{ id: 'related' }, { id: 'unrelated' }] });
  fake.message = async (_token, id) => id === 'related' ? message(id) : message(id, { payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'unrelated@example.com' }], body: { data: textPart('personal mail') } } });
  assert.equal((await call(alice, 'sync')).imported, 1); assert.equal((await call(alice, 'sync')).imported, 0);
  const saved = await call(alice, 'messages'); assert.equal(saved.items.length, 1); assert.equal(saved.items[0].creatorId, creatorId);
  assert.equal(saved.items[0].body, 'Creator reply, private to Alice.');
  assert.ok(!sqlite.prepare('SELECT payload_cipher FROM crm_mail_messages').get().payload_cipher.includes('private to Alice'));
  assert.equal((await operate(db, boss, 'export')).activities.length, 0);
  const handled = saved.items[0].id; await call(alice, 'handled', { id: handled });
  assert.equal((await call(alice, 'messages', { kind: 'pending' })).items.length, 0);
  assert.equal((await call(alice, 'messages', { kind: 'inbound' })).items.length, 1);
});
test('members and administrators cannot read another members mailbox, messages, drafts or attachments', async () => {
  await connect(); await call(alice, 'sync'); const draft = await save(); const m = (await call(alice, 'messages')).items[0];
  await connect(boss, true, 'boss-mail@gmail.com'); await connect(charlie, true, 'charlie-mail@gmail.com');
  for (const actor of [boss, charlie]) {
    assert.equal((await call(actor, 'messages')).items.length, 0);
    assert.equal((await call(actor, 'drafts')).items.length, 0);
    await reject(() => call(actor, 'handled', { id: m.id }), 404);
    await reject(() => call(actor, 'attachment', { messageId: m.id, attachmentId: 'a' }), 404);
    await reject(() => call(actor, 'draft-send', { id: draft.id, version: draft.version, confirmed: true }), 404);
  }
});
test('sync pagination survives errors, retries without duplicates, and prevents concurrent sync', async () => {
  await connect();
  fake.list = async (_token, _query, page) => page ? { messages: [{ id: 'second' }] } : { messages: [{ id: 'first' }], nextPageToken: 'page2' };
  assert.equal((await call(alice, 'sync')).complete, false);
  let failOnce = true;
  fake.message = async (_token, id) => { if (id === 'second' && failOnce) { failOnce = false; throw new GmailError('temporary'); } return message(id); };
  await reject(() => call(alice, 'sync'), 502);
  assert.equal(JSON.parse(sqlite.prepare('SELECT sync_cursor FROM crm_mailboxes').get().sync_cursor).pageToken, 'page2');
  assert.equal((await call(alice, 'sync')).complete, true);
  assert.equal((await call(alice, 'messages')).items.length, 2);
  sqlite.prepare('UPDATE crm_mailboxes SET sync_lock_until=?').run(Date.now() + 90000);
  await reject(() => call(alice, 'sync'), 409);
});
test('sync skips missing and oversized individual messages and continues through the next page', async () => {
  await connect(); const pages = [];
  const gmail = new Gmail(config, async url => {
    const parsed = new URL(url), providerId = parsed.pathname.split('/').at(-1);
    if (providerId === 'messages') {
      const page = parsed.searchParams.get('pageToken') || ''; pages.push(page);
      return Response.json(page ? { messages: [{ id: 'last' }] } : { messages: ['large-read', 'gone', 'large-provider', 'first', 'second'].map(id => ({ id })), nextPageToken: 'page2' });
    }
    if (providerId === 'large-read') return new Response('x'.repeat(6_000_001));
    if (providerId === 'gone' || providerId === 'large-provider') return Response.json({ error: { message: 'provider-only diagnostic' } }, { status: providerId === 'gone' ? 404 : 413 });
    return Response.json(message(providerId));
  });
  const sync = () => mailOperation(db, alice, 'sync', {}, config, gmail);
  const first = await sync();
  assert.equal(first.imported, 2); assert.equal(first.skipped, 3); assert.equal(first.complete, false);
  assert.equal(JSON.parse(sqlite.prepare('SELECT sync_cursor FROM crm_mailboxes').get().sync_cursor).pageToken, 'page2');
  const last = await sync();
  assert.equal(last.imported, 1); assert.equal(last.skipped, 0); assert.equal(last.complete, true);
  assert.deepEqual(pages, ['', 'page2']);
  assert.deepEqual((await call(alice, 'messages')).items.map(item => item.providerId).sort(), ['first', 'last', 'second']);
  const box = sqlite.prepare('SELECT * FROM crm_mailboxes').get();
  assert.equal(box.status, 'connected'); assert.equal(box.last_error, '');
  assert.ok(!JSON.stringify(box).includes('provider-only diagnostic'));
});
for (const scenario of [
  { name: 'server errors', status: 502, code: 'provider_error', fail: () => Response.json({ error: {} }, { status: 500 }) },
  { name: 'network failures', status: 502, code: 'network_error', fail: () => { throw new Error('private network diagnostic'); } },
  { name: 'expired authorization', status: 401, code: 'reauthorize', fail: () => Response.json({ error: {} }, { status: 401 }) },
  { name: 'rate limits', status: 429, code: 'rate_limited', fail: () => Response.json({ error: {} }, { status: 429 }) },
  { name: 'malformed provider JSON', status: 502, code: 'gmail_error', fail: () => new Response('{') },
  { name: 'invalid message dates', status: 502, code: 'gmail_error', fail: () => Response.json(message('retry', { internalDate: 'invalid' })) },
]) test('sync preserves the current page for retry after ' + scenario.name, async () => {
  await connect(); let failing = true; const pages = [];
  const gmail = new Gmail(config, async url => {
    const parsed = new URL(url), providerId = parsed.pathname.split('/').at(-1);
    if (providerId === 'messages') {
      const page = parsed.searchParams.get('pageToken') || ''; pages.push(page);
      return Response.json(page ? { messages: ['second', 'retry', 'last'].map(id => ({ id })) } : { messages: [{ id: 'first' }], nextPageToken: 'page2' });
    }
    if (providerId === 'retry' && failing) return scenario.fail();
    return Response.json(message(providerId));
  });
  const sync = () => mailOperation(db, alice, 'sync', {}, config, gmail);
  assert.equal((await sync()).complete, false);
  const cursor = sqlite.prepare('SELECT sync_cursor FROM crm_mailboxes').get().sync_cursor;
  await assert.rejects(sync, error => error instanceof GmailError && error.status === scenario.status && error.details.code === scenario.code);
  const box = sqlite.prepare('SELECT * FROM crm_mailboxes').get();
  assert.equal(box.sync_cursor, cursor); assert.equal(box.sync_lock, null); assert.equal(box.last_error, scenario.code);
  failing = false;
  if (scenario.code === 'reauthorize') await connect();
  const recovered = await sync();
  assert.equal(recovered.complete, true); assert.equal(recovered.skipped, 0);
  assert.deepEqual(pages, ['', 'page2', 'page2']);
  assert.deepEqual((await call(alice, 'messages')).items.map(item => item.providerId).sort(), ['first', 'last', 'retry', 'second']);
});
test('expired tokens refresh server-side and revoked grants demand reauthorization', async () => {
  await connect(); let box = sqlite.prepare('SELECT * FROM crm_mailboxes').get();
  const expired = await seal({ access_token: 'old', refresh_token: 'refresh', expires_at: 0 }, config.encryptionKey, 'token:' + box.id);
  sqlite.prepare('UPDATE crm_mailboxes SET token_cipher=?').run(expired);
  let refreshes = 0; fake.token = async () => { refreshes++; return { access_token: 'renewed', expires_in: 3600 }; };
  await call(alice, 'sync'); assert.equal(refreshes, 1);
  sqlite.prepare('UPDATE crm_mailboxes SET token_cipher=?').run(expired);
  fake.token = async () => { throw new GmailError('grant revoked', 401, 'reauthorize', 400); };
  await reject(() => call(alice, 'sync'), 401);
  assert.equal((await call(alice, 'status')).mailbox.status, 'reauthorize');
});
test('temporary token service failures keep the mailbox connected and recover on the saved page', async () => {
  await connect(); let unavailable = true, refreshes = 0; const pages = [];
  const gmail = new Gmail(config, async url => {
    const parsed = new URL(url), providerId = parsed.pathname.split('/').at(-1);
    if (parsed.hostname === 'oauth2.googleapis.com') {
      refreshes++;
      return unavailable ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 }) : Response.json({ access_token: 'renewed', expires_in: 3600 });
    }
    if (providerId === 'messages') {
      const page = parsed.searchParams.get('pageToken') || ''; pages.push(page);
      return Response.json(page ? { messages: [{ id: 'second' }] } : { messages: [{ id: 'first' }], nextPageToken: 'page2' });
    }
    return Response.json(message(providerId));
  });
  const sync = () => mailOperation(db, alice, 'sync', {}, config, gmail);
  assert.equal((await sync()).complete, false);
  const cursor = sqlite.prepare('SELECT sync_cursor FROM crm_mailboxes').get().sync_cursor;
  await expireToken();
  await assert.rejects(sync, error => error instanceof GmailError && error.status === 502 && error.details.code === 'provider_error' && error.providerStatus === 503);
  const box = sqlite.prepare('SELECT * FROM crm_mailboxes').get();
  assert.equal(box.status, 'connected'); assert.equal(box.last_error, 'provider_error'); assert.equal(box.sync_cursor, cursor);
  unavailable = false;
  assert.equal((await sync()).complete, true); assert.equal(refreshes, 2);
  assert.deepEqual(pages, ['', 'page2']);
  assert.deepEqual((await call(alice, 'messages')).items.map(item => item.providerId).sort(), ['first', 'second']);
  assert.equal((await call(alice, 'status')).mailbox.lastError, '');
});
test('saving drafts never sends; read-only grants and missing confirmation block delivery', async () => {
  await connect(); let sends = 0; fake.send = async () => { sends++; return { id: 'sent' }; };
  const draft = await save(); assert.equal(sends, 0);
  await reject(() => call(alice, 'draft-send', { id: draft.id, version: draft.version }), 400);
  sqlite.prepare('UPDATE crm_mailboxes SET scopes=?').run(READ_SCOPE);
  await reject(() => call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true }), 403);
  assert.equal(sends, 0);
});
test('DNC, changed recipient, record permissions and stale previews are rechecked before send', async () => {
  await connect(); const draft = await save();
  const edited = await save({ id: draft.id, version: draft.version, body: 'Edited by a human.' });
  await reject(() => call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true }), 409);
  sqlite.prepare("UPDATE crm_creators SET email='new@example.com' WHERE id=?").run(creatorId);
  await reject(() => call(alice, 'draft-send', { id: edited.id, version: edited.version, confirmed: true }), 409);
  sqlite.prepare("UPDATE crm_creators SET email='alex@example.com',do_not_contact=1 WHERE id=?").run(creatorId);
  await reject(() => call(alice, 'draft-send', { id: edited.id, version: edited.version, confirmed: true }), 403);
  await connect(charlie, true, 'charlie-mail@gmail.com');
  await reject(() => call(charlie, 'draft-save', { creatorId, subject: 'x', body: 'x' }), 403);
});
test('creator ownership transferred during token refresh blocks send without locking the draft', async () => {
  await connect(); const draft = await save(); await expireToken();
  let sends = 0; fake.send = async () => { sends++; return { id: 'sent' }; };
  const refresh = pauseRefresh(), sending = call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true });
  await refresh.started;
  sqlite.prepare('UPDATE crm_creators SET owner_id=? WHERE id=?').run(charlie.id, creatorId);
  refresh.release(); await reject(() => sending, 409);
  assert.equal(sends, 0);
  const blocked = (await call(alice, 'drafts')).items[0];
  assert.equal(blocked.status, 'draft'); assert.equal(blocked.version, draft.version);
  sqlite.prepare('UPDATE crm_creators SET owner_id=? WHERE id=?').run(alice.id, creatorId);
  const edited = await save({ id: draft.id, version: draft.version, body: 'Editable after a blocked send.' });
  assert.equal((await call(alice, 'draft-send', { id: edited.id, version: edited.version, confirmed: true })).sent, true);
  assert.equal(sends, 1);
});
test('transferring the selected project link during refresh cannot use a different owned link to send', async () => {
  await connect();
  const selected = await operate(db, boss, 'project.save', { name: 'Selected project' }), other = await operate(db, boss, 'project.save', { name: 'Other project' });
  const link = await operate(db, boss, 'link.save', { creator_id: creatorId, project_id: selected.id, owner_id: alice.id });
  await operate(db, boss, 'link.save', { creator_id: creatorId, project_id: other.id, owner_id: alice.id });
  sqlite.prepare('UPDATE crm_creators SET owner_id=? WHERE id=?').run(charlie.id, creatorId);
  const draft = await save({ projectId: selected.id }); await expireToken();
  let sends = 0; fake.send = async () => { sends++; return { id: 'sent' }; };
  const refresh = pauseRefresh(), sending = call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true });
  await refresh.started;
  sqlite.prepare('UPDATE crm_links SET owner_id=? WHERE id=?').run(charlie.id, link.id);
  refresh.release(); await reject(() => sending, 409);
  assert.equal(sends, 0);
  const blocked = (await call(alice, 'drafts')).items[0];
  assert.equal(blocked.status, 'draft'); assert.equal(blocked.version, draft.version);
  sqlite.prepare('UPDATE crm_links SET owner_id=? WHERE id=?').run(alice.id, link.id);
  const edited = await save({ id: draft.id, version: draft.version, projectId: selected.id, body: 'Editable after a blocked send.' });
  assert.equal((await call(alice, 'draft-send', { id: edited.id, version: edited.version, confirmed: true })).sent, true);
  assert.equal(sends, 1);
});
test('an administrator demoted during refresh cannot send from stale administrative privileges', async () => {
  await connect(boss, true, 'boss-mail@gmail.com');
  const input = { creatorId, subject: 'Administrator outreach', body: 'Human-written outreach.' };
  const draft = await call(boss, 'draft-save', input); await expireToken(boss);
  let sends = 0; fake.send = async () => { sends++; return { id: 'sent' }; };
  const refresh = pauseRefresh(), sending = call(boss, 'draft-send', { id: draft.id, version: draft.version, confirmed: true });
  await refresh.started;
  sqlite.prepare("UPDATE crm_members SET role='member' WHERE id=?").run(boss.id);
  refresh.release(); await reject(() => sending, 409);
  assert.equal(sends, 0);
  const blocked = (await call(boss, 'drafts')).items[0];
  assert.equal(blocked.status, 'draft'); assert.equal(blocked.version, draft.version);
  sqlite.prepare("UPDATE crm_members SET role='admin' WHERE id=?").run(boss.id);
  const edited = await call(boss, 'draft-save', { ...input, id: draft.id, version: draft.version, body: 'Editable after a blocked send.' });
  assert.equal((await call(boss, 'draft-send', { id: edited.id, version: edited.version, confirmed: true })).sent, true);
  assert.equal(sends, 1);
});
test('concurrent send and repeated clicks deliver only once; replies preserve threading and mark local handling', async () => {
  await connect(); await call(alice, 'sync'); const incoming = (await call(alice, 'messages')).items[0];
  const draft = await save({ replyId: incoming.id, subject: 'Re: Collaboration' }); let sends = 0, release, reached;
  const started = new Promise(resolve => reached = resolve), gate = new Promise(resolve => release = resolve);
  fake.send = async (_token, raw, thread) => { sends++; assert.equal(thread, 'thread1'); assert.match(new TextDecoder().decode(unbase64(raw)), /In-Reply-To: <original@example.com>/); reached(); await gate; return { id: 'sent1', threadId: 'thread1' }; };
  const sending = call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true }); await started;
  await reject(() => call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true }), 409);
  release(); assert.equal((await sending).sent, true);
  assert.equal((await call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true })).alreadySent, true);
  assert.equal(sends, 1); assert.equal((await call(alice, 'messages', { kind: 'pending' })).items.length, 0);
});
test('unknown sending outcomes cannot be retried automatically or re-edited', async () => {
  await connect(); const draft = await save(); let sends = 0;
  fake.send = async () => { sends++; throw new GmailError('unknown', 502, 'send_unknown'); };
  await reject(() => call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true }), 502);
  assert.equal((await call(alice, 'drafts')).items[0].status, 'unknown');
  await reject(() => call(alice, 'draft-send', { id: draft.id, version: draft.version, confirmed: true }), 409);
  await reject(() => save({ id: draft.id, version: draft.version }), 409); assert.equal(sends, 1);
});
test('disconnect revokes grant and deletes private copies and drafts, retaining creator and manual notes', async () => {
  await connect(); await call(alice, 'sync'); await save();
  await operate(db, alice, 'activity.create', { creator_id: creatorId, body: 'A shared business summary', kind: 'note', occurred_at: new Date().toISOString() });
  let revocations = 0; fake.revoke = async token => { assert.equal(token, 'private-refresh'); revocations++; return true; };
  assert.equal((await call(alice, 'disconnect', { confirmed: true })).revoked, true);
  assert.equal(revocations, 1); assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM crm_mail_messages').get().n, 0); assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM crm_mail_drafts').get().n, 0);
  assert.equal((await operate(db, alice, 'state')).creators.length, 1); assert.equal((await operate(db, alice, 'activities', { creator_id: creatorId })).items.length, 1);
});
test('HTTP rejects foreign-origin mutations, keeps responses private and restricts callback state', async () => {
  const options = { db, actor: alice, config, gmail: fake };
  const denied = await handleMailRequest(new Request('https://crm.example/api/mail/connect', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' }), 'connect', options);
  assert.equal(denied.status, 403);
  const start = await handleMailRequest(new Request('https://crm.example/api/mail/connect', { method: 'POST', headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' }, body: '{}' }), 'connect', options);
  assert.equal(start.status, 200); assert.match(start.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/); assert.match(start.headers.get('cache-control'), /no-store/);
  const data = await start.json(), state = new URL(data.url).searchParams.get('state');
  const callback = await handleMailRequest(new Request('https://crm.example/api/mail/callback?' + new URLSearchParams({ state, code: 'test-code' }), { headers: { Cookie: 'cd-gmail-oauth=' + state } }), 'callback', options);
  assert.equal(callback.status, 303); assert.equal(callback.headers.get('location'), '/workspace?gmail=connected#mail');
  assert.ok(!callback.headers.get('location').includes('test-code'));
});
test('MIME conversion is inert text, MIME sending supports Chinese and rejects header injection', () => {
  const parsed = parseMessage(message('html1', { payload: { mimeType: 'text/html', headers: [{ name: 'From', value: 'alex@example.com' }], body: { data: textPart('<script>steal()</script><p>Hello &amp; welcome</p><img src="https://tracker.example/open">') } } }), 'alice-mail@gmail.com');
  assert.equal(parsed.body, 'Hello & welcome'); assert.ok(!parsed.body.includes('tracker.example'));
  const raw = new TextDecoder().decode(unbase64(rawEmail({ from: 'a@gmail.com', to: 'b@example.com', subject: '你好'.repeat(80), body: '这是一封人工邮件', messageId: '<valid@crm.local>' })));
  assert.ok(raw.split('\r\n').every(line => line.length < 998)); assert.ok(raw.includes('Content-Transfer-Encoding: base64'));
  assert.throws(() => rawEmail({ from: 'a@gmail.com', to: 'b@example.com', subject: 'x\r\nBcc: bad@example.com', body: 'x', messageId: '<id@crm.local>' }));
});
test('provider requests stay on Google endpoints, timeout sends are classified as uncertain', async () => {
  const gmail = new Gmail(config, async (url, options) => { assert.equal(new URL(url).origin, 'https://gmail.googleapis.com'); assert.equal(options.headers.Authorization, 'Bearer token'); return Response.json({ id: 'sent' }); });
  assert.equal((await gmail.send('token', 'raw')).id, 'sent');
  const failing = new Gmail(config, async () => { throw Error('private implementation details'); });
  await assert.rejects(() => failing.send('token', 'raw'), error => error.details.code === 'send_unknown' && !error.message.includes('private implementation'));
});
test('adding or removing a creator does not reset 30-day scan for previously synced contacts', async () => {
  await connect();
  const queries = [];
  fake.list = async (_token, query) => { queries.push(query); return { messages: [] }; };
  // Initial baseline sync scans alex@example.com for 30 days.
  const first = await call(alice, 'sync');
  assert.equal(first.complete, true);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /from:alex@example\.com/);
  const initialAfter = Number(queries[0].match(/^after:(\d+)/)[1]);

  // Add a second creator: backfill should query ONLY the new creator for 30 days, then incremental pass uses recent after.
  await operate(db, alice, 'creator.save', { name: 'Maya', platform: 'YouTube', handle: 'maya', email: 'maya@example.com' });
  const backfill = await call(alice, 'sync');
  assert.equal(backfill.complete, false);
  assert.match(queries[1], /from:maya@example\.com/);
  assert.ok(!queries[1].includes('alex@example.com'), 'existing contact must not be rescanned for 30 days');
  const incremental = await call(alice, 'sync');
  assert.equal(incremental.complete, true);
  assert.match(queries[2], /from:alex@example\.com/);
  assert.match(queries[2], /from:maya@example\.com/);
  const incrementalAfter = Number(queries[2].match(/^after:(\d+)/)[1]);
  assert.ok(incrementalAfter > initialAfter + 86400, 'incremental scan preserves recent cursor instead of resetting 30 days');

  // Removing a creator keeps the incremental cursor without resetting 30 days.
  await operate(db, boss, 'creator.delete', { id: creatorId, confirm: 'Alex' });
  const afterRemove = await call(alice, 'sync');
  assert.equal(afterRemove.complete, true);
  assert.match(queries[3], /from:maya@example\.com/);
  const postRemoveAfter = Number(queries[3].match(/^after:(\d+)/)[1]);
  assert.ok(postRemoveAfter >= incrementalAfter, 'removing a creator must not reset scan window to 30 days');
});
