import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { operate } from '../lib/crm.mjs';
import { base64url, randomSecret } from '../lib/gmail.mjs';
import { FeishuMail, FEISHU_READ_SCOPES, FEISHU_SEND_SCOPE, parseFeishuMessage, decodeFeishuBody } from '../lib/feishu-mail.mjs';
import { mailConfig, mailOperation, beginOAuth, completeOAuth } from '../lib/mail.mjs';
import { handleMailRequest } from '../lib/mail-http.mjs';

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

let sqlite, db, alice, creatorId, projectId, config, fakeFeishu;

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const sql of migrations.flatMap(m => m.split('--> statement-breakpoint'))) {
    if (sql.trim()) sqlite.exec(sql);
  }
  db = d1(sqlite);
  const now = new Date().toISOString();
  sqlite.prepare("INSERT INTO crm_members (id,email,name,role,active,created_at) VALUES (?,?,?,?,1,?)").run('u-alice', 'alice@company.cn', 'Alice', 'admin', now);
  alice = { id: 'u-alice', email: 'alice@company.cn', name: 'Alice', role: 'admin', active: 1 };
  projectId = (await operate(db, alice, 'project.save', { name: 'Q4 Campaign' })).id;
  creatorId = (await operate(db, alice, 'creator.save', { name: 'Alex', platform: 'YouTube', handle: 'alex', email: 'alex@creator.example' })).id;
  await operate(db, alice, 'link.save', { creator_id: creatorId, project_id: projectId, status: '待联系' });

  config = mailConfig({
    FEISHU_APP_ID: 'cli_test_app',
    FEISHU_APP_SECRET: 'never-expose-feishu-secret',
    MAIL_ENCRYPTION_KEY: randomSecret(),
  }, 'https://crm.example');

  const nowMs = String(Date.now() - 60000);
  const b64 = text => base64url(new TextEncoder().encode(text));
  fakeFeishu = {
    sentRaws: [],
    async token(fields) {
      if (fields.grant_type === 'refresh_token') return { access_token: 'u-refreshed', refresh_token: 'ur-next', expires_in: 7200 };
      return {
        access_token: 'u-access',
        refresh_token: 'ur-refresh',
        expires_in: 7200,
        scope: [...FEISHU_READ_SCOPES, ...(this.allowSend ? [FEISHU_SEND_SCOPE] : [])].join(' '),
      };
    },
    async profile() { return { emailAddress: 'alice@company.feishu.cn' }; },
    async list(_token, folderId) {
      if (folderId === 'INBOX') return { items: ['feishu-in-1', 'feishu-other'], hasMore: false, nextPageToken: '' };
      if (folderId === 'SENT') return { items: ['feishu-out-1'], hasMore: false, nextPageToken: '' };
      return { items: [], hasMore: false, nextPageToken: '' };
    },
    async message(_token, id) {
      if (id === 'feishu-in-1') {
        return {
          message_id: 'feishu-in-1', thread_id: 'thr-1', folder_id: 'INBOX', internal_date: nowMs, smtp_message_id: '<in1@creator.example>',
          message: {
            subject: 'Re: 合作报价',
            head_from: { mail_address: 'alex@creator.example', name: 'Alex' },
            to: [{ mail_address: 'alice@company.feishu.cn', name: 'Alice' }],
            body_plain_text: b64('你好，可以合作，报价 1500 USD。'),
            attachments: [{ id: 'att-1', filename: 'quote.pdf', size: 1024 }],
          },
        };
      }
      if (id === 'feishu-out-1') {
        return {
          message_id: 'feishu-out-1', thread_id: 'thr-1', folder_id: 'SENT', internal_date: nowMs,
          message: {
            subject: '合作邀请',
            head_from: { mail_address: 'alice@company.feishu.cn', name: 'Alice' },
            to: [{ mail_address: 'alex@creator.example', name: 'Alex' }],
            body_plain_text: 'Hi Alex, would love to collaborate.',
          },
        };
      }
      return {
        message_id: id, thread_id: 'thr-x', folder_id: 'INBOX', internal_date: nowMs,
        message: {
          subject: '内部周报',
          head_from: { mail_address: 'colleague@company.feishu.cn' },
          to: [{ mail_address: 'alice@company.feishu.cn' }],
          body_plain_text: '非达人邮件应被过滤。',
        },
      };
    },
    async send(_token, raw) { this.sentRaws.push(raw); return { id: 'feishu-sent-1', threadId: 'thr-sent-1' }; },
    async attachment() { return { bytes: new TextEncoder().encode('%PDF-1.4 fake') }; },
    async revoke() { return false; },
  };
});

