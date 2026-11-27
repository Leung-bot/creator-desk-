import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { withScreeningDb } from './helpers/d1.mjs';
import { exportFullBackup, BACKUP_TABLES } from '../lib/backup.mjs';
import { operate } from '../lib/crm.mjs';
import { beginOAuth, completeOAuth, mailConfig, mailOperation } from '../lib/mail.mjs';
import { randomSecret, seal, unseal, GmailError, READ_SCOPE, SEND_SCOPE } from '../lib/gmail.mjs';
import { FEISHU_READ_SCOPES, FEISHU_SEND_SCOPE } from '../lib/feishu-mail.mjs';

const configFor = () => mailConfig({ GMAIL_CLIENT_ID: 'synthetic', GMAIL_CLIENT_SECRET: 'synthetic', FEISHU_APP_ID: 'synthetic', FEISHU_APP_SECRET: 'synthetic', MAIL_ENCRYPTION_KEY: randomSecret() }, 'https://desk.test');
const scopes = provider => (provider === 'gmail' ? [READ_SCOPE, SEND_SCOPE] : [...FEISHU_READ_SCOPES, FEISHU_SEND_SCOPE]).join(' ');
const grant = (provider, fields = {}) => ({
  token: async () => ({ access_token: 'fresh-access', refresh_token: 'fresh-refresh', expires_in: 3600, scope: scopes(provider), ...fields }),
  profile: async () => ({ emailAddress: `owner@${provider}.test` }),
});
const box = (ctx, provider) => ctx.sqlite.prepare('SELECT * FROM crm_mailboxes WHERE owner_id=? AND provider=?').get(ctx.actor.id, provider);
async function connect(ctx, config, provider, client = grant(provider)) {
  const pending = await beginOAuth(ctx.db, ctx.actor, config, true, provider);
  return completeOAuth(ctx.db, ctx.actor, config, new URLSearchParams({ state: pending.state, code: 'synthetic-valid-code' }), pending.state, { [provider]: client });
}
async function expire(ctx, config, provider) {
  const row = box(ctx, provider), saved = await unseal(row.token_cipher, config.encryptionKey, 'token:' + row.id);
  ctx.sqlite.prepare('UPDATE crm_mailboxes SET token_cipher=? WHERE id=?').run(await seal({ ...saved, expires_at: 0 }, config.encryptionKey, 'token:' + row.id), row.id);
}
async function creator(ctx) {
  return operate(ctx.db, ctx.actor, 'creator.save', { name: 'Synthetic creator', platform: 'YouTube', handle: 'oauth-recovery', email: 'creator@example.test' });
}
function pause() {
  let release, entered;
  const gate = new Promise(r => { release = r; }), started = new Promise(r => { entered = r; });
  return { started, release, async wait() { entered(); await gate; } };
}
const settled = promise => promise.then(value => ({ value }), error => ({ error }));
const oldAuthError = () => new GmailError('Synthetic grant expired', 401, 'reauthorize', 400);

