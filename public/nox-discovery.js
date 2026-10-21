let noxConnection = { phase: 'checking', connected: false };
let noxCriteria = null, noxResults = null, noxStage = 'form', noxError = '', noxBusy = false, noxReading = null;
const noxNumber = n => typeof n === 'number' ? n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : '未知';
const noxPrice = n => typeof n === 'number' ? `${noxNumber(n)} Credit` : '按聚星实时计费';
function safeProfileUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password &&
      ['www.youtube.com','youtube.com','m.youtube.com','www.instagram.com','instagram.com','www.tiktok.com','tiktok.com'].includes(u.hostname) ? u.href : '';
  } catch { return ''; }
}
async function noxFetch(operation, body) {
  let r;
  try {
    r = await fetch(`/api/nox/${operation}`, {
      method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(35000)
    });
  } catch {
    throw new Error('未收到聚星结果，请稍后检查额度记录再重试。');
  }
  let result;
  try { result = await r.json(); } catch { throw new Error('服务暂时不可用，请刷新页面后重试。'); }
  if (!r.ok) {
    const error = new Error(result.message || '请求未完成，请稍后重试。');
    error.code = result.code;
    throw error;
  }
  return result;
}
function noxLabel() {
  return noxConnection.phase === 'checking' ? '正在检查连接' : noxConnection.connected ? '聚星已连接' : noxConnection.code === 'SIGN_IN_REQUIRED' ? '请登录工作台' : '聚星未连接';
}
async function refreshNox() {
  noxConnection = { ...noxConnection, phase: 'checking' };
  const btn = $('#checkNox');
  if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
  try { noxConnection = { ...await noxFetch('status'), phase: 'ready' }; }
  catch (e) { noxConnection = { connected: false, phase: 'error', message: e.message, code: e.code }; }
  if (view === 'creators') render();
  if ($('#noxSettings') && $('#modal').open) showNoxSettings();
  else if ($('#noxDiscovery') && $('#modal').open && !noxBusy) {
    captureNoxForm();
    showNox(noxStage);
  }
}
const baseCreators = creators;
creators = function () {
  const banner = `<section class="discovery-banner">
    <div class="discovery-icon" aria-hidden="true">⌕</div>
    <div class="discovery-copy"><div class="discovery-kicker">CREATOR DISCOVERY <span>聚星真实搜索</span></div>
    <h2>找到适合项目的达人</h2><p>按内容方向和市场筛选，查看主页后加入项目名单。</p>
    <button class="nox-status ${noxConnection.connected ? 'connected' : ''}" id="noxSettingsButton"><span>●</span> ${esc(noxLabel())}${noxConnection.connected ? ` · ${noxNumber(noxConnection.remaining)} Credit` : ''} ↗</button></div>
    <button class="primary" id="openNoxDiscovery">按需求找达人 ↗</button>
  </section>`;
  return baseCreators().replace('<div class="toolbar">', banner + '<div class="toolbar">');
};
function defaultNoxCriteria() {
  const p = project(projectFilter) || data.projects[0];
  return { project: p?.id || '', platform: ['YouTube','Instagram','TikTok'].includes(p?.platform) ? p.platform : 'YouTube', requirement: '', keywords: '', country: ['美国','英国','加拿大'].includes(p?.market) ? p.market : '不限', size: '不限', count: '5', hasEmail: false };
}
function captureNoxForm() {
  const f = $('#noxSearchForm');
  if (f) noxCriteria = { ...Object.fromEntries(new FormData(f)), hasEmail: f.elements.hasEmail.checked };
}
function noxConnectionNotice() {
  if (noxConnection.connected) return '';
  return `<div class="nox-alert" role="status"><strong>${esc(noxLabel())}</strong><p>${esc(noxConnection.message || '连接确认后可搜索真实达人。')}</p>
    ${noxConnection.code === 'SIGN_IN_REQUIRED' ? '<a class="profile-link" href="/signin-with-chatgpt?return_to=/workspace.html" target="_top">登录工作台</a>' : ''}
    <button type="button" id="checkNox" ${noxConnection.phase === 'checking' ? 'disabled' : ''}>${noxConnection.phase === 'checking' ? '检查中…' : '重新检查连接'}</button></div>`;
}
function noxSearchForm() {
  const d = noxCriteria;
  return `${noxConnectionNotice()}<form id="noxSearchForm" class="discovery-form">
    <div class="discovery-fields">
      <label class="formfield">归入项目<select name="project" required>${projectOptions(d.project, false)}</select></label>
      <label class="formfield">平台<select name="platform">${options(['YouTube','Instagram','TikTok'], d.platform)}</select></label>
    </div>
    <label class="formfield">内容关键词 <span class="required">必填</span><input name="keywords" value="${esc(d.keywords)}" required maxlength="300" placeholder="例如：projector, home theater"></label>
    <p class="field-help">多个关键词用逗号分隔；匹配其中任意一个。海外内容可使用当地语言关键词。</p>
    <div class="discovery-fields">
      <label class="formfield">达人所在地区<select name="country">${options(['不限','美国','英国','加拿大','澳大利亚','德国','法国','日本'], d.country)}</select></label>
      <label class="formfield">粉丝量级<select name="size">${options(['不限','10万以下','10万及以上'], d.size)}</select></label>
    </div>
    <label class="formfield">补充筛选要求 <span class="optional">供人工审核</span><textarea name="requirement" maxlength="1200" placeholder="例如：适合推广投影仪，优先居家使用场景，预算 $800 以内…">${esc(d.requirement)}</textarea></label>
    <p class="field-help">预算、合作形式等要求会保留到名单备注，暂不参与自动筛选。</p>
    <div class="nox-search-options"><label><input name="hasEmail" type="checkbox" ${d.hasEmail ? 'checked' : ''}> 仅看有邮箱信号的达人</label>
      <label>返回数量 <select name="count">${options(['5','10'], String(d.count))}</select> 位</label></div>
    <div class="search-integrity"><strong>费用透明</strong><span>搜索按实际返回人数计费：${noxPrice(noxConnection.searchPrice)} / 位。邮箱信号不代表已获取邮箱；读取达人资料另计费用。</span></div>
    <div class="nox-alert error" id="noxFormError" role="alert" ${noxError ? '' : 'hidden'}>${esc(noxError)}</div>
    <div class="formactions"><button type="button" data-close>取消</button><button class="primary" type="submit" ${!noxConnection.connected || noxBusy ? 'disabled' : ''}>${noxBusy ? '正在搜索…' : '搜索真实达人 ↗'}</button></div>
  </form>`;
}
function sameNox(c, x) { return c.noxId && c.noxId === x.noxId; }
function noxResultsView() {
  const d = noxCriteria, result = noxResults;
  const cards = result.items.map((c, i) => {
    const exists = data.creators.some(x => x.project === d.project && sameNox(c, x));
    const elsewhere = data.creators.filter(x => x.project !== d.project && sameNox(c, x));
    const url = safeProfileUrl(c.profileUrl);
    return `<div class="sample-card"><i class="avatar">${esc(c.name[0])}</i><div class="sample-main">
      <strong>${esc(c.name)}</strong><small>${esc(c.handle ? '@'+c.handle.replace(/^@/,'')+' · ' : '')}${esc(c.platform)} · ${esc(c.country)}</small>
      <p>${noxNumber(c.followers)} 粉丝 · 均播 ${noxNumber(c.avgViews)} · 互动率 ${typeof c.engagementRate === 'number' ? (c.engagementRate*100).toFixed(2)+'%' : '未知'}</p>
      <small>${esc(c.niche || '暂无内容标签')}</small>
      ${elsewhere.length ? `<small class="nox-duplicate">已在 ${esc([...new Set(elsewhere.map(x=>project(x.project)?.name || '其他项目'))].join('、'))} 中</small>` : ''}
    </div><div class="sample-actions">
      ${url ? `<a class="profile-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看主页 ↗</a>` :
        c.profileLoaded ? '<span class="hint">暂无主页链接</span>' : `<button data-nox-profile="${i}" ${noxReading !== null ? 'disabled' : ''}>${noxReading === i ? '正在读取…' : `读取资料 · ${noxPrice(noxConnection.profilePrice)}`}</button>`}
      <button data-nox-add="${i}" class="${exists ? '' : 'primary'}" ${exists ? 'disabled' : ''}>${exists ? '已在名单' : '加入名单 ＋'}</button>
    </div></div>`;
  }).join('');
  return `<div class="criteria-box"><span>本次搜索</span><p>${esc(d.keywords)}</p><small>${esc(d.platform)} · ${esc(d.country)} · ${esc(d.size)} · ${esc(project(d.project)?.name || '')}</small></div>
    <div class="results-head"><div><h3>聚星达人 <span>${result.items.length}</span></h3><p>本次搜索消耗 ${noxPrice(result.credits?.used)}</p></div><button id="editNoxSearch" ${noxReading !== null ? 'disabled' : ''}>修改条件</button></div>
    <p class="nox-result-note">名称由聚星脱敏展示。按需读取资料可获得完整名称和主页链接；结果仍需人工判断是否适合项目。</p>
    ${noxError ? `<div class="nox-alert error" role="alert">${esc(noxError)}</div>` : ''}
    <div class="result-list">${cards || '<div class="empty">没有匹配的达人。试试更宽泛的关键词或地区。</div>'}</div>
    <div class="formactions"><span class="hint">加入名单保存在当前浏览器</span><button data-close>完成</button></div>`;
}
function showNox(stage = 'form') {
  noxCriteria ||= defaultNoxCriteria(); noxStage = stage;
  const modal = $('#modal');
  modal.classList.add('discovery-dialog');
  const content = `<div class="discovery-modal" id="noxDiscovery"><div class="discovery-modal-head"><div><div class="eyebrow">CREATOR DISCOVERY · 聚星</div><h2>按需求找达人</h2><p class="sub">真实数据，人工筛选，由你决定与谁合作。</p></div><span class="tag ${noxConnection.connected ? '' : 'gray'}">${esc(noxLabel())}</span></div>${stage === 'form' ? noxSearchForm() : noxResultsView()}</div>`;
  if (modal.open) modal.innerHTML = content; else openDialog(content);
}
function showNoxSettings() {
  const content = `<div id="noxSettings"><div class="eyebrow">INTEGRATION · 聚星</div><h2>聚星连接</h2>
    <div class="nox-connection-card"><span class="tag ${noxConnection.connected ? '' : 'gray'}">${esc(noxLabel())}</span>
      <p>${noxConnection.connected ? '已验证聚星授权，可以搜索真实达人。' : esc(noxConnection.message || '后台尚未配置有效授权。')}</p>
      ${noxConnection.connected ? `<strong>${noxNumber(noxConnection.remaining)} <small>Credit 可用</small></strong><p>搜索：${noxPrice(noxConnection.searchPrice)} / 位<br>读取资料：${noxPrice(noxConnection.profilePrice)} / 次</p>` : ''}
    </div><p class="sub">搜索使用已连接的聚星账号额度。邮箱收发仍为模拟功能。</p>
    <a class="profile-link" href="https://cn.noxinfluencer.com/skills/dashboard" target="_blank" rel="noopener noreferrer">打开聚星账号后台 ↗</a>
    ${noxConnection.code === 'SIGN_IN_REQUIRED' ? '<a class="profile-link" href="/signin-with-chatgpt?return_to=/workspace.html" target="_top">登录工作台</a>' : ''}
    <div class="formactions"><button id="checkNox" ${noxConnection.phase === 'checking' ? 'disabled' : ''}>${noxConnection.phase === 'checking' ? '检查中…' : '检查连接'}</button><button class="primary" data-close>完成</button></div></div>`;
  const modal = $('#modal'); modal.classList.remove('discovery-dialog');
  if (modal.open) modal.innerHTML = content; else openDialog(content);
}
async function readNoxProfile(c) {
  const result = await noxFetch('profile', { id: c.noxId, platform: c.platform });
  Object.assign(c, result.profile);
  for (const saved of data.creators.filter(x => sameNox(c, x))) Object.assign(saved, result.profile);
  save();
  if (typeof result.credits?.remaining === 'number') noxConnection.remaining = result.credits.remaining;
  return result;
}
document.addEventListener('submit', async e => {
  if (e.target.id !== 'noxSearchForm') return;
  e.preventDefault(); if (noxBusy) return;
  captureNoxForm(); noxBusy = true; noxError = ''; showNox();
  try {
    noxResults = await noxFetch('search', noxCriteria);
    noxResults.items = noxResults.items.map(c => {
      const saved = data.creators.find(x => sameNox(c, x) && x.profileLoaded);
      return saved ? { ...c, name: saved.name, handle: saved.handle, profileUrl: saved.profileUrl, profileLoaded: true } : c;
    });
    if (typeof noxResults.credits?.remaining === 'number') noxConnection.remaining = noxResults.credits.remaining;
    noxBusy = false;
    if ($('#noxDiscovery') && $('#modal').open) showNox('results'); else toast('搜索已完成，打开“按需求找达人”查看结果');
  } catch (error) {
    noxBusy = false; noxError = error.message;
    if ($('#noxDiscovery') && $('#modal').open) showNox();
    else toast(error.message);
  }
});
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'openNoxDiscovery') showNox(noxResults ? 'results' : 'form');
  if (b.id === 'noxSettingsButton') showNoxSettings();
  if (b.id === 'checkNox') refreshNox();
  if (b.id === 'editNoxSearch') { noxError = ''; showNox(); }
  if (b.dataset.noxAdd !== undefined) {
    const c = noxResults.items[Number(b.dataset.noxAdd)], p = project(noxCriteria.project);
    if (!c || !p || data.creators.some(x => x.project === p.id && sameNox(c, x))) return;
    data.creators.push({ ...c, id: crypto.randomUUID(), followers: noxNumber(c.followers), email: '', project: p.id, owner: p.owner, status: '待联系', reason: '', note: `来源：聚星真实搜索。关键词：${noxCriteria.keywords}\n人工筛选要求：${noxCriteria.requirement || '无'}\n获取时间：${noxResults.fetchedAt}`, contacted: false, replied: false });
    save(); showNox('results'); toast(`已加入「${p.name}」的红人名单`);
  }
  if (b.dataset.noxProfile !== undefined && noxReading === null) {
    const index = Number(b.dataset.noxProfile), c = noxResults.items[index];
    if (!c || c.profileLoaded) return;
    noxReading = index; noxError = ''; showNox('results');
    try { const r = await readNoxProfile(c); toast(`资料已读取，本次消耗 ${noxPrice(r.credits?.used)}`); }
    catch (err) { noxError = err.message; }
    finally { noxReading = null; if ($('#noxDiscovery') && $('#modal').open) showNox('results'); }
  }
  if (b.dataset.noxSaved && !b.disabled) {
    const c = creator(b.dataset.noxSaved); if (!c || c.profileLoaded) return;
    b.disabled = true; b.textContent = '正在读取…';
    try {
      const r = await readNoxProfile(c);
      if ($('#modal').open) { $('#modal').close(); detail(c.id); }
      toast(`资料已读取，本次消耗 ${noxPrice(r.credits?.used)}`);
    } catch (err) { b.disabled = false; b.textContent = '重试读取资料'; toast(err.message); }
  }
});
$('#modal').addEventListener('close', () => { $('#modal').classList.remove('discovery-dialog'); render(); });
refreshNox();
