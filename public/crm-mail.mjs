export function createMailUI(h) {
  const { esc, glyph, action, badge, heading, empty, openModal, toast, dateTime } = h;
  let status = null, statusError = '', items = [], drafts = [], kind = 'pending', nextOffset = null, loading = false, loaded = false, syncing = false, syncText = '', error = '', requestId = 0;
  const creatorMessages = new Map(), messageCache = new Map(), draftCache = new Map();
  const box = () => status?.mailbox;
  const connected = () => box()?.status === 'connected';
  const creator = id => h.getData()?.creators.find(c => c.id === id);
  const project = id => h.getData()?.projects.find(p => p.id === id);
  const editable = c => h.canEdit(c) || h.getData().links.some(l => l.creator_id === c.id && h.canEdit(l));
  const gmailLink = message => `https://mail.google.com/mail/?authuser=${encodeURIComponent(box()?.email || '')}${message?.threadId ? '#all/' + encodeURIComponent(message.threadId) : ''}`;
  async function api(operation, input) {
    const url = '/api/mail/' + operation;
    const response = await fetch(input === undefined || operation === 'messages' ? url + (operation === 'messages' ? '?' + new URLSearchParams(input || {}) : '') : url, input === undefined || operation === 'messages' ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    let result; try { result = await response.json(); } catch { throw Error('邮箱服务暂时不可用，请稍后刷新。'); }
    if (!response.ok) { const error = Error(result.message || '邮箱操作未完成'); Object.assign(error, result, { status: response.status }); throw error; } return result;
  }
  const repaint = () => { if (['mail', 'settings', 'detail'].includes(h.getView())) h.render(); };
  async function loadStatus() {
    try { status = await api('status'); statusError = ''; }
    catch (e) { statusError = e.message; }
    const label = document.querySelector('#mailConnectionStatus');
    if (label) label.textContent = box() ? box().status === 'connected' ? 'Gmail 已连接' : 'Gmail 需要重新授权' : '邮箱尚未连接';
  }
  async function loadMessages(append = false) {
    if (!box() || loading) return;
    const request = ++requestId; loading = true; error = ''; repaint();
    try {
      if (kind === 'drafts') { const result = await api('drafts'); drafts = result.items; for (const d of drafts) draftCache.set(d.id, d); }
      else { const result = await api('messages', { kind, offset: append ? nextOffset : 0 }); if (request !== requestId) return; items = append ? [...items, ...result.items] : result.items; nextOffset = result.nextOffset; for (const m of result.items) messageCache.set(m.id, m); }
      loaded = true;
    } catch (e) { error = e.message; }
    finally { loading = false; repaint(); }
  }
  async function loadCreator(id, append = false) {
    if (!id || !box() || !status?.canConnect) return;
    const previous = creatorMessages.get(id);
    if (append && (!previous || previous.loading || previous.nextOffset === null)) return;
    const state = { items: previous?.items || [], nextOffset: append ? previous.nextOffset : null, loading: true, error: '' };
    creatorMessages.set(id, state);
    if (h.getView() === 'detail' && h.getSelectedId() === id) h.render();
    try {
      const result = await api('messages', { creatorId: id, offset: append ? state.nextOffset : 0 });
      if (creatorMessages.get(id) !== state) return;
      state.items = [...new Map((append ? [...state.items, ...result.items] : result.items).map(m => [m.id, m])).values()];
      state.nextOffset = result.nextOffset ?? null;
      for (const m of result.items) messageCache.set(m.id, m);
    } catch (e) { if (creatorMessages.get(id) === state) state.error = e.message; }
    finally {
      if (creatorMessages.get(id) === state) {
        state.loading = false;
        if (h.getView() === 'detail' && h.getSelectedId() === id) h.render();
      }
    }
  }
  const connectButton = (send = false) => action(box() ? send ? '开通人工发送' : '重新授权' : '连接 Gmail', `data-mail="connect" ${send ? 'data-send="true"' : ''}`, true);
  function setup() {
    const configuration = status?.configured ? '<div class="notice">Google 应用已配置。下一步点击“连接 Gmail”，由你在 Google 页面选择邮箱并授权。</div>' : `<div class="notice">Gmail 接口已准备好，正在等待 Google 应用配置。配置完成后，这里的连接按钮即可使用。</div>${h.isAdmin() ? `<dl class="mail-config"><div><dt>回调地址</dt><dd><code>${esc(status?.redirectUri || location.origin + '/api/mail/callback')}</code><button type="button" class="textbtn" data-mail="copy-redirect">复制地址</button></dd></div><div><dt>待配置项目</dt><dd>${esc(status?.missing?.filter(k => k !== 'MAIL_ENCRYPTION_KEY').join('、') || 'Google 应用凭证')}</dd></div></dl><ol class="policy-list"><li>在 Google Cloud 创建项目并启用 Gmail API。</li><li>配置 OAuth 同意页面，将自己的 Gmail 加入测试用户。</li><li>创建“Web 应用”客户端，填入上面的回调地址。</li><li>将 Client ID 和 Client Secret 配置到网站后台。</li></ol>` : '<p class="note">请联系系统管理员完成 Google 应用配置。</p>'}`;
    openModal('Gmail 接入设置', '邮箱由你在 Google 页面登录授权。', `${configuration}<p class="note">默认申请读取邮件权限；需要从系统发信时，再开通人工发送。外部应用处于 Google 测试模式时，授权通常需要每 7 天更新。</p><p class="note">飞书邮箱保留为后续接入项，当前未连接。</p><div class="formactions"><button type="button" data-close>关闭</button>${status?.configured && status?.canConnect ? connectButton() : ''}</div>`);
  }
  function settingsCard() {
    return `<section class="panel integration-card"><div class="integration-top"><div class="integration-brand">${glyph('mail')}</div><div><h2>邮箱连接</h2>${badge(box() ? box().status === 'connected' ? 'Gmail 已连接' : '需要重新授权' : status?.configured ? '等待连接 Gmail' : '等待 Google 应用配置', box()?.status === 'connected' ? '' : 'neutral')}</div></div><p>${box() ? esc(box().email) : '连接后，同步与你负责的达人相关的邮件往来。信件由同事撰写，原文仅连接邮箱的本人可见。'}</p><ul class="policy-list"><li>首次同步近 30 天往来；每次同步清理 90 天前的本地邮件。</li><li>系统草稿和邮件原文仅本人可见。</li><li>人工发送经过预览确认，并检查“不再联系”标记。</li></ul><div class="actions">${action('进入邮件工作台', 'data-nav="mail"')}${action('接入设置', 'data-mail="setup"')}${box() ? action('断开邮箱', 'data-mail="disconnect"') : status?.configured && status?.canConnect ? connectButton() : ''}</div>${statusError ? `<p class="form-error">${esc(statusError)}</p>` : ''}</section>`;
  }
  function row(m) {
    return `<article class="mail-row"><div class="mail-direction">${glyph(m.kind)}</div><div class="mail-row-main"><button type="button" class="textbtn mail-subject" data-mail="open" data-id="${m.id}">${esc(m.subject)}</button><div class="mail-meta"><span>${esc(creator(m.creatorId)?.name || '达人档案')} / ${m.kind === 'outbound' ? '已发出' : m.handledAt ? '收到 · 已处理' : '收到 · 待处理'}</span><span>${esc((m.kind === 'outbound' ? m.to : m.from).join(', '))}</span></div><p class="mail-excerpt">${esc(m.body.slice(0, 110) || '查看邮件详情')}</p></div><div class="mail-row-side"><time>${dateTime(m.occurredAt)}</time>${action('查看', `data-mail="open" data-id="${m.id}"`)}</div></article>`;
  }
  function render() {
    const title = heading('邮件工作台', '与你负责的达人往来集中在这里，邮件原文仅你可见。', connected() ? action('＋ 写邮件', 'data-mail="compose"', true) : '');
    if (statusError) return title + `<section class="panel"><div class="notice error">${esc(statusError)}</div>${action('重新加载', 'data-mail="reload"')}</section>`;
    if (!status) return title + '<div class="loading">正在读取邮箱连接状态…</div>';
    if (!status.canConnect) return title + `<section class="panel">${empty('当前账号为仅查看角色', '连接和操作邮箱需要团队成员或管理员角色。', '', '✉')}</section>`;
    if (!box()) return title + `<section class="panel mail-onboarding"><div class="mail-intro"><div class="empty-icon">${glyph('mail')}</div><h2>把每一次联系留在达人档案里</h2><p>在 Gmail 里写信，也可以在这里人工撰写、预览后发送。<br>系统按达人邮箱关联往来，不会自动生成开发信。</p></div><div class="mail-capabilities"><div><b>同步往来</b><span>已发送邮件和达人回复</span></div><div><b>人工跟进</b><span>保存草稿、回复和处理记录</span></div><div><b>个人邮箱</b><span>邮件原文与草稿仅你可见</span></div></div><div class="mail-start"><div><strong>${status.configured ? '可以连接你的 Gmail 了' : 'Google 应用待配置'}</strong><p>${status.configured ? '点击后前往 Google，选择你的邮箱并授权。' : '接口和页面已准备好，完成应用配置后即可授权。'}</p></div>${status.configured ? connectButton() : action('查看接入设置', 'data-mail="setup"', true)}</div></section>`;
    const statusBar = `<div class="mail-account"><div><strong>${esc(box().email)}</strong><p>${box().lastSync ? '最近完成同步 / ' + dateTime(box().lastSync) : '尚未完成首次同步'} · 仅同步达人相关邮件</p></div><div class="actions">${connected() ? action(syncing ? '同步中…' : '同步邮件', `data-mail="sync" ${syncing ? 'disabled' : ''}`, true) : connectButton()}<a class="record-link" href="${esc(gmailLink())}" target="_blank" rel="noopener noreferrer">打开 Gmail ${glyph('external')}</a></div></div>`;
    const notice = !connected() ? '<div class="notice error">Google 授权需要更新。已经同步的记录仍可查看，重新授权后才能继续收发。</div>' : box().lastError ? '<div class="notice error">上次同步未完成，以下显示已保存的记录。请重新同步或检查授权。</div>' : '';
    const draftLabels = { draft: '系统草稿', failed: '发送失败', sent: '已发送', sending: '发送中', unknown: '结果待核对' };
    const list = kind === 'drafts' ? drafts.map(d => `<article class="mail-row"><div class="mail-direction">${glyph('note')}</div><div class="mail-row-main"><button type="button" class="textbtn mail-subject" data-mail="draft-open" data-id="${d.id}">${esc(d.subject)}</button><div class="mail-meta"><span>${esc(creator(d.creatorId)?.name || '')} / ${esc(d.to)}</span><span>${draftLabels[d.status] || d.status}</span></div><p class="mail-excerpt">${esc(d.body.slice(0, 90))}</p></div><div class="mail-row-side"><time>${dateTime(d.updatedAt)}</time>${action(['draft', 'failed'].includes(d.status) ? '继续编辑' : '查看状态', `data-mail="draft-open" data-id="${d.id}"`)}${['draft','failed'].includes(d.status)?action('删除',`data-mail="draft-delete" data-id="${d.id}"`):''}</div></article>`).join('') : items.map(row).join('');
    return title + statusBar + notice + `<div class="top-filter mail-tabs" role="group" aria-label="邮件分类">${[['pending', '回复待处理'], ['inbound', '收到'], ['outbound', '发出'], ['all', '全部往来'], ['drafts', '系统草稿']].map(([key, label]) => `<button type="button" class="filter-pill ${kind === key ? 'active' : ''}" data-mail="filter" data-kind="${key}" aria-pressed="${kind === key}">${label}${key === 'pending' ? ' ' + (status.counts.pending || 0) : ''}</button>`).join('')}</div>${syncText ? `<p class="section-caption" role="status">${esc(syncText)}</p>` : ''}${error ? `<div class="notice error">${esc(error)} ${action('重新加载', 'data-mail="reload"')}</div>` : ''}<section class="panel mail-list">${loading && !list ? '<div class="loading">正在加载邮件…</div>' : list || empty(kind === 'drafts' ? '还没有系统草稿' : kind === 'pending' ? '暂无待处理回复' : '还没有同步的邮件', kind === 'drafts' ? '人工撰写后保存，草稿仅保存在系统中。' : '先为达人填写联系邮箱，再同步最近 30 天相关往来。', kind !== 'drafts' ? action('查看达人档案', 'data-nav="creators"') : action('写邮件', 'data-mail="compose"'), '✉')}</section>${nextOffset !== null && kind !== 'drafts' ? `<div class="mail-more">${action(loading ? '加载中…' : '加载更早邮件', `data-mail="more" ${loading ? 'disabled' : ''}`)}</div>` : ''}<p class="note">打开系统时每 2 分钟检查同步；关闭页面后暂停。不会更改 Gmail 的已读状态，也不会把收到回复直接判定为合作。</p>`;
  }
  function creatorPanel(c) {
    const messages = creatorMessages.get(c.id);
    let content = !box() ? '<p class="hint">连接 Gmail 后，这里会显示你与这位达人的已同步往来。</p>' : '<p class="hint">先填写达人的联系邮箱，系统才可以匹配邮件。</p>';
    if (box() && c.email) {
      const hasMore = messages?.nextOffset != null;
      content = messages?.items.length ? messages.items.map(row).join('') : messages?.error ? '' : !messages || messages.loading ? '<p class="hint">正在读取已同步往来…</p>' : '<p class="hint">暂无已同步往来。可以在邮件工作台同步邮件。</p>';
      if (messages?.error) content = `<div class="notice error">${esc(messages.error)} ${!hasMore ? action('重新加载', `data-mail="creator-reload" data-id="${c.id}"`) : ''}</div>` + content;
      if (hasMore) content += `<div class="mail-more">${action(messages.loading ? '加载中…' : messages.error ? '重试加载更早邮件' : '加载更早邮件', `data-mail="creator-more" data-id="${c.id}" ${messages.loading ? 'disabled' : ''}`)}</div>`;
    }
    return `<section class="panel timeline"><div class="panelhead"><div><h2>你的 Gmail 往来</h2><p class="section-caption">原文仅你可见；团队沟通摘要请手工记录。</p></div>${connected() && c.email && editable(c) && !c.do_not_contact ? action('写邮件', `data-mail="compose" data-creator="${c.id}"`) : action('邮箱设置', 'data-nav="mail"')}</div>${content}</section>`;
  }
  function compose(cId = '', draft = null, reply = null) {
    if (!connected()) { toast('请先连接或重新授权 Gmail。'); h.go('mail'); return; }
    if (draftScopeUnavailable(draft)) return blockedDraft(draft);
    const creators = h.getData().creators.filter(c => c.email && !c.do_not_contact && editable(c));
    if (!creators.length) { toast('请先为你负责的达人填写联系邮箱。'); h.go('creators'); return; }
    cId = draft?.creatorId || reply?.creatorId || cId || creators[0].id;
    const c = creators.find(c => c.id === cId); if (!c) return toast('这位达人当前不能联系，请检查负责人和联系限制。');
    const links = h.getData().links.filter(l => l.creator_id === cId && !l.archived_at && (h.canEdit(l) || h.canEdit(c)));
    const subject = draft?.subject || (reply ? /^re:/i.test(reply.subject) ? reply.subject : 'Re: ' + reply.subject : '');
    openModal(reply || draft?.replyId ? '回复达人' : '写邮件', '由你撰写，预览确认后才会发送。', `<form data-mail-form data-id="${draft?.id || ''}" data-version="${draft?.version || ''}" data-reply="${draft?.replyId || reply?.id || ''}"><div class="form-grid"><label class="formfield">达人<select name="creatorId" id="mailCreator" ${reply || draft?.replyId ? 'disabled' : ''}>${creators.map(c => `<option value="${c.id}" ${c.id === cId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>${reply || draft?.replyId ? `<input type="hidden" name="creatorId" value="${cId}">` : ''}</label><label class="formfield">关联项目<select name="projectId"><option value="">通用往来</option>${links.map(l => `<option value="${l.project_id}" ${l.project_id === draft?.projectId ? 'selected' : ''}>${esc(project(l.project_id)?.name)}</option>`).join('')}</select></label></div><dl class="mail-envelope"><div><dt>发件人</dt><dd>${esc(box().email)}</dd></div><div><dt>收件人</dt><dd>${esc(c.email)}</dd></div></dl><label class="formfield">邮件主题<input name="subject" required maxlength="200" value="${esc(subject)}" placeholder="填写你要发送的主题"></label><label class="formfield">正文<textarea name="body" required maxlength="20000" rows="11" placeholder="在这里撰写开发信或回复…">${esc(draft?.body || '')}</textarea></label><div id="formError" class="form-error" role="alert"></div><div class="formactions"><button type="submit" name="intent" value="save">保存系统草稿</button><button type="submit" class="primary" name="intent" value="preview">预览并发送</button></div><p class="note">系统草稿仅你可见。需要添加附件或复杂排版时，可<a class="record-link" target="_blank" rel="noopener noreferrer" href="${esc(gmailLink())}">在 Gmail 中撰写</a>，发送后再同步。</p></form>`);
  }
  function draftScopeUnavailable(draft) {
    if (!draft?.projectId) return false;
    const c=creator(draft.creatorId);
    return !h.getData().links.some(l=>l.creator_id===draft.creatorId && l.project_id===draft.projectId && !l.archived_at && (h.canEdit(l)||h.canEdit(c)));
  }
  function blockedDraft(draft) {
    openModal('草稿项目关联已失效','原项目和草稿内容保留，不会自动改成通用往来。',`<div class="notice error">这位达人已移出原项目，或合作权限已变化。请先在原项目核对并恢复关联，再继续编辑或发送。</div><dl class="mail-envelope"><div><dt>原项目</dt><dd>${esc(project(draft.projectId)?.name || '原项目已不可用')}</dd></div><div><dt>主题</dt><dd>${esc(draft.subject)}</dd></div></dl><div class="mail-body">${esc(draft.body)}</div><div class="formactions"><button type="button" data-close>关闭</button>${project(draft.projectId)?action('查看原项目',`data-mail="draft-project" data-project="${esc(draft.projectId)}"`):''}</div>`);
  }
  function preview(draft) {
    draftCache.set(draft.id, draft);
    if (draftScopeUnavailable(draft)) return blockedDraft(draft);
    openModal('确认发送', '核对收件人与正文，点击确认后会发送真实邮件。', `<dl class="mail-envelope"><div><dt>发件人</dt><dd>${esc(draft.from)}</dd></div><div><dt>收件人</dt><dd>${esc(draft.to)}</dd></div><div><dt>关联项目</dt><dd>${esc(project(draft.projectId)?.name || '通用往来')}</dd></div><div><dt>主题</dt><dd>${esc(draft.subject)}</dd></div></dl><div class="mail-body">${esc(draft.body)}</div><div id="formError" class="form-error" role="alert"></div>${!box()?.canSend ? '<div class="notice">邮箱当前只有读取权限。草稿已保存，开通人工发送后才能从系统发出。</div>' : ''}<div class="formactions">${action('返回编辑', `data-mail="draft-open" data-id="${draft.id}"`)}${box()?.canSend ? action('确认发送', `data-mail="send" data-id="${draft.id}"`, true) : connectButton(true)}</div>`);
  }
  function openMessage(m) {
    if (!m) return;
    openModal(m.subject, `${creator(m.creatorId)?.name || '达人'} / ${m.kind === 'outbound' ? '已发出' : '收到'} / ${dateTime(m.occurredAt)}`, `<dl class="mail-envelope"><div><dt>发件人</dt><dd>${esc(m.from.join(', '))}</dd></div><div><dt>收件人</dt><dd>${esc(m.to.join(', '))}</dd></div>${m.cc.length ? `<div><dt>抄送</dt><dd>${esc(m.cc.join(', '))}</dd></div>` : ''}</dl><div class="mail-body">${esc(m.body || '这封邮件没有可显示的纯文本正文。')}</div>${m.truncated ? '<p class="note">部分正文未能显示，完整内容请在 Gmail 查看。</p>' : ''}${m.attachments.length ? `<div class="mail-attachments">${m.attachments.map(a => a.id && a.size <= 8000000 ? `<a class="record-link" href="/api/mail/attachment?${new URLSearchParams({ messageId: m.id, attachmentId: a.id })}">${glyph('data')}${esc(a.filename)} <span class="hint">${Math.ceil(a.size / 1024)} KB</span></a>` : `<span class="hint">${esc(a.filename)} / 请在 Gmail 打开</span>`).join('')}</div>` : ''}<div class="formactions"><a class="record-link" href="${esc(gmailLink(m))}" target="_blank" rel="noopener noreferrer">在 Gmail 打开 ${glyph('external')}</a>${m.kind === 'inbound' ? action(m.handledAt ? '标记为待处理' : '标记已处理', `data-mail="handled" data-id="${m.id}"`) : ''}${m.kind === 'inbound' && connected() && !creator(m.creatorId)?.do_not_contact && editable(creator(m.creatorId)) ? action('回复', `data-mail="reply" data-id="${m.id}"`, true) : ''}</div>`);
  }
  async function sync(full = false) {
    if (!connected() || syncing) return;
    syncing = true; syncText = '正在同步达人相关邮件…'; repaint(); let imported = 0, skipped = 0, complete = false;
    try {
      for (let i = 0; i < (full ? 100 : 1); i++) {
        const result = await api('sync', {}); imported += result.imported; skipped += result.skipped || 0; complete = result.complete;
        syncText = `已检查 ${result.scannedContacts} / ${result.totalContacts} 位达人的邮箱，新增 ${imported} 条往来${skipped ? `，跳过 ${skipped} 封，请在 Gmail 查看这些邮件` : ''}${complete ? '。' : '…'}`; repaint();
        if (complete || !connected()) break;
      }
      if (!complete) syncText += ' 可继续同步。';
      await loadStatus(); if (h.getView() === 'mail') await loadMessages(); if (h.getView() === 'detail') await loadCreator(h.getSelectedId());
    } catch (e) { error = e.message; syncText = `本次已新增 ${imported} 条${skipped ? `，跳过 ${skipped} 封，请在 Gmail 查看这些邮件` : ''}；同步未完成。`; await loadStatus(); if (full) toast(e.message); }
    finally { syncing = false; repaint(); }
  }
  function showError(e) { const el = document.querySelector('#formError'); if (el) el.textContent = e.message; else toast(e.message); }
  document.addEventListener('click', async event => {
    const button = event.target.closest('[data-mail]'); if (!button || h.isBusy()) return;
    const { mail: command, id, kind: nextKind } = button.dataset;
    try {
      if (command === 'setup') setup();
      if (command === 'copy-redirect') { await navigator.clipboard.writeText(status?.redirectUri || location.origin + '/api/mail/callback'); toast('回调地址已复制'); }
      if (command === 'connect') { button.disabled = true; const result = await api('connect', { send: button.dataset.send === 'true' }); location.assign(result.url); }
      if (command === 'reload') { await loadStatus(); loaded = false; if (box()) await loadMessages(); else repaint(); }
      if (command === 'filter' && !loading) { kind = nextKind; items = []; nextOffset = null; await loadMessages(); }
      if (command === 'more' && !loading) await loadMessages(true);
      if (command === 'creator-more') await loadCreator(id, true);
      if (command === 'creator-reload') await loadCreator(id);
      if (command === 'sync') await sync(true);
      if (command === 'compose') compose(button.dataset.creator);
      if (command === 'draft-project') { document.querySelector('#modal').close(); h.go('project',button.dataset.project); }
      if (command === 'open') openMessage(messageCache.get(id));
      if (command === 'reply') { const message = messageCache.get(id); compose(message.creatorId, null, message); }
      if (command === 'handled') { const m = messageCache.get(id); await api('handled', { id, handled: !m.handledAt }); m.handledAt = m.handledAt ? null : new Date().toISOString(); document.querySelector('#modal').close(); await loadStatus(); await loadMessages(); if (h.getView() === 'detail') await loadCreator(m.creatorId); toast(m.handledAt ? '已标记处理，不会改变 Gmail 的已读状态' : '已标记为待处理'); }
      if (command === 'draft-open') { const draft = draftCache.get(id); if (!draft) return; if (['draft', 'failed'].includes(draft.status)) compose(draft.creatorId, draft); else openModal('邮件状态', draft.status === 'sent' ? '这封邮件已发送，不会重复发送。' : '发送结果需要核对，请先查看 Gmail 已发送。', `<h3>${esc(draft.subject)}</h3><p class="plain-note">${esc(draft.body)}</p><div class="formactions"><a class="record-link" target="_blank" rel="noopener noreferrer" href="${esc(gmailLink())}">打开 Gmail ${glyph('external')}</a><button type="button" data-close>关闭</button></div>`); }
      if (command === 'send') { const draft = draftCache.get(id); if (draftScopeUnavailable(draft)) return blockedDraft(draft); h.setBusy(true); button.disabled = true; button.textContent = '正在发送…'; try { await api('draft-send', { id, version: draft.version, confirmed: true }); document.querySelector('#modal').close(); loaded = false; await loadStatus(); await h.refresh(false); if (h.getView() === 'mail') await loadMessages(); if (h.getView() === 'detail') await loadCreator(draft.creatorId); toast('邮件已发送，并保存往来记录'); } catch (e) { showError(e); button.disabled = true; button.textContent = e.code === 'send_unknown' ? '请到 Gmail 核对' : '请关闭后重新打开草稿'; } finally { h.setBusy(false); repaint(); } }
      if (command === 'draft-delete') openModal('删除系统草稿', '只删除尚未发送的系统草稿。', `<p class="plain-note">${esc(draftCache.get(id)?.subject || '')}</p><div id="formError" class="form-error" role="alert"></div><div class="formactions"><button type="button" data-close>取消</button><button type="button" class="danger-button" data-mail="draft-delete-confirm" data-id="${id}">确认删除</button></div>`);
      if (command === 'draft-delete-confirm') { await api('draft-delete', { id }); draftCache.delete(id); document.querySelector('#modal').close(); await loadMessages(); toast('系统草稿已删除'); }
      if (command === 'disconnect') openModal('断开 Gmail', '撤销 Google 授权，并清除本系统中的邮箱连接、同步邮件和系统草稿。', `<p class="plain-note">达人档案、项目和同事手工记录的沟通摘要会保留。Gmail 内的原始邮件不会被删除。</p><div id="formError" class="form-error" role="alert"></div><div class="formactions"><button type="button" data-close>取消</button><button type="button" class="danger-button" data-mail="disconnect-confirm">确认断开并清除</button></div>`);
      if (command === 'disconnect-confirm') { h.setBusy(true); button.disabled = true; try { const result = await api('disconnect', { confirmed: true }); items = []; drafts = []; messageCache.clear(); draftCache.clear(); creatorMessages.clear(); loaded = false; document.querySelector('#modal').close(); await loadStatus(); repaint(); if (result.revoked) toast('邮箱已断开，本系统中的邮件与草稿已清除'); else openModal('邮箱已断开', '本系统中的邮件与草稿已清除。', '<p class="plain-note">暂未确认 Google 授权是否撤销。你可以在 Google 账号的第三方连接中移除 CreatorDesk。</p><div class="formactions"><a class="record-link" href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer">查看 Google 授权</a><button type="button" data-close>关闭</button></div>'); } finally { h.setBusy(false); } }
    } catch (e) { showError(e); button.disabled = false; }
  });
  document.addEventListener('change', event => { if (event.target.id === 'mailCreator') { const f = event.target.form, values = Object.fromEntries(new FormData(f)); compose(values.creatorId, { ...values, id: f.dataset.id || undefined, version: Number(f.dataset.version) || undefined, projectId: '' }); } });
  document.addEventListener('submit', async event => {
    const form = event.target; if (!form.hasAttribute('data-mail-form')) return; event.preventDefault(); if (h.isBusy()) return;
    h.setBusy(true); const buttons = [...form.querySelectorAll('[type="submit"]')]; buttons.forEach(b => b.disabled = true);
    try { const saved = draftCache.get(form.dataset.id); if (draftScopeUnavailable(saved)) return blockedDraft(saved); const input = Object.fromEntries(new FormData(form)); if (form.dataset.id) Object.assign(input, { id: form.dataset.id, version: Number(form.dataset.version) }); if (form.dataset.reply) input.replyId = form.dataset.reply; const draft = await api('draft-save', input); draftCache.set(draft.id, draft); loaded = false; if (event.submitter?.value === 'preview') preview(draft); else { document.querySelector('#modal').close(); toast('系统草稿已保存，仅你可见'); if (h.getView() === 'mail') await loadMessages(); } }
    catch (e) { showError(e); buttons.forEach(b => b.disabled = false); }
    finally { h.setBusy(false); }
  });
  setInterval(() => { if (!document.hidden && !h.isBusy()) void sync(false); }, 120000);
  function afterRender() { if (h.getView() === 'mail' && box() && !loaded && !loading && !error) queueMicrotask(() => loadMessages()); }
  function handleReturn() { const url = new URL(location.href), result = url.searchParams.get('gmail'); if (result) { toast(result === 'connected' ? 'Gmail 已连接，可以开始同步往来' : result); url.searchParams.delete('gmail'); history.replaceState(null, '', url.pathname + url.search + url.hash); } }
  return { render, settingsCard, creatorPanel, loadStatus, loadCreator, afterRender, handleReturn };
}
