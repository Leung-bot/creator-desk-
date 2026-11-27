import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { withScreeningDb } from './helpers/d1.mjs';
import { operate } from '../lib/crm.mjs';
import { mailConfig, mailOperation } from '../lib/mail.mjs';
import { randomSecret, seal } from '../lib/gmail.mjs';

const source = readFileSync(new URL('../public/crm-mail.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const message = id => ({ id, creatorId: 'c1', kind: 'inbound', subject: `Message ${id}`, body: `Body ${id}`, from: ['creator@example.test'], to: ['me@example.test'], cc: [], attachments: [], occurredAt: '2026-11-26T00:00:00Z' });
const messages = id => Response.json({ items: [message(id)], nextOffset: null });
const draft = id => ({ ...message(id), status: 'draft', version: 1, updatedAt: '2026-11-26T00:00:00Z' });

async function harness({ onMessages = p => messages(p), onDrafts = p => Response.json({ items: [draft(p)] }), onStatus, onSync } = {}) {
  const handlers = new Map(), requests = [], modals = [];
  const boxes = Object.fromEntries(['gmail', 'feishu'].map(provider => [provider, { id: `box-${provider}`, provider, email: `me@${provider}.test`, status: 'connected' }]));
  const h = {
    esc: value => String(value ?? ''), glyph: () => '', badge: String, heading: String, empty: String, dateTime: String,
    action: (label, attrs) => `<button ${attrs}>${label}</button>`,
    getData: () => ({ creators: [{ id: 'c1', name: 'Creator', email: 'creator@example.test' }], projects: [], links: [] }),
    getView: () => 'mail', getSelectedId: () => 'c1', canEdit: () => true, isAdmin: () => true,
    render() {}, toast() {}, refresh: async () => {}, go() {}, isBusy: () => false, setBusy() {},
    openModal: (...args) => modals.push(args),
  };
  const context = vm.createContext({
    h, URL, URLSearchParams, queueMicrotask, setInterval: () => 0,
    location: { origin: 'https://desk.test', href: 'https://desk.test/workspace#mail' },
    document: { hidden: false, querySelector: () => ({ close() {} }), addEventListener(type, handler) { handlers.set(type, handler); } },
    fetch: async (rawUrl, init) => {
      const url = new URL(rawUrl, 'https://desk.test');
      const input = init?.body ? JSON.parse(init.body) : Object.fromEntries(url.searchParams);
      const provider = input.provider || 'gmail';
      requests.push({ operation: url.pathname.split('/').at(-1), provider, input });
      if (url.pathname.endsWith('/status')) return await onStatus?.(provider) || Response.json({
        provider, mailbox: boxes[provider], canConnect: true, configured: true, counts: { pending: provider === 'gmail' ? 1 : 2 },
        providers: Object.fromEntries(Object.entries(boxes).map(([p, box]) => [p, { mailbox: box, configured: true }])),
      });
      if (url.pathname.endsWith('/drafts')) return onDrafts(provider);
      if (url.pathname.endsWith('/sync')) return onSync(provider);
      assert.ok(url.pathname.endsWith('/messages'), 'unexpected mail operation');
      return onMessages(provider, input);
    },
  });
  vm.runInContext(source + '\nglobalThis.ui = createMailUI(h);', context);
  await context.ui.loadStatus();
  return {
    ui: context.ui, requests, modals,
    click: dataset => handlers.get('click')({ target: { dataset, closest() { return this; } } }),
  };
}

for (const outcome of ['success', 'error']) {
  test(`switching mailbox ignores an old message ${outcome} and keeps the new request active`, async () => {
    const gmail = deferred(), feishu = deferred();
    const h = await harness({ onMessages: p => p === 'gmail' ? gmail.promise : feishu.promise });
    h.ui.afterRender();
    await tick();
    const switching = h.click({ mail: 'switch-provider', provider: 'feishu' });
    await tick();
    assert.equal(h.requests.filter(r => r.operation === 'messages' && r.provider === 'feishu').length, 1);
    if (outcome === 'success') gmail.resolve(messages('old-gmail'));
    else gmail.reject(Error('Old Gmail failure'));
    await tick();
    assert.match(h.ui.render(), /me@feishu\.test/);
    assert.match(h.ui.render(), /正在加载邮件/);
    assert.doesNotMatch(h.ui.render(), /old-gmail|Old Gmail failure/);
    feishu.resolve(messages('new-feishu'));
    await switching;
    assert.match(h.ui.render(), /new-feishu/);
    assert.doesNotMatch(h.ui.render(), /old-gmail|Old Gmail failure/);
    await h.click({ mail: 'open', id: 'old-gmail' });
    assert.equal(h.modals.length, 0, 'old mailbox entries cannot be opened from a stale cache');
  });
}

test('a late draft response cannot populate the newly selected mailbox or its draft cache', async () => {
  const gmail = deferred();
  const h = await harness({ onDrafts: p => p === 'gmail' ? gmail.promise : Response.json({ items: [draft('new-feishu')] }) });
  const oldDrafts = h.click({ mail: 'filter', kind: 'drafts' });
  await tick();
  await h.click({ mail: 'switch-provider', provider: 'feishu' });
  gmail.resolve(Response.json({ items: [draft('old-gmail')] }));
  await oldDrafts;
  assert.match(h.ui.render(), /new-feishu/);
  assert.doesNotMatch(h.ui.render(), /old-gmail/);
  await h.click({ mail: 'draft-open', id: 'old-gmail' });
  assert.equal(h.modals.length, 0);
});

test('a late status response cannot restore the previously selected mailbox or its counts', async () => {
  const gmail = deferred(); let requests = 0;
  const h = await harness({ onStatus: p => p === 'gmail' && ++requests > 1 ? gmail.promise : undefined });
  const oldReload = h.click({ mail: 'reload' });
  await tick();
  await h.click({ mail: 'switch-provider', provider: 'feishu' });
  gmail.resolve(Response.json({ provider: 'gmail', configured: true, canConnect: true, mailbox: { provider: 'gmail', email: 'old-status@gmail.test', status: 'connected' }, counts: { pending: 999 } }));
  await oldReload;
  assert.match(h.ui.render(), /me@feishu\.test/);
  assert.doesNotMatch(h.ui.render(), /old-status@gmail\.test|999/);
});

test('switching mailbox stops further pages of an old sync and ignores its progress', async () => {
  const gmail = deferred();
  const h = await harness({ onSync: () => gmail.promise });
  const syncing = h.click({ mail: 'sync' });
  await tick();
  await h.click({ mail: 'switch-provider', provider: 'feishu' });
  gmail.resolve(Response.json({ imported: 7, skipped: 0, complete: false, scannedContacts: 7, totalContacts: 50 }));
  await syncing;
  assert.equal(h.requests.filter(r => r.operation === 'sync').length, 1, 'no old-mailbox follow-up pages are started');
  assert.doesNotMatch(h.ui.render(), /新增 7 条/);
  assert.match(h.ui.render(), /me@feishu\.test/);
});

test('attachments and handled operations require the selected mailbox, before calling a provider', () => withScreeningDb(async ({ db, sqlite, actor }) => {
  const config = mailConfig({ GMAIL_CLIENT_ID: 'test-client', GMAIL_CLIENT_SECRET: 'test-secret', FEISHU_APP_ID: 'test-app', FEISHU_APP_SECRET: 'test-secret', MAIL_ENCRYPTION_KEY: randomSecret() }, 'https://desk.test');
  const creator = await operate(db, actor, 'creator.save', { name: 'Creator', platform: 'YouTube', handle: 'mail-scope', email: 'creator@example.test' });
  const time = new Date().toISOString();
  for (const provider of ['gmail', 'feishu']) {
    const boxId = `box-${provider}`;
    const token = await seal({ access_token: `test-${provider}`, expires_at: Date.now() + 3600000 }, config.encryptionKey, 'token:' + boxId);
    sqlite.prepare("INSERT INTO crm_mailboxes (id,owner_id,provider,email,token_cipher,scopes,status,created_at,updated_at) VALUES (?,?,?,?,?,'','connected',?,?)").run(boxId, actor.id, provider, `me@${provider}.test`, token, time, time);
    const payload = { ...message(provider), attachments: [{ id: 'file', filename: 'file.txt', size: 2 }] };
    const cipher = await seal(payload, config.encryptionKey, `message:${boxId}:external-${provider}`);
    sqlite.prepare("INSERT INTO crm_mail_messages (id,mailbox_id,creator_id,provider_id,thread_id,kind,payload_cipher,occurred_at,created_at) VALUES (?,?,?,?,'','inbound',?,?,?)").run(provider, boxId, creator.id, `external-${provider}`, cipher, time, time);
  }
  const calls = [];
  const clients = {
    gmail: { async attachment(token, msgId) { calls.push(['gmail', token, msgId]); return { data: 'b2s' }; } },
    feishu: { async attachment(token, msgId) { calls.push(['feishu', token, msgId]); return { bytes: new TextEncoder().encode('ok') }; } },
  };
  for (const provider of ['gmail', 'feishu']) {
    const other = provider === 'gmail' ? 'feishu' : 'gmail';
    await assert.rejects(mailOperation(db, actor, 'attachment', { provider, messageId: other, attachmentId: 'file' }, config, clients), e => e.status === 404);
    await assert.rejects(mailOperation(db, actor, 'handled', { provider, id: other }, config, clients), e => e.status === 404);
    assert.equal(sqlite.prepare('SELECT handled_at FROM crm_mail_messages WHERE id=?').get(other).handled_at, null);
  }
  assert.equal(calls.length, 0);
  for (const provider of ['gmail', 'feishu']) {
    const attachment = await mailOperation(db, actor, 'attachment', { provider, messageId: provider, attachmentId: 'file' }, config, clients);
    assert.equal(new TextDecoder().decode(attachment.bytes), 'ok');
    await mailOperation(db, actor, 'handled', { provider, id: provider }, config, clients);
    assert.ok(sqlite.prepare('SELECT handled_at FROM crm_mail_messages WHERE id=?').get(provider).handled_at);
  }
  assert.deepEqual(calls.map(([p, token, msg]) => [p, token, msg]), [['gmail', 'test-gmail', 'external-gmail'], ['feishu', 'test-feishu', 'external-feishu']]);
}));
