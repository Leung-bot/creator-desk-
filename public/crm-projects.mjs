import { esc } from './shared/html.mjs';
export const projectTabs = {overview:'项目概览',creators:'达人名单',followups:'跟进待办',activity:'沟通记录',removed:'已移出'};
export function parseProjectRoute(hash) {
  const match = /^project\/([^/]+)(?:\/(overview|creators|followups|activity|removed))?$/.exec(hash);
  if (!match) return null;
  try { return {id:decodeURIComponent(match[1]),tab:match[2] || 'overview'}; } catch { return null; }
}
export function parseCreatorRoute(hash) {
  const match=/^creator\/([^/?]+)(?:\?([^#]*))?$/.exec(hash);
  if(!match)return null;
  try{return {id:decodeURIComponent(match[1]),projectId:new URLSearchParams(match[2]||'').get('project')||''};}catch{return null;}
}
export function projectRows(data, projectId, {query='',status='',owner='',removed=false}={}) {
  const creators = new Map(data.creators.map(c => [c.id,c]));
  const q = query.trim().toLowerCase();
  return (removed ? data.archivedLinks || [] : data.links).filter(l => l.project_id === projectId && (removed || !l.archived_at))
    .map(link => ({link,creator:creators.get(link.creator_id)}))
    .filter(({link,creator:c}) => c && (!status || link.status === status) && (!owner || link.owner_id === owner) &&
      (!q || [c.name,c.handle,c.email,c.country,c.niche,link.note].some(v => String(v || '').toLowerCase().includes(q))))
    .sort((a,b) => String(b.link.updated_at || '').localeCompare(String(a.link.updated_at || '')) || a.link.id.localeCompare(b.link.id));
}
export function projectMetrics(data, projectId, today) {
  const rows = projectRows(data,projectId);
  const tasks = rows.filter(({link:l,creator:c}) => l.next_followup && !c.do_not_contact)
    .sort((a,b) => a.link.next_followup.localeCompare(b.link.next_followup) || a.link.id.localeCompare(b.link.id));
  return {rows,tasks,total:rows.length,cooperated:rows.filter(r => r.link.status === '已合作').length,
    pending:rows.filter(r => r.link.status === '待处理').length,
    overdue:tasks.filter(r => r.link.next_followup < today).length,due:tasks.filter(r => r.link.next_followup === today).length};
}
export function renderProjectRosterResults({data,projectId,query='',status='',owner='',page=1,removed=false,action,badge,statusBadge,ownerName,dateTime,canEdit,canManageLink}) {
  const rows = projectRows(data,projectId,{query,status,owner,removed}), max = Math.max(1,Math.ceil(rows.length/25)), current = Math.max(1,Math.min(page,max));
  const recordButton = ({link:l,creator:c}) => (canManageLink(l) || canEdit(c)) ? action('记录沟通',`data-project-record="${esc(l.id)}"`) : '';
  return `<div class="tablewrap"><table class="project-roster"><thead><tr><th>达人 / 共享档案</th><th>本项目状态</th><th>本项目报价</th><th>合作负责人</th><th>${removed?'移出时间':'下次跟进'}</th><th>本项目备注</th><th>操作</th></tr></thead><tbody>${rows.slice((current-1)*25,current*25).map(row => {const {link:l,creator:c}=row;return `<tr><td><button type="button" class="textbtn" data-detail="${esc(c.id)}" aria-label="查看 ${esc(c.name)} 的团队共享档案">${esc(c.name)}</button><small>${esc(c.platform)} / ${esc(c.handle || '未填写账号')}</small>${c.do_not_contact?badge('全局不再联系','danger'):''}</td><td>${statusBadge(l.status)}</td><td>${l.quote?esc(`${l.currency} ${l.quote}`):'未记录'}</td><td>${esc(ownerName(l.owner_id))}</td><td>${removed?esc(dateTime(l.archived_at)):esc(l.next_followup || '未安排')}</td><td class="project-note-cell">${esc(l.note || '—')}</td><td><div class="project-row-actions">${canManageLink(l)?removed?action('恢复到本项目',`data-restore-link="${esc(l.id)}"`):action('编辑合作',`data-edit-link="${esc(l.id)}"`)+recordButton(row)+action('移出本项目',`data-archive-link="${esc(l.id)}"`):removed?'仅查看':recordButton(row)}</div></td></tr>`;}).join('') || `<tr><td colspan="7" class="project-empty">${query || status || owner?'没有符合筛选条件的记录':removed?'暂无已移出的达人':'本项目还没有达人。可以从共享档案添加，或新建档案。'}</td></tr>`}</tbody></table></div>
    <div class="tablefoot"><span>${rows.length} 位 / 仅限本项目</span><div class="actions"><button type="button" data-project-page="${current-1}" ${current<=1?'disabled':''}>上一页</button><span>${current} / ${max}</span><button type="button" data-project-page="${current+1}" ${current>=max?'disabled':''}>下一页</button></div></div>`;
}
export function renderProjectWorkspace({data,projectId,tab='overview',query='',status='',owner='',page=1,activity={},today,
  heading,action,badge,statusBadge,ownerName,dateTime,canWrite,canEdit,canManageLink}) {
  const p = data.projects.find(p => p.id === projectId);
  if (!p) return heading('项目不存在','请返回项目列表重新选择。',action('返回项目列表','data-nav="projects"'));
  const m = projectMetrics(data,p.id,today), removedCount = projectRows(data,p.id,{removed:true}).length;
  const stats = `<div class="stats project-stats">${[['项目达人',m.total],['合作已确认',m.cooperated],['今日 / 逾期',`${m.due} / ${m.overdue}`],['回复待处理',m.pending]].map(([label,n]) => `<div class="stat"><label>${label}</label><strong>${n}</strong></div>`).join('')}</div>`;
  const recordButton = ({link:l,creator:c}) => (canManageLink(l) || canEdit(c)) ? action('记录沟通',`data-project-record="${esc(l.id)}"`) : '';
  const roster = removed => {
    return `<div class="toolbar project-toolbar"><label class="filter-field search-field">搜索本项目<input id="projectSearch" type="search" value="${esc(query)}" placeholder="达人、账号、市场或项目备注"></label><label class="filter-field">本项目合作状态<select id="projectStatus"><option value="">全部状态</option>${['待联系','待回复','待处理','洽谈中','已合作','未合作'].map(s => `<option ${s === status?'selected':''}>${s}</option>`).join('')}</select></label><label class="filter-field">合作负责人<select id="projectOwner"><option value="">全部负责人</option>${data.members.map(u => `<option value="${esc(u.id)}" ${u.id === owner?'selected':''}>${esc(u.name)}</option>`).join('')}</select></label></div>
    <div data-project-roster-results>${renderProjectRosterResults({data,projectId:p.id,query,status,owner,page,removed,action,badge,statusBadge,ownerName,dateTime,canEdit,canManageLink})}</div>`;
  };
  const tasks = (limit=Infinity) => m.tasks.slice(0,limit).map(row => {const {link:l,creator:c}=row;return `<div class="task"><div class="task-main"><b>${esc(c.name)}</b><small>${esc(ownerName(l.owner_id))} / ${esc(l.status)}</small></div><span class="task-date ${l.next_followup<today?'overdue':''}">${esc(l.next_followup)}${l.next_followup<today?' / 逾期':''}</span><div class="actions">${canManageLink(l)?action('调整安排',`data-edit-link="${esc(l.id)}"`):''}${recordButton(row)}</div></div>`;}).join('') || '<p class="project-empty">本项目暂无跟进安排。</p>';
  const timeline = () => `<section class="panel"><div class="panelhead"><h2>本项目沟通记录</h2>${action('刷新记录','data-project-activities="refresh"')}</div>${activity.error?`<div class="notice error" role="alert">${esc(activity.error)} ${action('重试','data-project-activities="refresh"')}</div>`:''}${activity.loading&&!activity.items?.length?'<p role="status">正在加载本项目沟通…</p>':(activity.items || []).map(a => `<article class="activity project-activity"><div><div class="activity-top"><h3>${esc(a.subject || {outbound:'已发出的沟通',inbound:'收到回复',note:'沟通备注'}[a.kind] || '沟通记录')}</h3><small>${esc(dateTime(a.occurred_at))}</small></div><p class="plain-note">${esc(a.body)}</p><small>${esc(data.creators.find(c => c.id === a.creator_id)?.name || '达人')} / ${esc(ownerName(a.actor_id))}</small></div></article>`).join('') || '<p class="project-empty">本项目还没有沟通记录。</p>'}${activity.nextOffset!=null?action(activity.loading?'加载中…':'加载更早记录',`data-project-activities="more" ${activity.loading?'disabled':''}`):''}</section>`;
  const content = tab === 'creators' ? roster(false) : tab === 'removed' ? roster(true) : tab === 'activity' ? timeline() : tab === 'followups' ? `<section class="panel"><div class="panelhead"><h2>本项目全部跟进</h2>${badge(`${m.tasks.length} 项`,'neutral')}</div>${tasks()}</section>` : `${stats}<div class="crm-grid"><section class="panel"><div class="panelhead"><h2>项目说明</h2>${canEdit(p)?action('编辑项目',`data-edit-project="${esc(p.id)}"`):''}</div><p class="plain-note project-brief">${esc(p.brief || '尚未填写项目说明。')}</p></section><section class="panel"><div class="panelhead"><h2>接下来要跟进</h2>${action('查看全部', 'data-project-tab="followups"')}</div>${tasks(5)}</section></div><section class="panel section"><div class="panelhead"><h2>本项目合作进展</h2>${action('管理名单','data-project-tab="creators"')}</div><div class="project-status-summary">${['待联系','待回复','待处理','洽谈中','已合作','未合作'].map(s => `<div>${statusBadge(s)}<strong>${m.rows.filter(r=>r.link.status===s).length}</strong></div>`).join('')}</div></section>`;
  return `<div class="project-workspace">${action('返回项目列表','data-nav="projects"')}${heading(p.name,`${p.client || '未填写客户'} · 项目负责人：${ownerName(p.owner_id)}`,`${badge(p.status || '进行中','neutral')}${action('AI / YouTube 初筛',`data-screening-project="${esc(p.id)}"`)}${canWrite? action('＋ 添加达人',`data-project-add="${esc(p.id)}"`,true):''}`)}<nav class="project-tabs" aria-label="本项目功能">${Object.entries(projectTabs).map(([key,label])=>`<button type="button" data-project-tab="${key}" ${tab===key?'aria-current="page" class="active"':''}>${label}${key==='creators'?` <span>${m.total}</span>`:key==='removed'?` <span>${removedCount}</span>`:''}</button>`).join('')}</nav>${content}</div>`;
}
renderProjectWorkspace.rosterResults = renderProjectRosterResults;
