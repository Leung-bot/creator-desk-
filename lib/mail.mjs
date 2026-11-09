import { CrmError } from './crm.mjs';
import { Gmail, GmailError, READ_SCOPE, SEND_SCOPE, randomSecret, hash, seal, unseal, parseMessage, rawEmail, unbase64 } from './gmail.mjs';

const now = () => new Date().toISOString(), id = () => crypto.randomUUID();
const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
const first = (db, sql, ...args) => stmt(db, sql, ...args).first();
const all = async (db, sql, ...args) => (await stmt(db, sql, ...args).all()).results;
const fail = (message, status = 400) => { throw new CrmError(message, status); };
const write = actor => { if (actor.role === 'viewer') fail('仅查看成员不能连接或操作邮箱。', 403); };
const validEmail = value => typeof value === 'string' && /^[a-z0-9._%+\-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value) && value.length <= 254;
const scopesOf = box => box.scopes.split(/\s+/);
const audit = (db, actor, action, entityId, summary) => stmt(db, 'INSERT INTO crm_audit (id,actor_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,?,?,?,?)', id(), actor.id, action, 'mailbox', entityId, summary, now());
export function mailConfig(env, origin) {
  const missing = ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'MAIL_ENCRYPTION_KEY'].filter(key => !env[key]);
  let redirectUri = env.GMAIL_REDIRECT_URI || origin + '/api/mail/callback';
  try { const url = new URL(redirectUri); if (url.origin !== origin || url.pathname !== '/api/mail/callback' || url.search || url.hash || (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))) throw Error(); }
  catch { missing.push('GMAIL_REDIRECT_URI'); redirectUri = origin + '/api/mail/callback'; }
  return { clientId: env.GMAIL_CLIENT_ID || '', clientSecret: env.GMAIL_CLIENT_SECRET || '', encryptionKey: env.MAIL_ENCRYPTION_KEY || '', redirectUri, missing, ready: !missing.length };
}
const configured = config => { if (!config.ready) fail('管理员尚未完成 Google 应用配置，请先查看接入设置。', 503); };
async function mailbox(db, actor) { return first(db, "SELECT * FROM crm_mailboxes WHERE owner_id=? AND provider='gmail'", actor.id); }
async function requireBox(db, actor) { const box = await mailbox(db, actor); if (!box) fail('请先连接你的 Gmail。', 409); return box; }
const publicBox = box => box && ({ id: box.id, email: box.email, status: box.status, canSend: scopesOf(box).includes(SEND_SCOPE), lastSync: box.last_sync, lastError: box.last_error });
export async function mailStatus(db, actor, config) {
  const box = actor.role !== 'viewer' ? await mailbox(db, actor) : null;
  const counts = box ? await first(db, "SELECT COUNT(*) AS total,SUM(CASE WHEN kind='inbound' AND handled_at IS NULL THEN 1 ELSE 0 END) AS pending FROM crm_mail_messages WHERE mailbox_id=?", box.id) : { total: 0, pending: 0 };
  return { provider: 'gmail', configured: config.ready, ...(actor.role === 'admin' ? { missing: config.missing, redirectUri: config.redirectUri } : {}), mailbox: publicBox(box), counts, canConnect: actor.role !== 'viewer' };
}
export async function beginOAuth(db, actor, config, send = false) {
  write(actor); configured(config);
  const state = randomSecret(), verifier = randomSecret(), stateHash = await hash(state);
  const scopes = [READ_SCOPE, ...(send ? [SEND_SCOPE] : [])].join(' ');
  await db.batch([stmt(db, 'DELETE FROM crm_mail_oauth_states WHERE expires_at<? OR owner_id=?', Date.now(), actor.id), stmt(db, 'INSERT INTO crm_mail_oauth_states (state_hash,owner_id,verifier_cipher,scopes,expires_at) VALUES (?,?,?,?,?)', stateHash, actor.id, await seal(verifier, config.encryptionKey, 'oauth:' + stateHash), scopes, Date.now() + 600000)]);
  const params = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code', scope: scopes, state, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', code_challenge: await hash(verifier), code_challenge_method: 'S256' });
  return { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params, state };
}
export async function completeOAuth(db, actor, config, params, cookieState, gmail = new Gmail(config)) {
  write(actor); configured(config);
  const state = params.get('state');
  if (!state || state.length > 200 || state !== cookieState) fail('授权校验未通过，请回到系统重新连接。', 403);
  const stateHash = await hash(state);
  const pending = await first(db, 'DELETE FROM crm_mail_oauth_states WHERE state_hash=? AND owner_id=? AND expires_at>? RETURNING *', stateHash, actor.id, Date.now());
  if (!pending) fail('授权已过期或已使用，请重新连接。', 403);
  if (params.has('error')) fail('你取消了 Google 授权，邮箱尚未连接。');
  const code = params.get('code'); if (!code || code.length > 4096) fail('Google 授权信息不完整，请重新连接。');
  const tokens = await gmail.token({ grant_type: 'authorization_code', code, redirect_uri: config.redirectUri, code_verifier: await unseal(pending.verifier_cipher, config.encryptionKey, 'oauth:' + stateHash) });
  const profile = await gmail.profile(tokens.access_token), email = String(profile.emailAddress || '').toLowerCase();
  if (!validEmail(email)) fail('Google 未返回有效邮箱地址。', 502);
  const scopes = String(tokens.scope || '').split(/\s+/);
  if (!scopes.includes(READ_SCOPE)) fail('需要允许读取 Gmail 邮件，才能同步达人往来。', 403);
  const previous = await mailbox(db, actor), other = await first(db, "SELECT owner_id FROM crm_mailboxes WHERE provider='gmail' AND email=?", email);
  if (other && other.owner_id !== actor.id) fail('这个邮箱已由另一位团队成员连接。', 409);
  if (previous && previous.email !== email) fail('请先断开原邮箱，再连接其他 Gmail 账号。', 409);
  const boxId = previous?.id || id();
  const previousToken = previous ? await unseal(previous.token_cipher, config.encryptionKey, 'token:' + boxId) : null;
  if (!tokens.refresh_token && !previousToken?.refresh_token) fail('未获得持续同步授权，请重新连接并允许访问。', 403);
  const encrypted = await seal({ access_token: tokens.access_token, refresh_token: tokens.refresh_token || previousToken.refresh_token, expires_at: Date.now() + (Number(tokens.expires_in) || 3600) * 1000 }, config.encryptionKey, 'token:' + boxId);
  const time = now();
  await db.batch([stmt(db, "INSERT INTO crm_mailboxes (id,owner_id,provider,email,token_cipher,scopes,status,created_at,updated_at) VALUES (?,?,'gmail',?,?,?,'connected',?,?) ON CONFLICT(owner_id,provider) DO UPDATE SET token_cipher=excluded.token_cipher,scopes=excluded.scopes,status='connected',last_error='',updated_at=excluded.updated_at", boxId, actor.id, email, encrypted, scopes.join(' '), time, time), audit(db, actor, 'mail.connect', boxId, '连接或重新授权 Gmail 邮箱')]);
  return { email };
}
async function accessToken(db, actor, box, config, gmail) {
  configured(config);
  if (box.status !== 'connected') fail('邮箱需要重新授权，请重新连接。', 401);
  const saved = await unseal(box.token_cipher, config.encryptionKey, 'token:' + box.id);
  if (saved.expires_at > Date.now() + 60000) return saved.access_token;
  try {
    const token = await gmail.token({ grant_type: 'refresh_token', refresh_token: saved.refresh_token });
    const encrypted = await seal({ access_token: token.access_token, refresh_token: token.refresh_token || saved.refresh_token, expires_at: Date.now() + (Number(token.expires_in) || 3600) * 1000 }, config.encryptionKey, 'token:' + box.id);
    const result = await stmt(db, "UPDATE crm_mailboxes SET token_cipher=?,updated_at=? WHERE id=? AND owner_id=? AND status='connected'", encrypted, now(), box.id, actor.id).run();
    if (result.meta.changes !== 1) fail('邮箱连接已变化，请刷新。', 409);
    return token.access_token;
  } catch (error) { if (error.details?.code === 'reauthorize') await stmt(db, "UPDATE crm_mailboxes SET status='reauthorize',last_error='reauthorize' WHERE id=? AND owner_id=?", box.id, actor.id).run(); throw error; }
}
async function availableCreators(db, actor) {
  return all(db, "SELECT DISTINCT c.* FROM crm_creators c LEFT JOIN crm_links l ON l.creator_id=c.id AND l.archived_at IS NULL WHERE c.email<>'' AND (?='admin' OR c.owner_id=? OR l.owner_id=?) ORDER BY c.email,c.id", actor.role, actor.id, actor.id);
}
async function recipient(db, actor, creatorId, projectId) {
  const creator = await first(db, 'SELECT * FROM crm_creators WHERE id=?', creatorId);
  if (!creator) fail('达人档案不存在。', 404);
  const link = projectId ? await first(db, 'SELECT * FROM crm_links WHERE creator_id=? AND project_id=? AND archived_at IS NULL', creatorId, projectId) : null;
  if (projectId && !link) fail('请先把达人关联到这个项目。');
  if (actor.role !== 'admin' && creator.owner_id !== actor.id && link?.owner_id !== actor.id) fail('只有对应负责人或管理员可以给这位达人发信。', 403);
  if (creator.do_not_contact) fail('这位达人已标记“不再联系”，不能发送邮件。', 403);
  if (!validEmail(creator.email)) fail('请先在达人档案填写有效的联系邮箱。');
  return { creator, link };
}
async function ownedMessage(db, actor, messageId) {
  const row = await first(db, 'SELECT m.* FROM crm_mail_messages m JOIN crm_mailboxes b ON b.id=m.mailbox_id WHERE m.id=? AND b.owner_id=?', messageId, actor.id);
  if (!row) fail('邮件不存在或无权查看。', 404); return row;
}
async function decodedMessage(row, config) {
  const payload = await unseal(row.payload_cipher, config.encryptionKey, 'message:' + row.mailbox_id + ':' + row.provider_id);
  return { id: row.id, creatorId: row.creator_id, kind: row.kind, occurredAt: row.occurred_at, handledAt: row.handled_at, ...payload };
}
async function syncMail(db, actor, box, config, gmail) {
  const lock = id(), lease = await stmt(db, "UPDATE crm_mailboxes SET sync_lock=?,sync_lock_until=? WHERE id=? AND owner_id=? AND status='connected' AND sync_lock_until<?", lock, Date.now() + 120000, box.id, actor.id, Date.now()).run();
  if (lease.meta.changes !== 1) fail('邮箱正在同步，请稍后刷新。', 409);
  let imported = 0, skipped = 0;
  try {
    const token = await accessToken(db, actor, box, config, gmail), creators = (await availableCreators(db, actor)).filter(c => validEmail(c.email));
    const fingerprint = await hash(creators.map(c => c.id + ':' + c.email).join('|'));
    let cursor; try { cursor = JSON.parse(box.sync_cursor || 'null'); } catch { /* restart a bounded scan */ }
    if (!cursor || cursor.fingerprint !== fingerprint) cursor = { fingerprint, chunk: 0, pageToken: '', after: Math.floor(Date.now() / 1000) - 30 * 86400, until: now() };
    const groups = []; let group = [], groupSize = 0;
    for (const creator of creators) {
      const size = encodeURIComponent(['from:', 'to:', 'cc:', 'bcc:'].map(prefix => prefix + creator.email).join(' ')).length;
      if (group.length && (group.length >= 25 || groupSize + size > 5800)) { groups.push(group); group = []; groupSize = 0; }
      group.push(creator); groupSize += size;
    }
    if (group.length) groups.push(group);
    const contacts = groups[cursor.chunk] || [];
    let complete = !contacts.length;
    if (contacts.length) {
      const query = `after:${cursor.after} {${contacts.flatMap(c => [`from:${c.email}`, `to:${c.email}`, `cc:${c.email}`, `bcc:${c.email}`]).join(' ')}}`;
      const result = await gmail.list(token, query, cursor.pageToken);
      const ids = (result.messages || []).slice(0, 20);
      const map = new Map(creators.map(c => [c.email.toLowerCase(), c]));
      for (let offset = 0; offset < ids.length; offset += 4) {
        const fetched = await Promise.allSettled(ids.slice(offset, offset + 4).map(m => gmail.message(token, m.id)));
        for (const outcome of fetched) {
          if (outcome.status === 'rejected') {
            const error = outcome.reason;
            if (error instanceof GmailError && ([404, 413].includes(error.providerStatus) || error.details?.code === 'message_too_large')) { skipped++; continue; }
            throw error;
          }
          const message = outcome.value;
          if (message.labelIds?.includes('DRAFT') || message.labelIds?.includes('TRASH') || message.labelIds?.includes('SPAM')) continue;
          const parsed = parseMessage(message, box.email), participants = parsed.kind === 'outbound' ? [...parsed.to, ...parsed.cc, ...parsed.bcc] : parsed.from;
          const matches = [...new Set(participants)].map(email => map.get(email)).filter(Boolean);
          if (!matches.length) continue;
          const cipher = await seal(parsed, config.encryptionKey, 'message:' + box.id + ':' + parsed.providerId);
          for (const creator of matches) {
            const inserted = await stmt(db, "INSERT OR IGNORE INTO crm_mail_messages (id,mailbox_id,creator_id,provider_id,thread_id,kind,payload_cipher,occurred_at,created_at) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM crm_mailboxes WHERE id=? AND owner_id=? AND sync_lock=? AND status='connected') AND EXISTS (SELECT 1 FROM crm_members WHERE id=? AND active=1 AND role<>'viewer')", id(), box.id, creator.id, parsed.providerId, parsed.threadId, parsed.kind, cipher, parsed.occurredAt, now(), box.id, actor.id, lock, actor.id).run();
            imported += inserted.meta.changes;
          }
        }
      }
      cursor.pageToken = result.nextPageToken || '';
      if (!cursor.pageToken) cursor.chunk++;
      complete = !cursor.pageToken && cursor.chunk >= groups.length;
    }
    const finishedAt = complete ? cursor.until : box.last_sync;
    const next = complete ? { fingerprint, chunk: 0, pageToken: '', after: Math.max(Math.floor(Date.parse(cursor.until) / 1000) - 120, Math.floor(Date.now() / 1000) - 30 * 86400), until: now() } : cursor;
    await stmt(db, "UPDATE crm_mailboxes SET sync_cursor=?,last_sync=?,last_error='',updated_at=? WHERE id=? AND sync_lock=?", JSON.stringify(next), finishedAt, now(), box.id, lock).run();
    // Only creator-related messages are retained. Old copies expire locally.
    await stmt(db, 'DELETE FROM crm_mail_messages WHERE mailbox_id=? AND occurred_at<?', box.id, new Date(Date.now() - 90 * 86400000).toISOString()).run();
    return { imported, skipped, complete, scannedContacts: groups.slice(0, cursor.chunk).reduce((sum, group) => sum + group.length, 0), totalContacts: creators.length, lastSync: finishedAt };
  } catch (error) {
    await stmt(db, "UPDATE crm_mailboxes SET last_error=?,status=CASE WHEN ?='reauthorize' THEN 'reauthorize' ELSE status END WHERE id=? AND sync_lock=?", error.details?.code || 'sync_failed', error.details?.code || '', box.id, lock).run();
    throw error;
  } finally { await stmt(db, 'UPDATE crm_mailboxes SET sync_lock=NULL,sync_lock_until=0 WHERE id=? AND sync_lock=?', box.id, lock).run(); }
}
async function draftView(row, config) {
  return { id: row.id, creatorId: row.creator_id, projectId: row.project_id, replyId: row.reply_id, status: row.status === 'sending' && Date.parse(row.updated_at) < Date.now() - 120000 ? 'unknown' : row.status, version: row.version, updatedAt: row.updated_at, lastError: row.last_error, ...await unseal(row.payload_cipher, config.encryptionKey, 'draft:' + row.id) };
}
async function saveDraft(db, actor, box, input, config) {
  const subject = String(input.subject || '').trim(), body = String(input.body || '').trim();
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) fail('请填写有效主题，最多 200 字。');
  if (!body || body.length > 20000) fail('请填写邮件正文，最多 20000 字。');
  const current = input.id ? await first(db, 'SELECT * FROM crm_mail_drafts WHERE id=? AND mailbox_id=?', input.id, box.id) : null;
  if (input.id && !current) fail('草稿不存在。', 404);
  if (current && !['draft', 'failed'].includes(current.status)) fail('这份草稿已发送或发送结果待核对，不能修改后重发。', 409);
  if (current && current.version !== input.version) fail('草稿已更新，请重新打开。', 409);
  if (current?.project_id && !await first(db,'SELECT id FROM crm_links WHERE creator_id=? AND project_id=? AND archived_at IS NULL',current.creator_id,current.project_id)) fail('草稿原项目关联已失效，请先恢复关联；原草稿内容和项目归属保留。',409);
  const { creator } = await recipient(db, actor, input.creatorId, input.projectId);
  let reply = null;
  if (input.replyId) { const original = await ownedMessage(db, actor, input.replyId); if (original.mailbox_id !== box.id || original.creator_id !== creator.id || original.kind !== 'inbound') fail('回复邮件与达人或邮箱不匹配。'); reply = await decodedMessage(original, config); }
  const draftId = current?.id || id(), payload = { from: box.email, to: creator.email, subject, body, ...(reply ? { threadId: reply.threadId, inReplyTo: reply.messageId, references: reply.references } : {}) };
  const cipher = await seal(payload, config.encryptionKey, 'draft:' + draftId), time = now();
  if (current) { const r = await stmt(db, `UPDATE crm_mail_drafts SET creator_id=?,project_id=?,reply_id=?,payload_cipher=?,status='draft',last_error='',version=version+1,updated_at=? WHERE id=? AND mailbox_id=? AND version=? AND status IN ('draft','failed')
    AND (project_id IS NULL OR EXISTS (SELECT 1 FROM crm_links l WHERE l.creator_id=crm_mail_drafts.creator_id AND l.project_id=crm_mail_drafts.project_id AND l.archived_at IS NULL))
    AND (?='' OR EXISTS (SELECT 1 FROM crm_links l WHERE l.creator_id=? AND l.project_id=? AND l.archived_at IS NULL))`, creator.id, input.projectId || null, input.replyId || null, cipher, time, draftId, box.id, input.version,input.projectId||'',creator.id,input.projectId||'').run(); if (r.meta.changes !== 1) fail('草稿或项目关联已变化，请重新打开；原草稿未修改。', 409); }
  else await stmt(db, 'INSERT INTO crm_mail_drafts (id,mailbox_id,creator_id,project_id,reply_id,payload_cipher,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)', draftId, box.id, creator.id, input.projectId || null, input.replyId || null, cipher, time, time).run();
  return draftView(await first(db, 'SELECT * FROM crm_mail_drafts WHERE id=?', draftId), config);
}
async function sendDraft(db, actor, box, input, config, gmail) {
  if (input.confirmed !== true) fail('请先预览收件人和正文，再确认发送。');
  if (!scopesOf(box).includes(SEND_SCOPE)) fail('请先开通 Gmail 人工发送授权。', 403);
  const row = await first(db, 'SELECT * FROM crm_mail_drafts WHERE id=? AND mailbox_id=?', input.id, box.id);
  if (!row) fail('草稿不存在。', 404);
  if (row.status === 'sent') return { sent: true, alreadySent: true };
  if (!['draft', 'failed'].includes(row.status)) fail('发送结果尚待核对，请到 Gmail 已发送中检查，勿重复发送。', 409);
  if (row.version !== input.version) fail('草稿已变化，请重新预览。', 409);
  const { creator, link } = await recipient(db, actor, row.creator_id, row.project_id);
  const draft = await draftView(row, config);
  if (draft.to !== creator.email || draft.from !== box.email) fail('达人邮箱或发件邮箱已变化，请重新编辑草稿。', 409);
  const token = await accessToken(db, actor, box, config, gmail);
  const messageId = `<${row.id}@creatordesk.local>`, raw = rawEmail({ ...draft, messageId });
  const locked = await stmt(db, `UPDATE crm_mail_drafts SET status='sending',version=version+1,updated_at=?
    WHERE id=? AND mailbox_id=? AND version=? AND status IN ('draft','failed')
    AND EXISTS (SELECT 1 FROM crm_creators WHERE id=? AND do_not_contact=0 AND email=?)
    AND EXISTS (SELECT 1 FROM crm_mailboxes WHERE id=? AND owner_id=? AND status='connected')
    AND (project_id IS NULL OR EXISTS (SELECT 1 FROM crm_links l WHERE l.creator_id=crm_mail_drafts.creator_id AND l.project_id=crm_mail_drafts.project_id AND l.archived_at IS NULL))
    AND EXISTS (SELECT 1 FROM crm_members m JOIN crm_creators c ON c.id=crm_mail_drafts.creator_id
      WHERE m.id=? AND m.active=1 AND m.role<>'viewer' AND (m.role='admin' OR c.owner_id=m.id
        OR EXISTS (SELECT 1 FROM crm_links l WHERE l.creator_id=c.id AND l.project_id=crm_mail_drafts.project_id AND l.owner_id=m.id AND l.archived_at IS NULL)))`, now(), row.id, box.id, row.version, creator.id, creator.email, box.id, actor.id, actor.id).run();
  if (locked.meta.changes !== 1) fail('草稿、邮箱、发送权限或联系限制已变化，请刷新后重新预览。', 409);
  let sent = null;
  try {
    sent = await gmail.send(token, raw, draft.threadId);
    if (!sent.id) throw new GmailError('发送结果暂时无法确认，请到 Gmail 已发送中核对。', 502, 'send_unknown');
    const time = now(), payload = { providerId: sent.id, threadId: sent.threadId || '', from: [box.email], to: [draft.to], cc: [], bcc: [], subject: draft.subject, body: draft.body, messageId, references: draft.references || '', attachments: [], truncated: false };
    const cipher = await seal(payload, config.encryptionKey, 'message:' + box.id + ':' + sent.id);
    const commands = [stmt(db, "UPDATE crm_mail_drafts SET status='sent',external_id=?,last_error='',updated_at=? WHERE id=? AND status='sending'", sent.id, time, row.id), stmt(db, "INSERT OR IGNORE INTO crm_mail_messages (id,mailbox_id,creator_id,provider_id,thread_id,kind,payload_cipher,occurred_at,created_at) VALUES (?,?,?,?,?,'outbound',?,?,?)", id(), box.id, creator.id, sent.id, sent.threadId || '', cipher, time, time), audit(db, actor, 'mail.send', box.id, '人工确认后发送 Gmail 邮件')];
    if (row.reply_id) commands.push(stmt(db, 'UPDATE crm_mail_messages SET handled_at=? WHERE id=? AND mailbox_id=?', time, row.reply_id, box.id));
    if (link) commands.push(stmt(db, "UPDATE crm_links SET status=CASE WHEN status IN ('待联系','待回复','待处理') THEN '待回复' ELSE status END,updated_at=?,version=version+1 WHERE id=? AND archived_at IS NULL", time, link.id));
    await db.batch(commands);
    return { sent: true };
  } catch (error) {
    const uncertain = Boolean(sent?.id) || error.details?.code === 'send_unknown';
    await stmt(db, "UPDATE crm_mail_drafts SET status=?,last_error=?,updated_at=? WHERE id=? AND status='sending'", uncertain ? 'unknown' : 'failed', uncertain ? 'send_unknown' : error.details?.code || 'send_failed', now(), row.id).run();
    if (uncertain) throw new GmailError('发送结果暂时无法确认，请到 Gmail 已发送中核对，勿重复发送。', 502, 'send_unknown');
    if (error.details?.code === 'reauthorize') await stmt(db, "UPDATE crm_mailboxes SET status='reauthorize',last_error='reauthorize' WHERE id=?", box.id).run();
    throw error;
  }
}
export async function mailOperation(db, actor, operation, input = {}, config, gmail = new Gmail(config)) {
  if (operation === 'status') return mailStatus(db, actor, config);
  write(actor);
  if (operation === 'connect') return beginOAuth(db, actor, config, input.send === true);
  const box = await requireBox(db, actor);
  if (operation === 'disconnect') {
    if (input.confirmed !== true) fail('请确认断开邮箱并清除本系统保存的邮件及草稿。');
    let saved; try { saved = await unseal(box.token_cipher, config.encryptionKey, 'token:' + box.id); } catch { /* local deletion must remain possible after a key failure */ }
    await db.batch([stmt(db, 'DELETE FROM crm_mail_oauth_states WHERE owner_id=?', actor.id), stmt(db, 'DELETE FROM crm_mailboxes WHERE id=? AND owner_id=?', box.id, actor.id), audit(db, actor, 'mail.disconnect', box.id, '断开 Gmail 并清除本系统中的邮件和草稿')]);
    const revoked = saved ? await gmail.revoke(saved.refresh_token || saved.access_token) : false;
    return { disconnected: true, revoked };
  }
  if (operation === 'sync') return syncMail(db, actor, box, config, gmail);
  if (operation === 'messages') {
    const offset = Math.max(0, Math.min(100000, Number(input.offset) || 0));
    const rows = await all(db, "SELECT * FROM crm_mail_messages WHERE mailbox_id=? AND (?='' OR creator_id=?) AND (? NOT IN ('inbound','outbound','pending') OR kind=CASE WHEN ?='outbound' THEN 'outbound' ELSE 'inbound' END) AND (?<>'pending' OR handled_at IS NULL) ORDER BY occurred_at DESC,id DESC LIMIT 51 OFFSET ?", box.id, input.creatorId || '', input.creatorId || '', input.kind || '', input.kind || '', input.kind || '', offset);
    return { items: await Promise.all(rows.slice(0, 50).map(row => decodedMessage(row, config))), nextOffset: rows.length > 50 ? offset + 50 : null };
  }
  if (operation === 'handled') { const row = await ownedMessage(db, actor, input.id); await stmt(db, 'UPDATE crm_mail_messages SET handled_at=? WHERE id=? AND mailbox_id=?', input.handled === false ? null : now(), row.id, box.id).run(); return { saved: true }; }
  if (operation === 'attachment') {
    const row = await ownedMessage(db, actor, input.messageId), message = await decodedMessage(row, config), file = message.attachments.find(a => a.id && a.id === input.attachmentId);
    if (!file) fail('附件不存在。', 404); if (file.size > 8_000_000) fail('附件超过 8MB，请在 Gmail 中打开。', 413);
    const token = await accessToken(db, actor, box, config, gmail), result = await gmail.attachment(token, row.provider_id, file.id);
    if (!result.data || result.data.length > 11_000_000) fail('附件无法下载，请在 Gmail 中打开。', 413);
    return { file, bytes: unbase64(result.data) };
  }
  if (operation === 'drafts') return { items: await Promise.all((await all(db, 'SELECT * FROM crm_mail_drafts WHERE mailbox_id=? ORDER BY updated_at DESC LIMIT 100', box.id)).map(row => draftView(row, config))) };
  if (operation === 'draft-save') return saveDraft(db, actor, box, input, config);
  if (operation === 'draft-send') return sendDraft(db, actor, box, input, config, gmail);
  if (operation === 'draft-delete') { const r = await stmt(db, "DELETE FROM crm_mail_drafts WHERE id=? AND mailbox_id=? AND status IN ('draft','failed')", input.id, box.id).run(); if (!r.meta.changes) fail('草稿不存在，或当前状态不能删除。', 409); return { deleted: true }; }
  fail('邮箱接口不存在。', 404);
}