async function withRestored(snapshot, actor, fn) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of readdirSync(new URL('../drizzle/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL('../drizzle/' + file, import.meta.url), 'utf8').replaceAll('--> statement-breakpoint', ''));
  for (const table of BACKUP_TABLES) for (const row of snapshot.tables[table]) {
    const cols = Object.keys(row);
    sqlite.prepare(`INSERT INTO ${table}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...Object.values(row));
  }
  const db = {
    prepare(sql) { let values = []; return {
      bind(...args) { values = args; return this; },
      async first() { return sqlite.prepare(sql).get(...values) || null; },
      async all() { return { results: sqlite.prepare(sql).all(...values) }; },
      async run() { return { meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }; },
    }; },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  try { return await fn({ db, sqlite, actor }); } finally { sqlite.close(); }
}

for (const provider of ['gmail', 'feishu']) {
  test(`${provider}: a fresh OAuth grant reconnects a real backup while retaining mail and drafts`, () => withScreeningDb(async source => {
    const ctx = { ...source, actor: source.admin }, config = configFor();
    await connect(ctx, config, provider);
    const original = box(ctx, provider), c = await creator(ctx), time = new Date().toISOString();
    const payload = { subject: 'Retained message', body: 'Synthetic saved correspondence', attachments: [] };
    const cipher = await seal(payload, config.encryptionKey, `message:${original.id}:external`);
    ctx.sqlite.prepare("INSERT INTO crm_mail_messages(id,mailbox_id,creator_id,provider_id,thread_id,kind,payload_cipher,occurred_at,created_at) VALUES(?,?,?,'external','','inbound',?,?,?)").run('saved-message', original.id, c.id, cipher, time, time);
    const draft = await mailOperation(ctx.db, ctx.actor, 'draft-save', { provider, creatorId: c.id, subject: 'Retained draft', body: 'Human-approved synthetic draft' }, config, {});
    const exportDb = { ...ctx.db, batch: statements => Promise.all(statements.map(s => s.all())) };
    const snapshot = await exportFullBackup(exportDb, ctx.actor, { encryptionKey: config.encryptionKey });
    assert.equal(snapshot.tables.crm_mailboxes[0].token_cipher, '');
    await withRestored(snapshot, ctx.actor, async restored => {
      assert.equal(box(restored, provider).status, 'reauthorize');
      assert.deepEqual(await connect(restored, config, provider), { provider, email: `owner@${provider}.test` });
      const current = box(restored, provider);
      assert.equal(current.id, original.id); assert.equal(current.status, 'connected');
      assert.equal((await unseal(current.token_cipher, config.encryptionKey, 'token:' + current.id)).refresh_token, 'fresh-refresh');
      const messages = await mailOperation(restored.db, restored.actor, 'messages', { provider }, config, {});
      const drafts = await mailOperation(restored.db, restored.actor, 'drafts', { provider }, config, {});
      assert.equal(messages.items.length, 1); assert.equal(messages.items[0].body, payload.body);
      assert.equal(drafts.items.length, 1); assert.equal(drafts.items[0].id, draft.id); assert.equal(drafts.items[0].body, draft.body);
    });
  }));

  test(`${provider}: a fresh grant does not depend on a corrupt superseded token cipher`, () => withScreeningDb(async ctx => {
    const config = configFor(); await connect(ctx, config, provider);
    const original = box(ctx, provider);
    ctx.sqlite.prepare("UPDATE crm_mailboxes SET token_cipher='corrupt-old-cipher',status='reauthorize' WHERE id=?").run(original.id);
    await connect(ctx, config, provider);
    assert.equal(box(ctx, provider).id, original.id); assert.equal(box(ctx, provider).status, 'connected');
  }));

  test(`${provider}: absent old and new refresh tokens reject reconnect without deleting the mailbox`, () => withScreeningDb(async ctx => {
    const config = configFor(); await connect(ctx, config, provider);
    const original = box(ctx, provider);
    ctx.sqlite.prepare("UPDATE crm_mailboxes SET token_cipher='',status='reauthorize' WHERE id=?").run(original.id);
    await assert.rejects(connect(ctx, config, provider, grant(provider, { refresh_token: undefined })), error => error.status === 403);
    assert.equal(box(ctx, provider).id, original.id); assert.equal(box(ctx, provider).status, 'reauthorize');
  }));

  test(`${provider}: reconnect can reuse an existing refresh token when a new grant omits it`, () => withScreeningDb(async ctx => {
    const config = configFor(); await connect(ctx, config, provider, grant(provider, { refresh_token: 'retained-refresh' }));
    await connect(ctx, config, provider, grant(provider, { refresh_token: undefined }));
    const current = box(ctx, provider);
    assert.equal((await unseal(current.token_cipher, config.encryptionKey, 'token:' + current.id)).refresh_token, 'retained-refresh');
  }));

  for (const outcome of ['failure', 'success']) {
    test(`${provider}: an old refresh ${outcome} cannot overwrite or invalidate a newer OAuth grant`, () => withScreeningDb(async ctx => {
      const config = configFor(); await connect(ctx, config, provider); await expire(ctx, config, provider);
      const old = pause(); let oldBusinessCalls = 0;
      const oldClient = { token: async () => { await old.wait(); if (outcome === 'failure') throw oldAuthError(); return { access_token: 'obsolete-access', refresh_token: 'obsolete-refresh', expires_in: 3600 }; }, list: async () => { oldBusinessCalls++; return { messages: [] }; } };
      const syncing = settled(mailOperation(ctx.db, ctx.actor, 'sync', { provider }, config, { [provider]: oldClient }));
      await old.started;
      await connect(ctx, config, provider, grant(provider, { access_token: 'new-authorized-access', refresh_token: 'new-authorized-refresh' }));
      const connected = box(ctx, provider); old.release();
      const result = await syncing, after = box(ctx, provider);
      assert.equal(result.error?.status, outcome === 'failure' ? 401 : 409);
      assert.equal(after.status, 'connected'); assert.equal(after.last_error, '');
      assert.equal(after.token_cipher, connected.token_cipher);
      assert.equal(after.sync_lock, null); assert.equal(after.sync_lock_until, 0);
      assert.equal(oldBusinessCalls, 0);
    }));
  }

  test(`${provider}: reconnect retires the old sync lease and an old failure cannot release a newer lease`, () => withScreeningDb(async ctx => {
    const config = configFor(); await connect(ctx, config, provider); await expire(ctx, config, provider); await creator(ctx);
    const old = pause(), current = pause();
    const oldSync = settled(mailOperation(ctx.db, ctx.actor, 'sync', { provider }, config, { [provider]: { token: async () => { await old.wait(); throw oldAuthError(); } } }));
    await old.started;
    await connect(ctx, config, provider);
    assert.equal(box(ctx, provider).sync_lock, null);
    const newSync = settled(mailOperation(ctx.db, ctx.actor, 'sync', { provider }, config, { [provider]: { list: async () => { await current.wait(); return { messages: [] }; } } }));
    const entered = await Promise.race([current.started.then(() => true), newSync.then(() => false)]);
    assert.equal(entered, true, 'A fresh grant must be able to start syncing immediately');
    const lease = box(ctx, provider).sync_lock;
    assert.ok(lease); old.release(); await oldSync;
    assert.equal(box(ctx, provider).sync_lock, lease); assert.equal(box(ctx, provider).status, 'connected');
    assert.equal(box(ctx, provider).last_error, '');
    current.release(); assert.equal((await newSync).error, undefined);
    assert.equal(box(ctx, provider).sync_lock, null);
  }));

  test(`${provider}: a stale send authorization failure cannot poison a newer connection`, () => withScreeningDb(async ctx => {
    const config = configFor(); await connect(ctx, config, provider); const c = await creator(ctx);
    const draft = await mailOperation(ctx.db, ctx.actor, 'draft-save', { provider, creatorId: c.id, subject: 'Synthetic subject', body: 'Synthetic mail only' }, config, {});
    const old = pause(); let sends = 0;
    const sending = settled(mailOperation(ctx.db, ctx.actor, 'draft-send', { provider, id: draft.id, version: draft.version, confirmed: true }, config, { [provider]: { send: async () => { sends++; await old.wait(); throw oldAuthError(); } } }));
    await old.started; await connect(ctx, config, provider);
    const connected = box(ctx, provider); old.release();
    assert.equal((await sending).error?.status, 401); assert.equal(sends, 1);
    assert.equal(box(ctx, provider).status, 'connected'); assert.equal(box(ctx, provider).last_error, '');
    assert.equal(box(ctx, provider).token_cipher, connected.token_cipher);
    assert.equal(ctx.sqlite.prepare('SELECT status FROM crm_mail_drafts WHERE id=?').get(draft.id).status, 'failed');
  }));

  test(`${provider}: a genuine current-grant refresh failure still requests reauthorization`, () => withScreeningDb(async ctx => {
    const config = configFor(); await connect(ctx, config, provider); await expire(ctx, config, provider);
    await assert.rejects(mailOperation(ctx.db, ctx.actor, 'sync', { provider }, config, { [provider]: { token: async () => { throw oldAuthError(); } } }), error => error.status === 401);
    assert.equal(box(ctx, provider).status, 'reauthorize'); assert.equal(box(ctx, provider).last_error, 'reauthorize');
  }));

  test(`${provider}: errors after a successful current refresh apply to the refreshed grant`, () => withScreeningDb(async ctx => {
    const config = configFor(); await connect(ctx, config, provider); await expire(ctx, config, provider); await creator(ctx);
    const before = box(ctx, provider).token_cipher;
    const client = { token: async () => ({ access_token: 'current-refreshed-access', refresh_token: 'current-refreshed-refresh', expires_in: 3600 }), list: async () => { throw oldAuthError(); } };
    await assert.rejects(mailOperation(ctx.db, ctx.actor, 'sync', { provider }, config, { [provider]: client }), error => error.status === 401);
    assert.notEqual(box(ctx, provider).token_cipher, before);
    assert.equal(box(ctx, provider).status, 'reauthorize'); assert.equal(box(ctx, provider).last_error, 'reauthorize');
  }));
}
