import { esc } from './shared/html.mjs';

export const SERVICES = Object.freeze({
  youtube: { name: 'YouTube', description: '读取频道、视频和公开达人资料。', guide: 'https://console.cloud.google.com/apis/credentials', help: '在 Google Cloud 启用 YouTube Data API v3，再创建适用于服务端调用的 API Key。', cost: '验证读取一个公开频道，会使用 API 配额，不执行搜索。' },
  deepseek: { name: 'DeepSeek', description: '理解 Brief、分析证据和独立复核。', guide: 'https://platform.deepseek.com/api_keys', help: '在 DeepSeek 开放平台创建 API Key。模型默认从账号可用列表中选择。', cost: '基础验证只读取模型列表，不发起模型生成。' },
  nox: { name: '聚星', description: '跨平台检索、找相似达人和读取受众资料。', guide: 'https://skill.noxinfluencer.com', help: '使用聚星 API 凭据，并确认账号已开通所需接口权限。网页登录密码不能替代 API Key。', cost: '验证只查询账号状态和工具价格，不执行检索或付费解锁。额度查询规则以供应商账户为准。' },
});
const PREVIEW_BANNER = '当前为本地模拟预览（非真实环境），仅接受 demo- 开头的测试 Key（如 demo-youtube-key、demo-deepseek-key、demo-nox-key），不会连接真实服务商。请勿填写真实 Key；如需验证真实 Key，请前往真实本地服务（http://127.0.0.1:5173）的“我的 API”。';
const PREVIEW_BLOCK = '当前为本地模拟预览，仅接受 demo- 开头的测试 Key（如 demo-youtube-key），不会发送或验证真实 Key。如需验证真实 Key，请切换到真实本地服务（http://127.0.0.1:5173）的“我的 API”。';
const PREVIEW_COST = '当前为本地模拟预览，仅模拟验证 demo- 开头的测试 Key，不会连接真实服务商或消耗额度。';
export function renderConnections(state, { loading = false, error = '' } = {}) {
  const labels = { missing: '未连接', disconnected: '已断开', verified: '基础验证通过', needs_attention: '需要处理', configured: '站点预置 · 未验证' };
  const previewBanner = state?.previewMode === true ? `<p class="notice integration-preview-banner" role="note">${esc(PREVIEW_BANNER)}</p>` : '';
  return `<section class="integrations-page" data-integrations-page><div class="heading"><div><h1>我的 API</h1><p class="sub">你的任务使用你自己的连接。先连接 YouTube 和 DeepSeek，聚星可以稍后配置。</p></div><button type="button" class="btn" data-integration-refresh ${loading ? 'disabled' : ''}>刷新状态</button></div>${previewBanner}${error ? `<p class="notice integration-error" role="alert">${esc(error)}</p>` : ''}${state && !state.storageReady ? '<p class="notice">个人连接暂未启用，请联系部署管理员。现有 CRM 和合成样例仍可使用。</p>' : ''}${state && !state.canManage ? '<p class="notice">当前账号为仅查看角色，不能配置或验证个人 API。</p>' : ''}<div class="integration-provider-grid">${Object.entries(SERVICES).map(([provider, service]) => {
    const connection = state?.connections?.find(c => c.provider === provider);
    const status = connection?.status || 'missing';
    const active = ['verified', 'needs_attention', 'configured'].includes(status);
    const disabled = !state?.canManage || !state.storageReady || loading;
    const time = connection?.verifiedAt ? new Date(connection.verifiedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '';
    const remaining = provider === 'nox' && active ? `<p class="integration-detail">可用积分：${typeof connection?.checks?.remaining === 'number' ? esc(connection.checks.remaining) : '尚未获得额度数据'}</p>` : '';
    return `<section class="panel provider-card"><div class="provider-card-head"><h2>${service.name}</h2><span class="badge ${status === 'verified' ? 'green' : ''}">${labels[status] || '未连接'}</span></div><p>${service.description}</p>${provider === 'nox' ? '<p class="note">可选连接</p>' : '<p class="note">YouTube 真实筛选需要这项服务</p>'}${active ? `<p class="integration-detail">${connection.source === 'owner-env' ? '仅部署者的站点预置' : '我的连接'} · ${esc(connection.keyHint)}${connection.model ? ` · ${esc(connection.model)}` : ''}</p>${time ? `<p class="note">最近验证：${esc(time)}</p>` : ''}${connection.checks?.note ? `<p class="note">${esc(connection.checks.note)}</p>` : ''}${remaining}` : ''}<div class="actions"><button type="button" class="btn primary" data-integration-open="${provider}" ${disabled ? 'disabled' : ''}>${active ? '替换 Key' : '连接 ' + service.name}</button>${active ? `${connection.source !== 'owner-env' ? `<button type="button" class="btn" data-integration-verify="${provider}" ${disabled ? 'disabled' : ''}>重新验证</button>` : ''}<button type="button" class="textbtn" data-integration-disconnect="${provider}" ${!state?.canManage || loading ? 'disabled' : ''}>断开</button>` : ''}</div><details class="integration-guide"><summary>获取 Key 指引</summary><p>${service.help}</p><a class="record-link" href="${service.guide}" target="_blank" rel="noopener noreferrer">打开官方平台 ↗</a></details></section>`;
  }).join('')}</div><p class="note integration-privacy">Key 由服务端加密保存，页面不回显完整密钥。基础验证不代表所有分析或付费权限均已通过。</p></section>`;
}

