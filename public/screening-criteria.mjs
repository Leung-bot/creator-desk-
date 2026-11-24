import { candidateFreshness } from './screening-results.mjs?v=feishu1';

const esc=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={min_subscribers:'订阅数下限',max_subscribers:'订阅数上限',min_average_views:'最近 10 条均播下限',declared_countries:'频道自设地区'};

export function hardFilterFields(filters={}) {
  return `<fieldset class="screening-hard-filters"><legend>深筛前执行的硬条件</legend><p class="field-help">只填写本次明确要求的数值；留空表示不限制。播放门槛按最近 10 条公开上传的有效播放数计算，包含不同视频形式；不足 10 个有效样本会暂缓入队。频道自设地区不代表受众地区或实际居住地。</p>${['min_subscribers','max_subscribers','min_average_views'].map(key=>`<label>${labels[key]}<input name="hard_filter_${key}" type="number" min="0" max="9007199254740991" step="${key==='min_average_views'?'any':'1'}" value="${esc(filters[key])}"></label>`).join('')}<label>允许的频道自设地区（国家代码）<input name="hard_filter_declared_countries" maxlength="100" value="${esc(filters.declared_countries?.join(', '))}" placeholder="例如 US；多个用逗号分隔"></label><p class="field-help">确认后程序按这些值过滤，Agent 继续核对品类及其他明确要求；待核实事项不会自动成为淘汰条件。</p></fieldset>`;
}

export function readHardFilters(read) {
  const filters={};
  for(const key of ['min_subscribers','max_subscribers','min_average_views']){const value=String(read('hard_filter_'+key) ?? '').trim();if(value)filters[key]=Number(value);}
  const countries=String(read('hard_filter_declared_countries') ?? '').trim();
  if(countries)filters.declared_countries=[...new Set(countries.split(/[,，\s]+/).filter(Boolean).map(value=>value.toUpperCase()))];
  return Object.keys(filters).length?{hard_filters:filters}:{};
}

export function hardFiltersError(filters={}) {
  for(const key of ['min_subscribers','max_subscribers','min_average_views'])if(filters[key]!==undefined&&(!Number.isFinite(filters[key])||filters[key]<0||filters[key]>Number.MAX_SAFE_INTEGER||key!=='min_average_views'&&!Number.isInteger(filters[key])))return '请填写有效的非负硬条件数值。';
  if(filters.min_subscribers!==undefined&&filters.max_subscribers!==undefined&&filters.min_subscribers>filters.max_subscribers)return '订阅数上限不能低于下限。';
  if(filters.declared_countries?.some(code=>!/^[A-Z]{2}$/.test(code)))return '频道地区请填写两位国家代码，例如 US。';
  return null;
}

export function hardFilterSummary(filters={}) {
  return `<p>深筛前硬条件：${Object.entries(filters).map(([key,value])=>`${esc(labels[key] || key)} ${esc(Array.isArray(value)?value.join(', '):value)}`).join('；') || '未指定程序过滤条件'}</p>`;
}

const numeric=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const format=new Intl.NumberFormat('en-US',{maximumFractionDigits:0});
const preciseFormat=new Intl.NumberFormat('en-US',{maximumFractionDigits:20});
const compactFractionFormat=new Intl.NumberFormat('en-US',{maximumFractionDigits:2,useGrouping:false});
export const formatFilterNumber=value=>numeric(value)?format.format(value):'—';
export function formatCompactFilterNumber(value) {
  if(!numeric(value))return '—';
  if(value<1000)return preciseFormat.format(value);
  let unit=value>=1e9?1e9:value>=1e6?1e6:1e3;
  // Carry rounding into the next unit rather than displaying 1,000K.
  if(Number((value/unit).toFixed(1))>=1000&&unit<1e9)unit*=1000;
  const scaled=value/unit;
  return (unit===1e3?scaled.toFixed(Number.isInteger(scaled)?0:1):compactFractionFormat.format(scaled))+(unit===1e9?'B':unit===1e6?'M':'K');
}
const statuses={pass:'通过',fail:'不达标',unknown:'缺数据',pending:'未查播放',unavailable:'未分类'};
const tabs=[['all','全部'],['pass','通过'],['fail','不达标'],['unknown','缺数据']];
const rowStatus=value=>Object.hasOwn(statuses,value)?value:'unavailable';
const channelId=value=>typeof value==='string'&&/^UC[A-Za-z0-9_-]{22}$/.test(value);
const domKey=value=>Array.from(String(value)).map(char=>/[A-Za-z0-9_-]/.test(char)?char:'_'+char.codePointAt(0).toString(16)+'_').join('');

