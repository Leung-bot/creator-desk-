// Public creator profiles demonstrate navigation. All qualification fields remain demo data.
const discoverySamples = [
  { id: 'd1', name: 'Marques Brownlee', handle: '@MKBHD', platform: 'YouTube', followers: '待核实', sizeBand: '10万及以上', country: '美国', niche: '科技测评', email: 'mkbhd@example.com', profileUrl: 'https://www.youtube.com/@MKBHD' },
  { id: 'd2', name: 'Austin Evans', handle: '@austinevans', platform: 'YouTube', followers: '待核实', sizeBand: '10万及以上', country: '美国', niche: '科技好物', email: 'austinevans@example.com', profileUrl: 'https://www.youtube.com/@austinevans' },
  { id: 'd3', name: 'The Anna Edit', handle: '@theannaedit', platform: 'Instagram', followers: '待核实', sizeBand: '10万及以上', country: '英国', niche: '美妆生活', email: 'theannaedit@example.com', profileUrl: 'https://www.instagram.com/theannaedit/' },
  { id: 'd4', name: 'Marques Brownlee', handle: '@mkbhd', platform: 'Instagram', followers: '待核实', sizeBand: '10万及以上', country: '美国', niche: '科技生活', email: 'mkbhd.ig@example.com', profileUrl: 'https://www.instagram.com/mkbhd/' },
  { id: 'd5', name: 'Emily Mariko', handle: '@emilymariko', platform: 'TikTok', followers: '待核实', sizeBand: '10万及以上', country: '美国', niche: '美食生活', email: 'emilymariko@example.com', profileUrl: 'https://www.tiktok.com/@emilymariko' },
  { id: 'd6', name: 'Anna Sitar', handle: '@annaxsitar', platform: 'TikTok', followers: '待核实', sizeBand: '10万及以上', country: '美国', niche: '生活方式', email: 'annaxsitar@example.com', profileUrl: 'https://www.tiktok.com/@annaxsitar' },
  { id: 'd7', name: 'Linus Tech Tips', handle: '@LinusTechTips', platform: 'YouTube', followers: '待核实', sizeBand: '10万及以上', country: '加拿大', niche: '科技测评', email: 'linustechtips@example.com', profileUrl: 'https://www.youtube.com/@LinusTechTips' }
];

function safeProfileUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ['www.youtube.com', 'www.instagram.com', 'www.tiktok.com'].includes(url.hostname) ? url.href : '';
  } catch { return ''; }
}

let discoveryCriteria = null;
const originalCreators = creators;
creators = function () {
  const banner = `<section class="discovery-banner">
    <div class="discovery-icon" aria-hidden="true">⌕</div>
    <div class="discovery-copy">
      <div class="discovery-kicker">CREATOR DISCOVERY <span>聚星接入预留</span></div>
      <h2>描述你想找的达人</h2>
      <p>输入内容方向、目标市场和合作要求，先体验需求输入与结果筛选。</p>
    </div>
    <button class="primary" id="openDiscovery">按需求找达人 <span aria-hidden="true">↗</span></button>
  </section>`;
  return originalCreators().replace('<div class="toolbar">', banner + '<div class="toolbar">');
};

function defaultDiscoveryCriteria() {
  const selected = project(projectFilter) || data.projects[0];
  return {
    project: selected?.id || '',
    requirement: '',
    platform: ['YouTube', 'Instagram', 'TikTok'].includes(selected?.platform) ? selected.platform : '不限',
    country: ['美国', '英国', '加拿大'].includes(selected?.market) ? selected.market : '不限',
    size: '不限'
  };
}

function sampleMatches() {
  const d = discoveryCriteria;
  return discoverySamples.filter(c =>
    (d.platform === '不限' || c.platform === d.platform) &&
    (d.country === '不限' || c.country === d.country) &&
    (d.size === '不限' || c.sizeBand === d.size)
  );
}

function discoveryForm() {
  const d = discoveryCriteria;
  return `<form id="discoveryForm" class="discovery-form">
    <div class="discovery-fields">
      <label class="formfield">归入项目<select name="project" required>${projectOptions(d.project, false)}</select></label>
      <label class="formfield">平台<select name="platform">${options(['不限', 'YouTube', 'Instagram', 'TikTok'], d.platform)}</select></label>
    </div>
    <label class="formfield">寻找要求 <span class="required">必填</span>
      <textarea name="requirement" required maxlength="1200" placeholder="例如：寻找美国居家生活类 YouTube 达人，粉丝 5万—20万，近期有家电测评内容，适合推广便携投影仪。">${esc(d.requirement)}</textarea>
    </label>
    <p class="field-help">可写内容方向、目标受众、预算、排除条件和交付形式</p>
    <div class="discovery-fields">
      <label class="formfield">目标地区<select name="country">${options(['不限', '美国', '英国', '加拿大'], d.country)}</select></label>
      <label class="formfield">粉丝量级<select name="size">${options(['不限', '10万以下', '10万及以上'], d.size)}</select></label>
    </div>
    <div class="search-integrity"><strong>当前为界面演示</strong><span>平台、地区和演示量级会筛选预置样例；文字要求暂不自动解析，也不会调用聚星。</span></div>
    <div class="formactions"><button type="button" data-close>取消</button><button class="primary" type="submit">预览模拟结果 ↗</button></div>
  </form>`;
}

