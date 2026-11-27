export function createMailUI(h) {
  const { esc, glyph, action, badge, heading, empty, openModal, toast, dateTime } = h;
  let status = null, statusError = '', activeProvider = '', items = [], drafts = [], kind = 'pending', nextOffset = null, loading = false, loaded = false, syncing = false, syncText = '', error = '', requestId = 0;
  let mailboxGeneration = 0, statusRequestId = 0;
  const creatorMessages = new Map(), messageCache = new Map(), draftCache = new Map();
  const providerLabel = p => p === 'feishu' ? '飞书邮箱' : 'Gmail';
  const providerInfo = p => {
    if (status?.providers?.[p]) return status.providers[p];
    if (p === 'gmail' && status) return { id: 'gmail', label: 'Gmail', configured: !!status.configured, missing: status.missing, redirectUri: status.redirectUri, mailbox: status.mailbox?.provider === 'feishu' ? null : status.mailbox, webmailUrl: 'https://mail.google.com/mail/' };
    return { id: p, label: providerLabel(p), configured: false, missing: p === 'feishu' ? ['FEISHU_APP_ID', 'FEISHU_APP_SECRET'] : ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET'], redirectUri: location.origin + '/api/mail/callback', mailbox: null, webmailUrl: p === 'feishu' ? 'https://mail.feishu.cn' : 'https://mail.google.com/mail/' };
  };
  const box = () => activeProvider && status?.providers?.[activeProvider]
    ? status.providers[activeProvider].mailbox || null
    : status?.mailbox && (!activeProvider || !status.mailbox.provider || status.mailbox.provider === activeProvider) ? status.mailbox : null;
  const currentProvider = () => box()?.provider || activeProvider || status?.provider || 'gmail';
  const currentLabel = () => providerLabel(currentProvider());
  const connected = () => box()?.status === 'connected';
  const creator = id => h.getData()?.creators.find(c => c.id === id);
  const project = id => h.getData()?.projects.find(p => p.id === id);
  const editable = c => h.canEdit(c) || h.getData().links.some(l => l.creator_id === c.id && h.canEdit(l));
  const webmailLink = (message, provider = currentProvider()) => {
    if (provider === 'feishu') return providerInfo('feishu').webmailUrl || 'https://mail.feishu.cn';
    return `https://mail.google.com/mail/?authuser=${encodeURIComponent(box()?.email || '')}${message?.threadId ? '#all/' + encodeURIComponent(message.threadId) : ''}`;
  };
  async function api(operation, input) {
    const url = '/api/mail/' + operation;
    const isRead = input === undefined || ['status', 'messages', 'drafts'].includes(operation);
    const qs = isRead && input && Object.keys(input).length ? '?' + new URLSearchParams(Object.entries(input).filter(([, v]) => v !== undefined && v !== '')) : '';
    const response = await fetch(url + qs, isRead ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    let result; try { result = await response.json(); } catch { throw Error('邮箱服务暂时不可用，请稍后刷新。'); }
    if (!response.ok) { const error = Error(result.message || '邮箱操作未完成'); Object.assign(error, result, { status: response.status }); throw error; } return result;
  }
  const repaint = () => { if (['mail', 'settings', 'detail'].includes(h.getView())) h.render(); };
  const mailboxScope = () => { const b = box(); return b ? `${b.provider || currentProvider()}:${b.id || b.email || ''}` : ''; };
  function resetMailboxView() {
    mailboxGeneration++; requestId++;
    items = []; drafts = []; nextOffset = null; loaded = false; loading = false;
    syncing = false; syncText = ''; error = '';
    creatorMessages.clear(); messageCache.clear(); draftCache.clear();
  }
  async function loadStatus() {
    const request = ++statusRequestId, provider = activeProvider;
    try {
      const next = await api('status', provider ? { provider } : undefined);
      if (request !== statusRequestId || provider !== activeProvider) return;
      const previousScope = mailboxScope();
      status = next;
      if (!activeProvider && status?.mailbox?.provider) activeProvider = status.mailbox.provider;
      if (previousScope !== mailboxScope()) resetMailboxView();
      statusError = '';
    }
    catch (e) { if (request !== statusRequestId || provider !== activeProvider) return; statusError = e.message; }
    const label = document.querySelector('#mailConnectionStatus');
    if (label) {
      const b = box();
      label.textContent = b ? b.status === 'connected' ? `${providerLabel(b.provider)}已连接` : `${providerLabel(b.provider)}需要重新授权` : '邮箱尚未连接';
    }
  }
  async function loadMessages(append = false) {
    if (!box() || loading) return;
    const request = ++requestId, generation = mailboxGeneration, scope = mailboxScope(), requestedKind = kind;
    const current = () => request === requestId && generation === mailboxGeneration && scope === mailboxScope();
    const prov = box().provider;
    loading = true; error = ''; repaint();
    try {
      if (requestedKind === 'drafts') { const result = await api('drafts', prov ? { provider: prov } : undefined); if (!current()) return; drafts = result.items; for (const d of drafts) draftCache.set(d.id, d); }
      else { const result = await api('messages', { ...(prov ? { provider: prov } : {}), kind: requestedKind, offset: append ? nextOffset : 0 }); if (!current()) return; items = append ? [...items, ...result.items] : result.items; nextOffset = result.nextOffset; for (const m of result.items) messageCache.set(m.id, m); }
      loaded = true;
    } catch (e) { if (current()) error = e.message; }
    finally { if (current()) { loading = false; repaint(); } }
  }
  async function loadCreator(id, append = false) {
    if (!id || !box() || !status?.canConnect) return;
    const previous = creatorMessages.get(id);
    if (append && (!previous || previous.loading || previous.nextOffset === null)) return;
    const state = { items: previous?.items || [], nextOffset: append ? previous.nextOffset : null, loading: true, error: '' };
    const generation = mailboxGeneration, scope = mailboxScope();
    const current = () => generation === mailboxGeneration && scope === mailboxScope() && creatorMessages.get(id) === state;
    creatorMessages.set(id, state);
    if (h.getView() === 'detail' && h.getSelectedId() === id) h.render();
    const prov = box().provider;
    try {
      const result = await api('messages', { ...(prov ? { provider: prov } : {}), creatorId: id, offset: append ? state.nextOffset : 0 });
      if (!current()) return;
      state.items = [...new Map((append ? [...state.items, ...result.items] : result.items).map(m => [m.id, m])).values()];
      state.nextOffset = result.nextOffset ?? null;
      for (const m of result.items) messageCache.set(m.id, m);
    } catch (e) { if (current()) state.error = e.message; }
    finally {
      if (current()) {
        state.loading = false;
        if (h.getView() === 'detail' && h.getSelectedId() === id) h.render();
      }
    }
  }
  const connectButton = (send = false, provider = currentProvider(), primary = true) => {
    const info = providerInfo(provider);
    const label = info.mailbox ? (send ? '开通人工发送' : '重新授权') : `连接${providerLabel(provider)}`;
    return action(label, `data-mail="connect" data-provider="${esc(provider)}" ${send ? 'data-send="true"' : ''}`, primary);
  };
  function setup(provider = 'feishu') {
    const p = provider === 'gmail' ? 'gmail' : 'feishu';
    const info = providerInfo(p);
    const redirect = info.redirectUri || location.origin + '/api/mail/callback';
    if (p === 'feishu') {
      const configuration = info.configured
        ? '<div class="notice">飞书应用已配置。点击下方“连接飞书邮箱”，前往飞书完成本人授权即可同步往来。</div>'
        : `<div class="notice">飞书邮箱接口已内置，等待配置飞书自建应用凭证。</div>${h.isAdmin() ? `<dl class="mail-config"><div><dt>重定向 URL</dt><dd><code>${esc(redirect)}</code><button type="button" class="textbtn" data-mail="copy-redirect" data-provider="feishu">复制地址</button></dd></div><div><dt>待配置环境变量</dt><dd>${esc(info.missing?.filter(k => k !== 'MAIL_ENCRYPTION_KEY').join('、') || 'FEISHU_APP_ID、FEISHU_APP_SECRET')}</dd></div></dl><ol class="policy-list"><li>在 <a class="record-link" href="https://open.feishu.cn/app" target="_blank" rel="noopener noreferrer">飞书开发者后台</a> 创建企业自建应用，在「安全设置 → 重定向 URL」填入上方地址。</li><li>在「权限管理」开通：<code>offline_access</code>、<code>contact:user.email:readonly</code>、<code>mail:user_mailbox.message:readonly</code>、<code>mail:user_mailbox.message.subject:read</code>、<code>mail:user_mailbox.message.body:read</code>、<code>mail:user_mailbox.message.address:read</code>（系统发信需额外开通 <code>mail:user_mailbox.message:send</code>）。</li><li>创建应用版本并发布上线，使权限生效。</li><li>将 <code>FEISHU_APP_ID</code> 与 <code>FEISHU_APP_SECRET</code> 配置到网站环境变量（国际版 Lark 可设置 <code>FEISHU_DOMAIN=lark</code>）。</li></ol>` : '<p class="note">请联系系统管理员完成飞书应用配置。</p>'}`;
      openModal('飞书邮箱接入设置', '由你在飞书页面登录授权本人邮箱。', `${configuration}<div class="formactions"><button type="button" data-close>关闭</button>${info.configured && status?.canConnect ? connectButton(false, 'feishu', true) : ''}</div>`);
      return;
    }
    const configuration = info.configured ? '<div class="notice">Google 应用已配置。下一步点击“连接 Gmail”，由你在 Google 页面选择邮箱并授权。</div>' : `<div class="notice">Gmail 接口已准备好，正在等待 Google 应用配置。配置完成后，这里的连接按钮即可使用。</div>${h.isAdmin() ? `<dl class="mail-config"><div><dt>回调地址</dt><dd><code>${esc(redirect)}</code><button type="button" class="textbtn" data-mail="copy-redirect" data-provider="gmail">复制地址</button></dd></div><div><dt>待配置项目</dt><dd>${esc(info.missing?.filter(k => k !== 'MAIL_ENCRYPTION_KEY').join('、') || 'Google 应用凭证')}</dd></div></dl><ol class="policy-list"><li>在 Google Cloud 创建项目并启用 Gmail API。</li><li>配置 OAuth 同意页面，将自己的 Gmail 加入测试用户。</li><li>创建“Web 应用”客户端，填入上面的回调地址。</li><li>将 Client ID 和 Client Secret 配置到网站后台。</li></ol>` : '<p class="note">请联系系统管理员完成 Google 应用配置。</p>'}`;
    openModal('Gmail 接入设置', '邮箱由你在 Google 页面登录授权。', `${configuration}<p class="note">默认申请读取权限，需要发信时再开通人工发送。测试模式下授权需每 7 天更新。</p><div class="formactions"><button type="button" data-close>关闭</button>${info.configured && status?.canConnect ? connectButton(false, 'gmail', true) : ''}</div>`);
  }
  function providerRow(p) {
    const info = providerInfo(p), b = info.mailbox;
    const statusText = b ? (b.status === 'connected' ? '已连接' : '需要重新授权') : info.configured ? '可连接' : '待配置';
    const primaryAction = b
      ? (b.status === 'connected' ? action('断开', `data-mail="disconnect" data-provider="${p}"`) : connectButton(false, p, true))
      : info.configured && status?.canConnect
        ? connectButton(false, p, p === 'feishu')
        : action('接入设置', `data-mail="setup" data-provider="${p}"`, p === 'feishu');
    return `<div class="mail-provider-row"><div class="mail-provider-meta"><strong>${esc(providerLabel(p))}</strong>${badge(statusText, b?.status === 'connected' ? '' : 'neutral')}${b ? `<span class="hint">${esc(b.email)}</span>` : ''}</div><div class="actions">${info.configured || b ? action('接入设置', `data-mail="setup" data-provider="${p}"`) : ''}${primaryAction}</div></div>`;
  }
  function settingsCard() {
    return `<section class="panel integration-card"><div class="integration-top"><div class="integration-brand">${glyph('mail')}</div><div><h2>邮箱连接</h2>${badge(box() ? `${currentLabel()}已连接` : '未连接', box()?.status === 'connected' ? '' : 'neutral')}</div></div><div class="mail-provider-list">${providerRow('feishu')}${providerRow('gmail')}</div><div class="actions">${action('进入邮件工作台', 'data-nav="mail"')}</div>${statusError ? `<p class="form-error">${esc(statusError)}</p>` : ''}</section>`;
  }
  function row(m) {
    return `<article class="mail-row"><div class="mail-direction">${glyph(m.kind)}</div><div class="mail-row-main"><button type="button" class="textbtn mail-subject" data-mail="open" data-id="${m.id}">${esc(m.subject)}</button><div class="mail-meta"><span>${esc(creator(m.creatorId)?.name || '达人档案')} / ${m.kind === 'outbound' ? '已发出' : m.handledAt ? '收到 · 已处理' : '收到 · 待处理'}</span><span>${esc((m.kind === 'outbound' ? m.to : m.from).join(', '))}</span></div><p class="mail-excerpt">${esc(m.body.slice(0, 110) || '查看邮件详情')}</p></div><div class="mail-row-side"><time>${dateTime(m.occurredAt)}</time>${action('查看', `data-mail="open" data-id="${m.id}"`)}</div></article>`;
  }
  function render() {
    const title = heading('邮件工作台', '', connected() ? action('＋ 写邮件', 'data-mail="compose"', true) : '');
    if (statusError) return title + `<section class="panel"><div class="notice error">${esc(statusError)}</div>${action('重新加载', 'data-mail="reload"')}</section>`;
    if (!status) return title + '<div class="loading">正在读取邮箱连接状态…</div>';
    if (!status.canConnect) return title + `<section class="panel">${empty('当前账号为仅查看角色', '连接和操作邮箱需要团队成员或管理员角色。', '', '✉')}</section>`;
    if (!box()) return title + `<section class="panel mail-onboarding"><div class="mail-provider-list">${providerRow('feishu')}${providerRow('gmail')}</div></section>`;
    const prov = currentProvider(), label = currentLabel();
    const bothConnected = status?.providers?.feishu?.mailbox && status?.providers?.gmail?.mailbox;
    const switcher = bothConnected ? `<div class="top-filter mail-tabs" role="group" aria-label="切换邮箱">${['feishu', 'gmail'].map(p => `<button type="button" class="filter-pill ${prov === p ? 'active' : ''}" data-mail="switch-provider" data-provider="${p}" aria-pressed="${prov === p}">${providerLabel(p)}</button>`).join('')}</div>` : '';
    const statusBar = `<div class="mail-account"><div><strong>${esc(box().email)}</strong> ${badge(label, 'neutral')}<p>${box().lastSync ? '最近同步 ' + dateTime(box().lastSync) : '尚未同步'}</p></div><div class="actions">${connected() ? action(syncing ? '同步中…' : '同步邮件', `data-mail="sync" ${syncing ? 'disabled' : ''}`, true) : connectButton(false, prov, true)}${action('接入设置', `data-mail="setup" data-provider="${prov}"`)}<a class="record-link" href="${esc(webmailLink())}" target="_blank" rel="noopener noreferrer">打开${esc(label)} ${glyph('external')}</a></div></div>`;
    const notice = !connected() ? `<div class="notice error">${esc(label)}授权需要更新。已经同步的记录仍可查看，重新授权后才能继续收发。</div>` : box().lastError ? '<div class="notice error">上次同步未完成，以下显示已保存的记录。请重新同步或检查授权。</div>' : '';
    const draftLabels = { draft: '系统草稿', failed: '发送失败', sent: '已发送', sending: '发送中', unknown: '结果待核对' };
    const list = kind === 'drafts' ? drafts.map(d => `<article class="mail-row"><div class="mail-direction">${glyph('note')}</div><div class="mail-row-main"><button type="button" class="textbtn mail-subject" data-mail="draft-open" data-id="${d.id}">${esc(d.subject)}</button><div class="mail-meta"><span>${esc(creator(d.creatorId)?.name || '')} / ${esc(d.to)}</span><span>${draftLabels[d.status] || d.status}</span></div><p class="mail-excerpt">${esc(d.body.slice(0, 90))}</p></div><div class="mail-row-side"><time>${dateTime(d.updatedAt)}</time>${action(['draft', 'failed'].includes(d.status) ? '继续编辑' : '查看状态', `data-mail="draft-open" data-id="${d.id}"`)}${['draft','failed'].includes(d.status)?action('删除',`data-mail="draft-delete" data-id="${d.id}"`):''}</div></article>`).join('') : items.map(row).join('');
    return title + switcher + statusBar + notice + `<div class="top-filter mail-tabs" role="group" aria-label="邮件分类">${[['pending', '回复待处理'], ['inbound', '收到'], ['outbound', '发出'], ['all', '全部往来'], ['drafts', '系统草稿']].map(([key, tabLabel]) => `<button type="button" class="filter-pill ${kind === key ? 'active' : ''}" data-mail="filter" data-kind="${key}" aria-pressed="${kind === key}">${tabLabel}${key === 'pending' ? ' ' + (status.counts.pending || 0) : ''}</button>`).join('')}</div>${syncText ? `<p class="section-caption" role="status">${esc(syncText)}</p>` : ''}${error ? `<div class="notice error">${esc(error)} ${action('重新加载', 'data-mail="reload"')}</div>` : ''}<section class="panel mail-list">${loading && !list ? '<div class="loading">正在加载邮件…</div>' : list || empty(kind === 'drafts' ? '还没有系统草稿' : kind === 'pending' ? '暂无待处理回复' : '还没有同步的邮件', kind === 'drafts' ? '人工撰写后保存，草稿仅保存在系统中。' : '先为达人填写联系邮箱，再同步最近 30 天相关往来。', kind !== 'drafts' ? action('查看达人档案', 'data-nav="creators"') : action('写邮件', 'data-mail="compose"'), '✉')}</section>${nextOffset !== null && kind !== 'drafts' ? `<div class="mail-more">${action(loading ? '加载中…' : '加载更早邮件', `data-mail="more" ${loading ? 'disabled' : ''}`)}</div>` : ''}`;
  }
  function creatorPanel(c) {
    const messages = creatorMessages.get(c.id), label = box() ? currentLabel() : '邮箱';
    let content = !box() ? '<p class="hint">连接飞书邮箱或 Gmail 后，这里会显示你与这位达人的已同步往来。</p>' : '<p class="hint">先填写达人的联系邮箱，系统才可以匹配邮件。</p>';
    if (box() && c.email) {
      const hasMore = messages?.nextOffset != null;
      content = messages?.items.length ? messages.items.map(row).join('') : messages?.error ? '' : !messages || messages.loading ? '<p class="hint">正在读取已同步往来…</p>' : '<p class="hint">暂无已同步往来。可以在邮件工作台同步邮件。</p>';
      if (messages?.error) content = `<div class="notice error">${esc(messages.error)} ${!hasMore ? action('重新加载', `data-mail="creator-reload" data-id="${c.id}"`) : ''}</div>` + content;
      if (hasMore) content += `<div class="mail-more">${action(messages.loading ? '加载中…' : messages.error ? '重试加载更早邮件' : '加载更早邮件', `data-mail="creator-more" data-id="${c.id}" ${messages.loading ? 'disabled' : ''}`)}</div>`;
    }
    return `<section class="panel timeline"><div class="panelhead"><div><h2>你的${esc(label)}往来</h2><p class="section-caption">仅本人可见</p></div>${connected() && c.email && editable(c) && !c.do_not_contact ? action('写邮件', `data-mail="compose" data-creator="${c.id}"`) : action('邮箱设置', 'data-nav="mail"')}</div>${content}</section>`;
  }
  function compose(cId = '', draft = null, reply = null) {
    if (!connected()) { toast('请先连接或重新授权邮箱。'); h.go('mail'); return; }
    if (draftScopeUnavailable(draft)) return blockedDraft(draft);
    const creators = h.getData().creators.filter(c => c.email && !c.do_not_contact && editable(c));
    if (!creators.length) { toast('请先为你负责的达人填写联系邮箱。'); h.go('creators'); return; }
    cId = draft?.creatorId || reply?.creatorId || cId || creators[0].id;
    const c = creators.find(c => c.id === cId); if (!c) return toast('这位达人当前不能联系，请检查负责人和联系限制。');
    const links = h.getData().links.filter(l => l.creator_id === cId && !l.archived_at && (h.canEdit(l) || h.canEdit(c)));
    const subject = draft?.subject || (reply ? /^re:/i.test(reply.subject) ? reply.subject : 'Re: ' + reply.subject : '');
    const label = currentLabel();
    openModal(reply || draft?.replyId ? '回复达人' : '写邮件', '', `<form data-mail-form data-id="${draft?.id || ''}" data-version="${draft?.version || ''}" data-reply="${draft?.replyId || reply?.id || ''}"><div class="form-grid"><label class="formfield">达人<select name="creatorId" id="mailCreator" ${reply || draft?.replyId ? 'disabled' : ''}>${creators.map(c => `<option value="${c.id}" ${c.id === cId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>${reply || draft?.replyId ? `<input type="hidden" name="creatorId" value="${cId}">` : ''}</label><label class="formfield">关联项目<select name="projectId"><option value="">通用往来</option>${links.map(l => `<option value="${l.project_id}" ${l.project_id === draft?.projectId ? 'selected' : ''}>${esc(project(l.project_id)?.name)}</option>`).join('')}</select></label></div><dl class="mail-envelope"><div><dt>发件人</dt><dd>${esc(box().email)}</dd></div><div><dt>收件人</dt><dd>${esc(c.email)}</dd></div></dl><label class="formfield">邮件主题<input name="subject" required maxlength="200" value="${esc(subject)}" placeholder="填写你要发送的主题"></label><label class="formfield">正文<textarea name="body" required maxlength="20000" rows="11" placeholder="在这里撰写开发信或回复…">${esc(draft?.body || '')}</textarea></label><div id="formError" class="form-error" role="alert"></div><div class="formactions"><button type="submit" name="intent" value="save">保存系统草稿</button><button type="submit" class="primary" name="intent" value="preview">预览并发送</button></div><p class="note">需添加附件或复杂排版时，可<a class="record-link" target="_blank" rel="noopener noreferrer" href="${esc(webmailLink())}">在 ${esc(label)} 中撰写</a>。</p></form>`);
  }
  function draftScopeUnavailable(draft) {
    if (!draft?.projectId) return false;
    const c = creator(draft.creatorId);
    return !h.getData().links.some(l => l.creator_id === draft.creatorId && l.project_id === draft.projectId && !l.archived_at && (h.canEdit(l) || h.canEdit(c)));
  }
  function blockedDraft(draft) {
    openModal('草稿项目关联已失效', '原项目和草稿内容保留，不会自动改成通用往来。', `<div class="notice error">这位达人已移出原项目，或合作权限已变化。请先在原项目核对并恢复关联，再继续编辑或发送。</div><dl class="mail-envelope"><div><dt>原项目</dt><dd>${esc(project(draft.projectId)?.name || '原项目已不可用')}</dd></div><div><dt>主题</dt><dd>${esc(draft.subject)}</dd></div></dl><div class="mail-body">${esc(draft.body)}</div><div class="formactions"><button type="button" data-close>关闭</button>${project(draft.projectId) ? action('查看原项目', `data-mail="draft-project" data-project="${esc(draft.projectId)}"`) : ''}</div>`);
  }
  function preview(draft) {
    draftCache.set(draft.id, draft);
    if (draftScopeUnavailable(draft)) return blockedDraft(draft);
    const prov = currentProvider();
    openModal('确认发送', '核对收件人与正文，点击确认后会发送真实邮件。', `<dl class="mail-envelope"><div><dt>发件人</dt><dd>${esc(draft.from)}</dd></div><div><dt>收件人</dt><dd>${esc(draft.to)}</dd></div><div><dt>关联项目</dt><dd>${esc(project(draft.projectId)?.name || '通用往来')}</dd></div><div><dt>主题</dt><dd>${esc(draft.subject)}</dd></div></dl><div class="mail-body">${esc(draft.body)}</div><div id="formError" class="form-error" role="alert"></div>${!box()?.canSend ? '<div class="notice">邮箱当前只有读取权限。草稿已保存，开通人工发送后才能从系统发出。</div>' : ''}<div class="formactions">${action('返回编辑', `data-mail="draft-open" data-id="${draft.id}"`)}${box()?.canSend ? action('确认发送', `data-mail="send" data-id="${draft.id}"`, true) : connectButton(true, prov, true)}</div>`);
  }
  function openMessage(m) {
    if (!m) return;
    const label = currentLabel(), prov = box()?.provider;
    const attParams = a => new URLSearchParams({ ...(prov ? { provider: prov } : {}), messageId: m.id, attachmentId: a.id });
    openModal(m.subject, `${creator(m.creatorId)?.name || '达人'} / ${m.kind === 'outbound' ? '已发出' : '收到'} / ${dateTime(m.occurredAt)}`, `<dl class="mail-envelope"><div><dt>发件人</dt><dd>${esc(m.from.join(', '))}</dd></div><div><dt>收件人</dt><dd>${esc(m.to.join(', '))}</dd></div>${m.cc.length ? `<div><dt>抄送</dt><dd>${esc(m.cc.join(', '))}</dd></div>` : ''}</dl><div class="mail-body">${esc(m.body || '这封邮件没有可显示的纯文本正文。')}</div>${m.truncated ? `<p class="note">部分正文未能显示，完整内容请在 ${esc(label)} 查看。</p>` : ''}${m.attachments.length ? `<div class="mail-attachments">${m.attachments.map(a => a.id && a.size <= 8000000 ? `<a class="record-link" href="/api/mail/attachment?${attParams(a)}">${glyph('data')}${esc(a.filename)} <span class="hint">${Math.ceil(a.size / 1024)} KB</span></a>` : `<span class="hint">${esc(a.filename)} / 请在 ${esc(label)} 打开</span>`).join('')}</div>` : ''}<div class="formactions"><a class="record-link" href="${esc(webmailLink(m))}" target="_blank" rel="noopener noreferrer">在 ${esc(label)} 打开 ${glyph('external')}</a>${m.kind === 'inbound' ? action(m.handledAt ? '标记为待处理' : '标记已处理', `data-mail="handled" data-id="${m.id}"`) : ''}${m.kind === 'inbound' && connected() && !creator(m.creatorId)?.do_not_contact && editable(creator(m.creatorId)) ? action('回复', `data-mail="reply" data-id="${m.id}"`, true) : ''}</div>`);
  }
  async function sync(full = false) {
    if (!connected() || syncing) return;
    const generation = mailboxGeneration, scope = mailboxScope();
    const current = () => generation === mailboxGeneration && scope === mailboxScope();
    syncing = true; syncText = '正在同步达人相关邮件…'; repaint(); let imported = 0, skipped = 0, complete = false;
    const prov = box()?.provider, label = currentLabel();
    try {
      for (let i = 0; i < (full ? 100 : 1); i++) {
        if (!current()) return;
        const result = await api('sync', prov ? { provider: prov } : {}); imported += result.imported; skipped += result.skipped || 0; complete = result.complete;
        if (!current()) return;
        syncText = `已检查 ${result.scannedContacts} / ${result.totalContacts} 位达人的邮箱，新增 ${imported} 条往来${skipped ? `，跳过 ${skipped} 封，请在 ${label} 查看这些邮件` : ''}${complete ? '。' : '…'}`; repaint();
        if (complete || !connected()) break;
      }
      if (!complete) syncText += ' 可继续同步。';
      await loadStatus(); if (!current()) return; if (h.getView() === 'mail') await loadMessages(); if (h.getView() === 'detail') await loadCreator(h.getSelectedId());
    } catch (e) { if (!current()) return; error = e.message; syncText = `本次已新增 ${imported} 条${skipped ? `，跳过 ${skipped} 封，请在 ${label} 查看这些邮件` : ''}；同步未完成。`; await loadStatus(); if (current() && full) toast(e.message); }
    finally { if (current()) { syncing = false; repaint(); } }
  }
  function showError(e) { const el = document.querySelector('#formError'); if (el) el.textContent = e.message; else toast(e.message); }
  document.addEventListener('click', async event => {
    const button = event.target.closest('[data-mail]'); if (!button || h.isBusy()) return;
    const { mail: command, id, kind: nextKind, provider: targetProvider } = button.dataset;
    try {
      if (command === 'setup') setup(targetProvider || currentProvider());
      if (command === 'copy-redirect') { const info = providerInfo(targetProvider || currentProvider()); await navigator.clipboard.writeText(info.redirectUri || location.origin + '/api/mail/callback'); toast('回调地址已复制'); }
      if (command === 'connect') { button.disabled = true; const prov = targetProvider || currentProvider(); const result = await api('connect', { provider: prov, send: button.dataset.send === 'true' }); location.assign(result.url); }
      if (command === 'switch-provider' && ['gmail', 'feishu'].includes(targetProvider)) { activeProvider = targetProvider; resetMailboxView(); repaint(); await loadStatus(); if (activeProvider !== targetProvider) return; await loadMessages(); repaint(); }
      if (command === 'reload') { await loadStatus(); loaded = false; if (box()) await loadMessages(); else repaint(); }
      if (command === 'filter' && !loading) { kind = nextKind; items = []; nextOffset = null; await loadMessages(); }
      if (command === 'more' && !loading) await loadMessages(true);
      if (command === 'creator-more') await loadCreator(id, true);
      if (command === 'creator-reload') await loadCreator(id);
      if (command === 'sync') await sync(true);
      if (command === 'compose') compose(button.dataset.creator);
      if (command === 'draft-project') { document.querySelector('#modal').close(); h.go('project', button.dataset.project); }
      if (command === 'open') openMessage(messageCache.get(id));
      if (command === 'reply') { const message = messageCache.get(id); compose(message.creatorId, null, message); }
      if (command === 'handled') { const m = messageCache.get(id), prov = box()?.provider; await api('handled', { ...(prov ? { provider: prov } : {}), id, handled: !m.handledAt }); m.handledAt = m.handledAt ? null : new Date().toISOString(); document.querySelector('#modal').close(); await loadStatus(); await loadMessages(); if (h.getView() === 'detail') await loadCreator(m.creatorId); toast(m.handledAt ? `已标记处理，不会改变 ${currentLabel()} 的已读状态` : '已标记为待处理'); }
      if (command === 'draft-open') { const draft = draftCache.get(id), label = currentLabel(); if (!draft) return; if (['draft', 'failed'].includes(draft.status)) compose(draft.creatorId, draft); else openModal('邮件状态', draft.status === 'sent' ? '这封邮件已发送，不会重复发送。' : `发送结果需要核对，请先查看 ${label} 已发送。`, `<h3>${esc(draft.subject)}</h3><p class="plain-note">${esc(draft.body)}</p><div class="formactions"><a class="record-link" target="_blank" rel="noopener noreferrer" href="${esc(webmailLink())}">打开 ${esc(label)} ${glyph('external')}</a><button type="button" data-close>关闭</button></div>`); }
      if (command === 'send') { const draft = draftCache.get(id), prov = box()?.provider, label = currentLabel(); if (draftScopeUnavailable(draft)) return blockedDraft(draft); h.setBusy(true); button.disabled = true; button.textContent = '正在发送…'; try { await api('draft-send', { ...(prov ? { provider: prov } : {}), id, version: draft.version, confirmed: true }); document.querySelector('#modal').close(); loaded = false; await loadStatus(); await h.refresh(false); if (h.getView() === 'mail') await loadMessages(); if (h.getView() === 'detail') await loadCreator(draft.creatorId); toast('邮件已发送，并保存往来记录'); } catch (e) { showError(e); button.disabled = true; button.textContent = e.code === 'send_unknown' ? `请到 ${label} 核对` : '请关闭后重新打开草稿'; } finally { h.setBusy(false); repaint(); } }
      if (command === 'draft-delete') openModal('删除系统草稿', '只删除尚未发送的系统草稿。', `<p class="plain-note">${esc(draftCache.get(id)?.subject || '')}</p><div id="formError" class="form-error" role="alert"></div><div class="formactions"><button type="button" data-close>取消</button><button type="button" class="danger-button" data-mail="draft-delete-confirm" data-id="${id}">确认删除</button></div>`);
      if (command === 'draft-delete-confirm') { const prov = box()?.provider; await api('draft-delete', { ...(prov ? { provider: prov } : {}), id }); draftCache.delete(id); document.querySelector('#modal').close(); await loadMessages(); toast('系统草稿已删除'); }
      if (command === 'disconnect') { const prov = targetProvider || currentProvider(), label = providerLabel(prov); openModal(`断开${label}`, `清除本系统中的${label}连接、同步邮件和系统草稿。`, `<p class="plain-note">达人档案、项目和同事手工记录的沟通摘要会保留。${esc(label)}内的原始邮件不会被删除。</p><div id="formError" class="form-error" role="alert"></div><div class="formactions"><button type="button" data-close>取消</button><button type="button" class="danger-button" data-mail="disconnect-confirm" data-provider="${esc(prov)}">确认断开并清除</button></div>`); }
      if (command === 'disconnect-confirm') { const prov = targetProvider || currentProvider(), label = providerLabel(prov); h.setBusy(true); button.disabled = true; try { const result = await api('disconnect', { confirmed: true, provider: prov }); resetMailboxView(); if (activeProvider === prov) activeProvider = ''; document.querySelector('#modal').close(); await loadStatus(); repaint(); if (prov === 'feishu' || result.revoked) toast(`${label}已断开，本系统中的邮件与草稿已清除`); else openModal('邮箱已断开', '本系统中的邮件与草稿已清除。', '<p class="plain-note">暂未确认 Google 授权是否撤销。你可以在 Google 账号的第三方连接中移除 CreatorDesk。</p><div class="formactions"><a class="record-link" href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer">查看 Google 授权</a><button type="button" data-close>关闭</button></div>'); } finally { h.setBusy(false); } }
    } catch (e) { showError(e); button.disabled = false; }
  });
  document.addEventListener('change', event => { if (event.target.id === 'mailCreator') { const f = event.target.form, values = Object.fromEntries(new FormData(f)); compose(values.creatorId, { ...values, id: f.dataset.id || undefined, version: Number(f.dataset.version) || undefined, projectId: '' }); } });
  document.addEventListener('submit', async event => {
    const form = event.target; if (!form.hasAttribute('data-mail-form')) return; event.preventDefault(); if (h.isBusy()) return;
    h.setBusy(true); const buttons = [...form.querySelectorAll('[type="submit"]')]; buttons.forEach(b => b.disabled = true);
    try { const saved = draftCache.get(form.dataset.id); if (draftScopeUnavailable(saved)) return blockedDraft(saved); const prov = box()?.provider; const input = Object.fromEntries(new FormData(form)); if (prov) input.provider = prov; if (form.dataset.id) Object.assign(input, { id: form.dataset.id, version: Number(form.dataset.version) }); if (form.dataset.reply) input.replyId = form.dataset.reply; const draft = await api('draft-save', input); draftCache.set(draft.id, draft); loaded = false; if (event.submitter?.value === 'preview') preview(draft); else { document.querySelector('#modal').close(); toast('系统草稿已保存，仅你可见'); if (h.getView() === 'mail') await loadMessages(); } }
    catch (e) { showError(e); buttons.forEach(b => b.disabled = false); }
    finally { h.setBusy(false); }
  });
  setInterval(() => { if (!document.hidden && !h.isBusy()) void sync(false); }, 120000);
  function afterRender() { if (h.getView() === 'mail' && box() && !loaded && !loading && !error) queueMicrotask(() => loadMessages()); }
  function handleReturn() {
    const url = new URL(location.href);
    const feishu = url.searchParams.get('feishu'), gmail = url.searchParams.get('gmail');
    if (feishu) { activeProvider = 'feishu'; toast(feishu === 'connected' ? '飞书邮箱已连接，可以开始同步往来' : feishu); url.searchParams.delete('feishu'); history.replaceState(null, '', url.pathname + url.search + url.hash); }
    else if (gmail) { activeProvider = 'gmail'; toast(gmail === 'connected' ? 'Gmail 已连接，可以开始同步往来' : gmail); url.searchParams.delete('gmail'); history.replaceState(null, '', url.pathname + url.search + url.hash); }
  }
  return { render, settingsCard, creatorPanel, loadStatus, loadCreator, afterRender, handleReturn };
}