test('mailConfig validates Feishu credentials, redirect origin and Lark domain cleanly', () => {
  assert.equal(config.providers.feishu.ready, true);
  assert.equal(config.providers.feishu.domain, 'feishu');
  assert.equal(config.providers.gmail.ready, false);
  const badRedirect = mailConfig({
    FEISHU_APP_ID: 'cli_a', FEISHU_APP_SECRET: 'sec', MAIL_ENCRYPTION_KEY: randomSecret(),
    FEISHU_REDIRECT_URI: 'https://evil.example/api/mail/callback',
  }, 'https://crm.example');
  assert.equal(badRedirect.providers.feishu.ready, false);
  assert.ok(badRedirect.providers.feishu.missing.includes('FEISHU_REDIRECT_URI'));
  const lark = mailConfig({
    FEISHU_APP_ID: 'cli_a', FEISHU_APP_SECRET: 'sec', MAIL_ENCRYPTION_KEY: randomSecret(), FEISHU_DOMAIN: 'lark',
  }, 'https://crm.example');
  assert.equal(lark.providers.feishu.domain, 'lark');
});

test('Feishu OAuth PKCE connect, status, sync, send, attachment and disconnect work end-to-end', async () => {
  fakeFeishu.allowSend = true;
  const start = await beginOAuth(db, alice, config, true, 'feishu');
  const authUrl = new URL(start.url);
  assert.equal(authUrl.origin, 'https://accounts.feishu.cn');
  assert.equal(authUrl.pathname, '/open-apis/authen/v1/authorize');
  assert.ok(authUrl.searchParams.get('scope').includes('offline_access'));
  assert.ok(authUrl.searchParams.get('scope').includes('mail:user_mailbox.message:readonly'));
  assert.ok(authUrl.searchParams.get('scope').includes(FEISHU_SEND_SCOPE));
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');

  const done = await completeOAuth(db, alice, config, new URLSearchParams({ state: start.state, code: 'feishu-code' }), start.state, { feishu: fakeFeishu });
  assert.deepEqual(done, { email: 'alice@company.feishu.cn', provider: 'feishu' });

  const status = await mailOperation(db, alice, 'status', {}, config, { feishu: fakeFeishu });
  assert.equal(status.provider, 'feishu');
  assert.equal(status.mailbox.provider, 'feishu');
  assert.equal(status.mailbox.email, 'alice@company.feishu.cn');
  assert.equal(status.mailbox.canSend, true);
  assert.equal(status.providers.feishu.configured, true);
  assert.equal(status.providers.feishu.mailbox.email, 'alice@company.feishu.cn');
  assert.ok(!JSON.stringify(status).includes('never-expose-feishu-secret'));

  // Sync imports both INBOX (base64url body) and SENT (plain UTF-8 body) for matched creator, ignoring internal mail
  const firstSync = await mailOperation(db, alice, 'sync', { provider: 'feishu' }, config, { feishu: fakeFeishu });
  assert.equal(firstSync.imported, 1);
  assert.equal(firstSync.complete, false);
  const secondSync = await mailOperation(db, alice, 'sync', { provider: 'feishu' }, config, { feishu: fakeFeishu });
  assert.equal(secondSync.imported, 1);
  assert.equal(secondSync.complete, true);

  const msgs = await mailOperation(db, alice, 'messages', { provider: 'feishu', creatorId }, config, { feishu: fakeFeishu });
  assert.equal(msgs.items.length, 2);
  const inbound = msgs.items.find(m => m.kind === 'inbound');
  const outbound = msgs.items.find(m => m.kind === 'outbound');
  assert.equal(inbound.body, '你好，可以合作，报价 1500 USD。');
  assert.equal(outbound.body, 'Hi Alex, would love to collaborate.');

  // Attachment download
  const att = await mailOperation(db, alice, 'attachment', { provider: 'feishu', messageId: inbound.id, attachmentId: 'att-1' }, config, { feishu: fakeFeishu });
  assert.equal(att.file.filename, 'quote.pdf');
  assert.equal(new TextDecoder().decode(att.bytes), '%PDF-1.4 fake');

  // Draft save + confirmed send
  const draft = await mailOperation(db, alice, 'draft-save', { provider: 'feishu', creatorId, projectId, replyId: inbound.id, subject: 'Re: 合作报价', body: '好的，我们按 1500 USD 推进。' }, config, { feishu: fakeFeishu });
  const sent = await mailOperation(db, alice, 'draft-send', { provider: 'feishu', id: draft.id, version: draft.version, confirmed: true }, config, { feishu: fakeFeishu });
  assert.equal(sent.sent, true);
  assert.equal(fakeFeishu.sentRaws.length, 1);

  // Disconnect wipes mailbox, messages and drafts while keeping CRM creator
  const disc = await mailOperation(db, alice, 'disconnect', { provider: 'feishu', confirmed: true }, config, { feishu: fakeFeishu });
  assert.equal(disc.disconnected, true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM crm_mailboxes WHERE provider='feishu'").get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM crm_mail_messages').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM crm_creators').get().n, 1);
});

test('HTTP callback redirects to ?feishu=connected#mail after Feishu OAuth', async () => {
  const options = { db, actor: alice, config, feishu: fakeFeishu };
  const start = await handleMailRequest(new Request('https://crm.example/api/mail/connect', {
    method: 'POST',
    headers: { Origin: 'https://crm.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'feishu', send: false }),
  }), 'connect', options);
  assert.equal(start.status, 200);
  const data = await start.json();
  const state = new URL(data.url).searchParams.get('state');
  const cb = await handleMailRequest(new Request('https://crm.example/api/mail/callback?' + new URLSearchParams({ state, code: 'ok-code' }), {
    headers: { Cookie: 'cd-gmail-oauth=' + state },
  }), 'callback', options);
  assert.equal(cb.status, 303);
  assert.equal(cb.headers.get('location'), '/workspace?feishu=connected#mail');
});

test('FeishuMail client enforces official endpoints, rejects unsafe download URLs and maps token expiry', async () => {
  const client = new FeishuMail(config.providers.feishu, async (url) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://open.feishu.cn');
    if (u.pathname.endsWith('/attachments/download_url')) {
      return Response.json({ code: 0, data: { download_urls: [{ attachment_id: 'a1', download_url: 'http://127.0.0.1/secret' }] } });
    }
    return Response.json({ code: 99991663, msg: 'token expired' });
  });
  await assert.rejects(() => client.profile('u-expired'), err => err.details?.code === 'reauthorize' && err.status === 401);
  await assert.rejects(() => client.attachment('u-ok', 'msg1', 'a1'), err => err.status === 502);
  await assert.rejects(() => client.request('u-ok', '/open-apis/mail/v1/user_mailboxes/me/messages/../evil'), err => err.status === 400);
  assert.equal(decodeFeishuBody('普通中文内容'), '普通中文内容');
  const parsed = parseFeishuMessage({
    message_id: 'm1', internal_date: String(Date.now() - 1000),
    message: { subject: 'Test', head_from: { mail_address: 'a@b.com' }, to: [{ mail_address: 'c@d.com' }], body_html: '<script>x()</script><p>Hello &amp; Hi</p>' },
  }, 'c@d.com', 'INBOX');
  assert.equal(parsed.body, 'Hello & Hi');
  assert.ok(!parsed.body.includes('<script>'));
});