export function hardFilterTags(filters={}) {
  const tags=[];
  if(numeric(filters.min_subscribers)||numeric(filters.max_subscribers)){
    const min=filters.min_subscribers,max=filters.max_subscribers;
    tags.push(`订阅 ${numeric(min)&&numeric(max)?formatFilterNumber(min)+'–'+formatFilterNumber(max):numeric(min)?'≥ '+formatFilterNumber(min):'≤ '+formatFilterNumber(max)}`);
  }
  if(numeric(filters.min_average_views))tags.push(`近 10 条均播 ≥ ${formatFilterNumber(filters.min_average_views)}`);
  if(filters.declared_countries?.length)tags.push(`自设地区 ${filters.declared_countries.join(' / ')}`);
  return tags.length?`<div class="filter-rules" aria-label="深筛前硬条件"><span class="filter-rules-label">硬条件</span>${tags.map(tag=>`<span class="filter-rule">${esc(tag)}</span>`).join('')}</div>`:'';
}

export function discoveryMetrics(discovery={}) {
  const calls=discovery.searchCalls || {},stats=discovery.statistics || {},filtering=discovery.filtering;
  const searchTitle=`搜索已预约 ${formatFilterNumber(calls.reserved)} / ${formatFilterNumber(calls.limit)} 次；完成 ${formatFilterNumber(calls.completed)}，未知 ${formatFilterNumber(calls.unknown)}，剩余 ${formatFilterNumber(calls.remaining)}`;
  const metrics=[
    ['搜索次数',`${formatFilterNumber(calls.reserved)}<span class="filter-kpi-denominator"> / ${formatFilterNumber(calls.limit)}</span>`,'',searchTitle],
    ['独立频道',formatFilterNumber(stats.uniqueChannels),'',''],
    ['硬条件通过',formatFilterNumber(filtering?.passed),'pass',''],
    ['不达标排除',formatFilterNumber(filtering?.failed),'fail',''],
    ['缺数据',formatFilterNumber(filtering?.unknown),'unknown','必需数据不足，暂不进入深筛'],
    ['未查播放',formatFilterNumber(filtering?.pending),'pending','未核验播放数据，不计入不达标'],
  ];
  return `<div class="discovery-funnel"><dl class="filter-kpis" aria-label="找人漏斗">${metrics.map(([label,value,tone,title])=>`<div class="filter-kpi"${tone?` data-tone="${tone}"`:''}${title?` title="${esc(title)}"`:''}><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>${hardFilterTags(filtering?.rules)}<div class="filter-funnel-note"><span>已入队 ${formatFilterNumber(stats.admitted)} / ${formatFilterNumber(discovery.targetCount)} 位</span>${calls.unknown>0?`<span class="filter-badge" data-status="unknown">搜索结果未知 ${formatFilterNumber(calls.unknown)}</span>`:''}${calls.failed>0?`<span class="filter-badge" data-status="fail">搜索未完成 ${formatFilterNumber(calls.failed)}</span>`:''}</div></div>`;
}

function channelNames(candidates) {
  const names=new Map();
  for(const candidate of candidates || []){
    if(candidateFreshness(candidate)==='expired')continue;
    const id=candidate?.channel_id || candidate?.body?.channel?.id,title=candidate?.body?.channel?.title,handle=candidate?.body?.channel?.handle;
    const name=typeof title==='string'&&title.trim()?title.trim():typeof handle==='string'&&handle.startsWith('@')?handle.trim():'';
    if(channelId(id)&&name)names.set(id,name);
  }
  return names;
}
const actual=(row,keys)=>row.checks?.find(check=>keys.includes(check.key))?.actual;
const formatValue=value=>Array.isArray(value)?value.join(' / '):numeric(value)?formatFilterNumber(value):typeof value==='string'&&value.trim()?value:'—';
function checkReason(check) {
  if(check.status==='unknown')return ({min_subscribers:'订阅数未公开',max_subscribers:'订阅数未公开',declared_countries:'地区未公开',min_average_views:'播放数据不足'}[check.key] || '必需资料未取得');
  const value=formatValue(check.expected);
  return ({min_subscribers:`订阅 < ${value}`,max_subscribers:`订阅 > ${value}`,declared_countries:`地区非 ${value}`,min_average_views:`均播 < ${value}`}[check.key] || '未满足确认条件');
}
function rowReason(row) {
  const status=rowStatus(row.status);
  if(status==='pass')return '已满足本轮硬条件';
  if(status==='pending')return '播放尚未核验';
  const checks=(row.checks || []).filter(check=>check.status===(status==='fail'?'fail':'unknown'));
  return [...new Set(checks.map(checkReason))].join(' · ') || (status==='unknown'?'频道资料未取得':'待人工核实');
}

export function completedDiscoverySummary(discovery={}) {
  const calls=discovery.searchCalls || {},stats=discovery.statistics || {},filtering=discovery.filtering;
  const metrics=[
    ['搜索',`${formatFilterNumber(calls.reserved)}/${formatFilterNumber(calls.limit)}`,''],
    ['召回',`${formatFilterNumber(stats.uniqueChannels)} 频道`,''],
    ['硬条件通过',`${formatFilterNumber(filtering?.passed)} 位`,'pass'],
    ['排除',formatFilterNumber(filtering?.failed),''],
    ['缺数据',formatFilterNumber(filtering?.unknown),'unknown'],
    ['未查播放',formatFilterNumber(filtering?.pending),''],
  ];
  return `<span class="discovery-summary-title" role="heading" aria-level="2"><svg aria-hidden="true" viewBox="0 0 16 16" fill="none"><path d="m3.5 8 3 3 6-6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>找人已完成</span><span class="discovery-summary-metrics" role="list" aria-label="找人漏斗">${metrics.map(([label,value,tone])=>`<span class="discovery-summary-metric" role="listitem"${tone?` data-tone="${tone}"`:''}>${label} <strong>${value}</strong></span>`).join('')}</span><span class="discovery-summary-toggle"><span class="filter-label-expand">展开过滤明细</span><span class="filter-label-collapse">收起过滤明细</span></span>`;
}