function discoveryResults() {
  const d = discoveryCriteria;
  const cards = sampleMatches().map(c => {
    const exists = data.creators.some(x => x.project === d.project && x.platform === c.platform && x.handle.toLowerCase() === c.handle.toLowerCase());
    const profileUrl = safeProfileUrl(c.profileUrl);
    return `<div class="sample-card"><i class="avatar">${esc(c.name[0])}</i><div class="sample-main">
      <strong>${esc(c.name)}</strong><small>${esc(c.handle)} · ${esc(c.platform)} · ${esc(c.country)}</small>
      <p>${esc(c.niche)} <span>·</span> 粉丝数待接入</p>
    </div><div class="sample-actions">${profileUrl ? `<a class="profile-link" href="${esc(profileUrl)}" target="_blank" rel="noopener noreferrer" aria-label="查看 ${esc(c.name)} 的 ${esc(c.platform)} 主页">查看主页 ↗</a>` : ''}<button class="${exists ? '' : 'primary'}" data-add-sample="${c.id}" ${exists ? 'disabled' : ''}>${exists ? '已在名单' : '加入名单 ＋'}</button></div></div>`;
  }).join('');
  return `<div class="criteria-box"><span>你的寻找要求</span><p>${esc(d.requirement)}</p><small>${esc(project(d.project)?.name || '项目')} · ${esc(d.platform)} · ${esc(d.country)} · ${esc(d.size)}</small></div>
    <div class="results-head"><div><h3>样例达人 <span>${sampleMatches().length}</span></h3><p>公开主页仅供体验跳转；筛选结果及资料并非聚星推荐，请以达人主页为准</p></div><button id="editDiscovery">修改条件</button></div>
    <div class="result-list">${cards || '<div class="empty">没有符合条件的样例达人。放宽平台、地区或粉丝量级后再试。</div>'}</div>
    <div class="formactions"><button data-close>完成</button></div>`;
}

function showDiscovery(stage = 'form') {
  discoveryCriteria ||= defaultDiscoveryCriteria();
  const modal = $('#modal');
  modal.classList.add('discovery-dialog');
  const content = `<div class="discovery-modal">
    <div class="discovery-modal-head"><div><div class="eyebrow">CREATOR DISCOVERY · 交互预览</div><h2>按需求找达人</h2><p class="sub">留下清晰的寻找要求，后续可在这里对接聚星搜索。</p></div><span class="tag gray">模拟体验</span></div>
    ${stage === 'form' ? discoveryForm() : discoveryResults()}
  </div>`;
  if (modal.open) modal.innerHTML = content;
  else openDialog(content);
}

$('#modal').addEventListener('close', () => {
  $('#modal').classList.remove('discovery-dialog');
  render();
});

document.addEventListener('click', e => {
  const button = e.target.closest('button');
  if (!button) return;
  if (button.id === 'openDiscovery') {
    discoveryCriteria = defaultDiscoveryCriteria();
    showDiscovery();
  }
  if (button.id === 'editDiscovery') showDiscovery('form');
  if (!button.dataset.addSample) return;
  const candidate = discoverySamples.find(c => c.id === button.dataset.addSample);
  const selected = project(discoveryCriteria?.project);
  if (!candidate || !selected) return;
  if (data.creators.some(c => c.project === selected.id && c.platform === candidate.platform && c.handle.toLowerCase() === candidate.handle.toLowerCase())) {
    toast('这位达人已在该项目名单中');
    return;
  }
  data.creators.push({
    ...candidate,
    id: crypto.randomUUID(),
    project: selected.id,
    owner: selected.owner,
    status: '待联系',
    reason: '',
    note: `来自模拟寻找达人。需求：${discoveryCriteria.requirement}`,
    contacted: false,
    replied: false
  });
  save();
  showDiscovery('results');
  toast(`已加入「${selected.name}」的红人名单`);
});

document.addEventListener('submit', e => {
  if (e.target.id !== 'discoveryForm') return;
  e.preventDefault();
  discoveryCriteria = Object.fromEntries(new FormData(e.target));
  showDiscovery('results');
});