export function createIntegrationsUI(h) {
  const fetcher = h.fetcher || fetch;
  let state = null, loading = false, error = '', requestId = 0, generation = 0, pending = false, changedWhileOpen = false;
  let opener = null, openerProvider = '';
  const bound = new WeakSet();
  const current = provider => state?.connections?.find(item => item.provider === provider);
  const repaint = () => { if (h.getView?.() === 'integrations') h.render?.(); };
  async function api(path = '', method = 'GET', input) {
    const response = await fetcher('/api/integrations' + path, { method, cache: 'no-store', credentials: 'same-origin', ...(input === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }) });
    let value; try { value = await response.json(); } catch { throw new Error('连接服务暂不可用，请稍后重试。'); }
    if (!response.ok) { const caught = new Error(typeof value?.message === 'string' ? value.message : '操作未完成。'); Object.assign(caught, { code: value?.code, models: value?.models, retryAfter: value?.retryAfter }); throw caught; }
    return value;
  }
  async function load() {
    const id = ++requestId; loading = true; error = ''; repaint();
    try { const next = await api(); if (id === requestId) state = next; }
    catch (caught) { if (id === requestId) error = caught.message; }
    finally { if (id === requestId) { loading = false; repaint(); } }
    return state;
  }
  function clear() {
    generation++; const dialog = h.getDialog?.();
    dialog?.querySelectorAll('[data-integration-key]').forEach(input => { input.value = ''; });
    const previous = opener, provider = openerProvider; opener = null; openerProvider = '';
    const restoreFocus = () => {
      if (dialog?.open) return;
      const root = h.getRoot?.();
      const target = previous?.isConnected !== false ? previous : root?.querySelector(`[data-integration-open="${provider}"]`) || root?.querySelector('[name="brief_override"], [data-integration-open], [data-integration-refresh]');
      target?.focus?.();
    };
    if (changedWhileOpen) { changedWhileOpen = false; void Promise.resolve(h.onChange?.()).then(restoreFocus); }
    else restoreFocus();
  }
  function message(form, text, failed = true) {
    const target = form.querySelector('[data-integration-feedback]');
    if (target) { target.textContent = text; target.className = failed ? 'integration-error' : 'note'; }
  }
  function setPending(form, value) {
    pending = value; form.setAttribute('aria-busy', String(value));
    form.querySelectorAll('button, input, select').forEach(element => { element.disabled = value; });
  }
  function modelsInto(form, models) {
    const select = form.querySelector('[name="model"]'); if (!select || !Array.isArray(models)) return;
    select.innerHTML = '<option value="">自动选择推荐模型</option>' + models.map(item => `<option value="${esc(item.id)}">${esc(item.name || item.id)}</option>`).join('');
    form.querySelector('[data-model-settings]')?.setAttribute('open', '');
  }
  async function open(provider, returnTo) {
    if (!SERVICES[provider] || pending) return;
    const initiatedBy = returnTo || h.getActiveElement?.() || globalThis.document?.activeElement;
    const intent = ++generation;
    await load();
    if (intent !== generation || pending) return;
    if (!state?.canManage || !state.storageReady) { h.toast?.('当前暂不能保存个人连接，请检查权限或联系部署管理员。'); return; }
    opener = initiatedBy; openerProvider = provider;
    const connection = current(provider), service = SERVICES[provider], preview = state?.previewMode === true;
    const title = '连接 ' + service.name + (preview ? '（本地模拟预览）' : '');
    const placeholder = preview ? `输入 demo-${provider}-key（模拟预览请勿填真实 Key）` : '粘贴你自己的 API Key';
    const costNote = preview ? PREVIEW_COST : service.cost;
    const banner = preview ? `<p class="notice integration-preview-banner" role="note">${esc(PREVIEW_BANNER)}</p>` : '';
    h.openModal(title, service.description, `<form data-integration-form="${provider}">${banner}<label>API Key<input data-integration-key name="apiKey" type="password" autocomplete="off" spellcheck="false" required minlength="6" maxlength="4096" placeholder="${esc(placeholder)}"></label><button type="button" class="textbtn" data-integration-show-key>显示输入</button>${provider === 'deepseek' ? `<details data-model-settings><summary>模型设置</summary><label>使用模型<select name="model"><option value="">自动选择推荐模型</option>${connection?.model ? `<option value="${esc(connection.model)}" selected>${esc(connection.model)}</option>` : ''}</select></label><button type="button" class="btn" data-integration-models>读取可用模型</button></details>` : ''}<p class="note">${esc(costNote)}</p>${connection?.status === 'verified' ? '<p class="note">新 Key 验证并保存成功后才替换现有连接。</p>' : ''}<p data-integration-feedback role="status" aria-live="polite"></p><div class="actions"><button type="button" class="btn" data-close>取消</button><button type="submit" class="btn primary">验证并连接</button></div></form>`);
    afterRender(); h.getDialog?.()?.querySelector('[data-integration-key]')?.focus();
  }
  function confirmDisconnect(provider, returnTo) {
    if (!SERVICES[provider] || pending) return;
    opener = returnTo || h.getActiveElement?.() || globalThis.document?.activeElement; openerProvider = provider; generation++;
    h.openModal('断开 ' + SERVICES[provider].name, '这会移除保存的 Key，使用此连接的未完成任务将不能启动新请求。已经发出的请求无法撤回。', `<form data-integration-disconnect-form="${provider}"><p data-integration-feedback role="status" aria-live="polite"></p><div class="actions"><button type="button" class="btn" data-close>取消</button><button type="submit" class="btn primary">确认断开</button></div></form>`);
    afterRender();
  }
  async function submit(form) {
    if (pending) return;
    const provider = form.getAttribute('data-integration-form') || form.getAttribute('data-integration-disconnect-form');
    if (!SERVICES[provider] || !form.reportValidity()) return;
    const saving = form.hasAttribute('data-integration-form');
    const input = { expectedVersion: current(provider)?.version || 0 };
    if (saving) {
      input.apiKey = form.querySelector('[data-integration-key]').value;
      input.model = form.querySelector('[name="model"]')?.value || '';
      if (state?.previewMode === true && !input.apiKey.trim().startsWith('demo-')) {
        delete input.apiKey;
        message(form, PREVIEW_BLOCK);
        return;
      }
    }
    const turn = generation; setPending(form, true); message(form, '正在验证，请稍候…', false);
    try {
      await api('/' + provider, saving ? 'PUT' : 'DELETE', input);
      await load();
      if (turn === generation) { changedWhileOpen = true; h.getDialog?.()?.close(); clear(); }
      else h.onChange?.();
      h.toast?.(saving ? '个人连接已保存，基础验证通过。' : '连接已断开。');
    } catch (caught) {
      if (turn === generation) { modelsInto(form, caught.models); message(form, caught.message + (caught.retryAfter ? ` ${caught.retryAfter} 秒后可重试。` : '')); }
      if (caught.code === 'CONFLICT') await load();
    } finally { delete input.apiKey; pending = false; if (turn === generation) setPending(form, false); }
  }
  async function verify(provider, button) {
    if (pending) return; pending = true; button.disabled = true;
    try { await api('/' + provider + '/verify', 'POST', { expectedVersion: current(provider)?.version || 0 }); h.toast?.('基础验证通过。'); }
    catch (caught) { h.toast?.(caught.message + (caught.retryAfter ? ` ${caught.retryAfter} 秒后可重试。` : '')); }
    finally { pending = false; await load(); h.onChange?.(); }
  }
  async function click(event) {
    const button = event.target.closest?.('button'); if (!button) return;
    if (button.hasAttribute('data-integration-refresh')) { await load(); return; }
    if (button.dataset.integrationOpen) { await open(button.dataset.integrationOpen, button); return; }
    if (button.dataset.integrationDisconnect) { confirmDisconnect(button.dataset.integrationDisconnect, button); return; }
    if (button.dataset.integrationVerify) { await verify(button.dataset.integrationVerify, button); return; }
    const form = button.closest?.('[data-integration-form]'); if (!form) return;
    if (button.hasAttribute('data-integration-show-key')) { const input = form.querySelector('[data-integration-key]'); input.type = input.type === 'password' ? 'text' : 'password'; button.textContent = input.type === 'password' ? '显示输入' : '隐藏输入'; }
    if (button.hasAttribute('data-integration-models') && !pending) {
      const input = form.querySelector('[data-integration-key]'); if (!input.reportValidity()) return;
      if (state?.previewMode === true && !input.value.trim().startsWith('demo-')) {
        message(form, PREVIEW_BLOCK);
        return;
      }
      const turn = generation; setPending(form, true); message(form, '正在读取可用模型…', false);
      try { const result = await api('/deepseek/models', 'POST', { apiKey: input.value }); if (turn === generation) { modelsInto(form, result.models); message(form, '可用模型已读取。', false); } }
      catch (caught) { if (turn === generation) message(form, caught.message + (caught.retryAfter ? ` ${caught.retryAfter} 秒后可重试。` : '')); }
      finally { pending = false; if (turn === generation) setPending(form, false); }
    }
  }
  function afterRender() {
    for (const element of [h.getRoot?.(), h.getDialog?.()]) {
      if (!element || bound.has(element)) continue; bound.add(element);
      element.addEventListener('click', event => { void click(event); });
      element.addEventListener('submit', event => { if (event.target.matches('[data-integration-form],[data-integration-disconnect-form]')) { event.preventDefault(); event.stopPropagation(); void submit(event.target); } });
      if (element === h.getDialog?.()) element.addEventListener('close', clear);
    }
    if (h.getView?.() === 'integrations' && !state && !loading && !error) void load();
  }
  function closeIfOpen() { const dialog = h.getDialog?.(); if (dialog?.querySelector('[data-integration-form],[data-integration-disconnect-form]')) { dialog.close(); clear(); } }
  return { render: () => renderConnections(state, { loading, error }), afterRender, load, open, closeIfOpen, getState: () => state, submit };
}