export function filterProgress(filtering,{candidates=[],viewKey='filter',compact=false,discovery={}}={}) {
  if(!filtering&&!compact)return '';
  if(!filtering)return `<section class="screening-filter-progress is-compact" data-filter-view="${esc(viewKey)}"><details class="filter-evidence" data-filter-details><summary class="discovery-summary-strip">${completedDiscoverySummary(discovery)}</summary><p class="filter-table-note">此任务未保存可展示的过滤明细。</p></details></section>`;
  const rows=(filtering.decisions || []).filter(row=>channelId(row.channelId)),names=channelNames(candidates),key=domKey(viewKey),panelId=`filter-panel-${key}`;
  const summary=compact?completedDiscoverySummary({...discovery,filtering}):`<span>查看过滤依据</span><span class="filter-evidence-meta">${formatFilterNumber(rows.length)} 个频道</span>`;
  return `<section class="screening-filter-progress${compact?' is-compact':''}" data-filter-view="${esc(viewKey)}"><details class="filter-evidence" data-filter-details><summary${compact?' class="discovery-summary-strip"':''}>${summary}</summary><div class="filter-evidence-content">${compact?`<div class="filter-detail-intro"><span>过滤依据 · ${formatFilterNumber(rows.length)} 个频道</span>${hardFilterTags(filtering.rules)}</div>`:''}<div class="filter-tabs" role="tablist" aria-label="过滤状态">${tabs.map(([status,label],index)=>`<button type="button" role="tab" id="filter-tab-${key}-${status}" data-filter-status="${status}" aria-selected="${index===0}" aria-controls="${panelId}" tabindex="${index===0?'0':'-1'}">${label}<span class="filter-tab-count">${formatFilterNumber(status==='all'?rows.length:rows.filter(row=>row.status===status).length)}</span></button>`).join('')}</div><div class="filter-table-scroll" data-filter-scroll role="tabpanel" id="${panelId}" aria-labelledby="filter-tab-${key}-all" tabindex="0"><table class="filter-table"><caption class="filter-sr-only">频道硬条件过滤依据；K/M 为显示简写，悬停查看精确数字。</caption><thead><tr><th scope="col">频道</th><th scope="col" class="filter-number">订阅数</th><th scope="col" class="filter-number">近 10 条均播</th><th scope="col">地区</th><th scope="col">状态 / 依据</th></tr></thead><tbody>${rows.map(row=>{
    const name=names.get(row.channelId),status=rowStatus(row.status),subscribers=actual(row,['min_subscribers','max_subscribers']),views=actual(row,['min_average_views']),country=actual(row,['declared_countries']);
    const shortId=row.channelId.slice(0,8)+'…'+row.channelId.slice(-4);
    return `<tr data-filter-row="${status}"><td class="filter-channel"><a href="https://www.youtube.com/channel/${esc(row.channelId)}" target="_blank" rel="noopener noreferrer" aria-label="查看 ${esc(name || row.channelId)} 的 YouTube 频道" title="${esc(name || row.channelId)}"><span class="filter-channel-icon" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none"><rect x="2.5" y="4.5" width="15" height="11" rx="3" stroke="currentColor"/><path d="m8.5 7 4.5 3-4.5 3V7Z" fill="currentColor"/></svg></span><span class="filter-channel-copy"><span class="filter-channel-name${name?'':' is-fallback filter-channel-id'}">${esc(name || shortId)}</span>${name?`<span class="filter-channel-id">${esc(shortId)}</span>`:''}</span></a></td><td class="filter-number filter-subscribers" data-label="订阅数"${numeric(subscribers)?` title="${esc(preciseFormat.format(subscribers))}"`:''}>${formatCompactFilterNumber(subscribers)}</td><td class="filter-number filter-views" data-label="近 10 条均播"${numeric(views)?` title="${esc(preciseFormat.format(views))}"`:''}>${formatCompactFilterNumber(views)}</td><td class="filter-country" data-label="自设地区">${esc(formatValue(country))}</td><td class="filter-outcome"><span class="filter-badge" data-status="${status}">${statuses[status]}</span><span class="filter-reason" data-status="${status}">${esc(rowReason(row))}</span></td></tr>`;
  }).join('')}<tr data-filter-empty${rows.length?' hidden':''}><td colspan="5">当前状态暂无频道</td></tr></tbody></table></div><p class="filter-table-note">频道自设地区不代表受众分布。未查播放仅列在“全部”，不计入不达标。</p></div></details></section>`;
}

function setFilterStatus(view,status,{focus=false,resetScroll=true}={}) {
  if(!tabs.some(([value])=>value===status))return;
  const buttons=[...view.querySelectorAll('[data-filter-status]')];
  for(const button of buttons){const selected=button.dataset.filterStatus===status;button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;}
  const rows=[...view.querySelectorAll('[data-filter-row]')];
  for(const row of rows)row.hidden=status!=='all'&&row.dataset.filterRow!==status;
  const empty=view.querySelector('[data-filter-empty]');if(empty)empty.hidden=rows.some(row=>!row.hidden);
  const panel=view.querySelector('[data-filter-scroll]'),selected=buttons.find(button=>button.dataset.filterStatus===status);
  if(panel){panel.setAttribute('aria-labelledby',selected.id);if(resetScroll)panel.scrollTop=0;}
  if(focus)selected?.focus({preventScroll:true});
}

// These interactions only hide/show saved rows. They never request or alter data.
export function handleFilterClick(event,root) {
  const button=event.target.closest?.('[data-filter-status]');
  if(!tabs.some(([status])=>status===button?.dataset?.filterStatus))return false;
  const view=button?.closest?.('[data-filter-view]');
  if(!view||!root.contains?.(view))return false;
  event.preventDefault();setFilterStatus(view,button.dataset.filterStatus);return true;
}

export function handleFilterKeydown(event,root) {
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return false;
  const button=event.target.closest?.('[data-filter-status]'),view=button?.closest?.('[data-filter-view]');
  if(!tabs.some(([status])=>status===button?.dataset?.filterStatus))return false;
  if(!view||!root.contains?.(view))return false;
  const index=tabs.findIndex(([status])=>status===button.dataset.filterStatus);
  const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
  event.preventDefault();event.stopPropagation?.();setFilterStatus(view,tabs[next][0],{focus:true});return true;
}

export function captureFilterViews(root) {
  return [...(root?.querySelectorAll?.('[data-filter-view]') || [])].filter(view=>view.dataset?.filterView).map(view=>({
    key:view.dataset.filterView,open:view.querySelector('[data-filter-details]')?.open,
    selected:view.querySelector('[data-filter-status][aria-selected="true"]')?.dataset.filterStatus || 'all',
    top:view.querySelector('[data-filter-scroll]')?.scrollTop || 0,
    focused:[...view.querySelectorAll('[data-filter-status]')].find(button=>button===view.ownerDocument?.activeElement)?.dataset.filterStatus,
  }));
}

export function restoreFilterViews(root,saved) {
  for(const view of root?.querySelectorAll?.('[data-filter-view]') || []){
    const state=saved.find(item=>item.key===view.dataset?.filterView);if(!state)continue;
    const details=view.querySelector('[data-filter-details]');if(details)details.open=state.open;
    setFilterStatus(view,state.selected,{focus:!!state.focused,resetScroll:false});
    const panel=view.querySelector('[data-filter-scroll]');if(panel)panel.scrollTop=state.top;
  }
}
