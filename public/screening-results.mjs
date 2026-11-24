import { parseYouTubeInput } from './screening-input.mjs';
import { screeningErrorMessage } from './screening-errors.mjs?v=results22';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const verdicts={priority:'优先复核',consider:'备选',insufficient:'资料不足',not_fit:'暂不符合'};
const groups={...verdicts,needs_review:'需要人工审查',pending:'尚在处理',failed:'读取或处理失败',unknown_outcome:'请求结果未知',invalid:'输入无效',duplicate:'同频道重复',expired:'资料已过期',attached:'已加入项目',held:'已暂缓',skipped:'本轮已跳过'};
const stages={collect:'读取公开资料',research:'资料研究',analyze:'匹配分析',review:'独立审查'};
const number=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0?new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1}).format(value):'未知';
const control=(label,action,id,disabled=false,primary=false)=>`<button type="button" class="${primary?'primary':''}" data-screening-action="${action}" data-candidate="${esc(id)}" ${action==='agent_candidate'?'aria-haspopup="dialog"':''} ${disabled?'disabled':''}>${esc(label)}</button>`;

export function candidateFreshness(candidate,now=Date.now()){
 const body=candidate.body??{},values=[body.expiresAt,body.initialSnapshot?.expiresAt,body.snapshot?.expiresAt].filter(value=>value!=null);
 if(candidate.stage==='expired'||body.expired||values.some(value=>(typeof value==='number'?value:Date.parse(value))<=now))return 'expired';
 return body.expiresAt&&values.length&&values.every(value=>Number.isFinite(typeof value==='number'?value:Date.parse(value)))?'fresh':'unknown';
}
export function candidateResultGroup(candidate,now=Date.now()){
 const body=candidate.body??{};
 if(candidateFreshness(candidate,now)==='expired')return 'expired';
 if(candidate.stage==='attached')return 'attached';
 if(body.humanDecision?.action==='reject')return 'skipped';
 if(body.humanDecision?.action==='hold')return 'held';
 if(['failed','unknown_outcome','invalid','duplicate'].includes(candidate.stage))return candidate.stage;
 if(candidate.stage!=='human')return 'pending';
 if(body.errorCode||body.review?.action&&body.review.action!=='ready_for_human')return 'needs_review';
 return Object.hasOwn(verdicts,body.assessment?.verdict)?body.assessment.verdict:'needs_review';
}
export function candidateGaps(candidate){
 const b=candidate.body??{};
 return [...new Set([...(Array.isArray(b.research?.missing)?b.research.missing:[]),...(Array.isArray(b.assessment?.missing)?b.assessment.missing:[]),...(Array.isArray(b.review?.requests)?b.review.requests:[])].filter(value=>typeof value==='string'&&value.trim()).map(value=>value.trim()))];
}
export function needsGapAcknowledgement(candidate){
 const b=candidate.body??{};
 return candidateGaps(candidate).length>0||['insufficient','not_fit'].includes(b.assessment?.verdict)||!!b.stopReason||b.review?.action!=='ready_for_human';
}
export function youtubeSource(url,label,demo=false){
 if(demo)return `<span>${esc(label)}（虚构来源，不可跳转）</span>`;
 try{
  const parsed=parseYouTubeInput(url),u=new URL(url);
  if(!parsed||!['http:','https:'].includes(u.protocol)||u.username||u.password||!['youtube.com','www.youtube.com','m.youtube.com','youtu.be'].includes(u.hostname.toLowerCase()))throw Error();
  return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
 }catch{return `<span>${esc(label)}（来源链接不可用）</span>`;}
}
export function citationMarkup(items,docs,demo=false){
 if(!Array.isArray(items)||!Array.isArray(docs))return '';
 return items.slice(0,8).map(c=>{
  if(!c||typeof c.quote!=='string'||!c.quote.trim())return '';
  const doc=docs.find(d=>d.id===c.source_id),normalize=value=>value.replace(/\r\n/g,'\n');
  if(!doc||typeof doc.text!=='string'||!normalize(doc.text).includes(normalize(c.quote)))return '<p class="result-citation-missing">有一条引用未能在当前原文中核对，请人工确认。</p>';
  return `<blockquote>${esc(c.quote)}<footer>${doc.kind==='youtube_api'?'YouTube API 字段快照 / 程序计算；':''}${youtubeSource(doc.url,doc.kind==='youtube_api'?'查看对应频道':'查看原文来源',demo)}</footer></blockquote>`;
 }).join('');
}
function sourceTags(candidate,run){
 const b=candidate.body??{},d=b.discovery;
 if(run.mode==='demo')return '<p class="result-origins">合成流程样例，不代表真实达人或效果。</p>';
 if(!d)return '<p class="result-origins">来源：手动导入</p>';
 const queries=new Map((run.discovery?.queries??[]).map(row=>[row.id,row.spec?.q]));
 return `<div class="result-origins"><span>来源：YouTube 检索命中</span>${(d.origins??[]).map((o,i)=>youtubeSource(o.videoUrl??`https://www.youtube.com/watch?v=${encodeURIComponent(o.matchedVideoId??'')}`,queries.get(o.queryId)??`检索来源 ${i+1}`)).join('')}<small>检索命中是发现线索，不是匹配结论的引用证据。</small></div>`;
}
function crmLinks(candidate,run){
 if(run.mode==='demo')return '';
 const b=candidate.body??{},crm=b.discovery?.crm,ids=[...new Set([...(crm?.creatorIds??[]),...(b.attach?.creator_id?[b.attach.creator_id]:[])])].filter(id=>typeof id==='string'&&id);
 const context=run.project_id?'?project='+encodeURIComponent(run.project_id):'';
 const links=ids.slice(0,50).map((id,i)=>`<a href="#creator/${encodeURIComponent(id)}${context}">${ids.length>1?'查看已有档案 '+(i+1):'查看已有档案'}</a>`).join('');
 const message=crm?.alreadyInCrm?'召回时匹配到团队档案，加入前仍会重新核验。':crm?.identityUnresolved?'团队档案身份尚待核实，不能据此认定不在库。':'加入前会核对已有档案、负责人和拒联状态。';
 return `<div class="result-crm">${links}<small>${esc(message)}</small>${candidate.stage==='attached'&&b.attach?.completed?`<a href="#project/${encodeURIComponent(run.project_id)}/creators">查看项目跟进</a>`:''}</div>`;
}
function nextStep(candidate,group){
 if(group==='expired')return '资料已过期，请用原标识建立新任务；历史结果不会自动刷新。';
 if(group==='attached')return '已加入本项目。请在项目中安排下一步沟通，系统不会自动发送邮件。';
 if(group==='skipped')return '仅跳过本任务，不会把这位达人标记为团队“不再联系”。';
 if(group==='held')return '已暂缓本轮决定，保留资料与说明以便后续复核。';
 if(group==='pending')return `当前阶段：${stages[candidate.stage]??'等待处理'}。完整建议形成前，不按不匹配处理。`;
 if(['failed','unknown_outcome'].includes(group))return '先核对失败或未知状态，再明确选择是否恢复当前步骤；不会自动重放。';
 if(group==='invalid'||group==='duplicate')return '核对输入或同频道记录，本条不作为独立推荐。';
 if(group==='insufficient')return '先核实缺失信息；仍决定进入沟通时，需要说明理由并确认资料缺口。';
 if(group==='not_fit')return '可以跳过本轮；如需人工覆盖当前建议，请说明依据并确认保留意见。';
 return '核对原文和资料缺口后，再决定是否加入项目跟进。';
}
function card(candidate,run,{readOnly,busy,now}){
 const b=candidate.body??{},freshness=candidateFreshness(candidate,now),expired=freshness==='expired',group=candidateResultGroup(candidate,now),v=expired?{}:b.evidence?.views??{},gaps=expired?[]:candidateGaps(candidate);
 const title=expired?(candidate.input_key||candidate.channel_id||'过期候选'):(b.channel?.title||candidate.input_key||candidate.channel_id||'待读取频道');
 const id=b.channel?.id||candidate.channel_id,profile=id?youtubeSource('https://www.youtube.com/channel/'+encodeURIComponent(id),'YouTube 频道',run.mode==='demo'):'';
 const quote=expired?'':citationMarkup(b.assessment?.evidence,b.evidence?.docs,run.mode==='demo');
 const canJoin=!readOnly&&run.mode==='live'&&candidate.stage==='human'&&freshness==='fresh'&&!!b.assessment&&!['skipped','held'].includes(group);
 const canDecide=!readOnly&&['human','unknown_outcome'].includes(candidate.stage)&&!expired;
 return `<article class="screening-candidate result-card" data-result-candidate="${esc(candidate.id)}"><header class="result-card-heading"><h3>${esc(title)}</h3><span class="result-group" data-result-group="${esc(group)}">${esc(groups[group])}</span>${profile}</header>${sourceTags(candidate,run)}<div class="result-questions"><section class="result-priority"><h4>先看谁</h4><p>${esc(groups[group])}${!expired&&b.assessment?.verdict&&!Object.hasOwn(verdicts,group)?` · 上次模型判断：${esc(verdicts[b.assessment.verdict]??b.assessment.verdict)}`:''}</p><dl class="result-metrics"><div><dt>订阅数</dt><dd>${number(expired?null:b.channel?.subscribers)}</dd></div><div><dt>有效播放样本</dt><dd>${number(v.sampleSize)}</dd></div><div><dt>平均播放</dt><dd>${number(v.mean)}</dd></div><div><dt>中位播放</dt><dd>${number(v.median)}</dd></div></dl><p class="field-help">频道设置地区：${expired?'未知':esc(b.channel?.declaredCountry??'未知')} · 受众地区：未知。设置地区不代表受众地区。</p></section><section class="result-why"><h4>为什么值得看</h4><p>${expired?'原文与建议已过期，不再展示旧内容。':esc(b.assessment?.reason??'尚未形成完整匹配理由，请等待处理或人工核对。')}</p>${quote||(!expired?'<p class="field-help">当前没有可定位的原文引用，请人工核对建议依据。</p>':'')}${b.errorCode?`<p class="notice">${esc(screeningErrorMessage(b.errorCode,b.error))}</p>`:''}</section><section class="result-gaps"><h4>还缺什么</h4>${expired?'<p>需要重新获取有效资料。</p>':gaps.length?`<ul>${gaps.map(value=>`<li>${esc(value)}</li>`).join('')}</ul>`:'<p>模型未列出额外缺口；这不代表所有合作信息已核实。</p>'}${!expired&&b.stopReason?`<p>${esc(b.stopReason)}</p>`:''}${freshness==='unknown'?'<p class="notice">资料有效期未知，请刷新核对后再加入项目。</p>':''}</section><section class="result-next"><h4>下一步做什么</h4><p>${esc(nextStep(candidate,group))}</p>${crmLinks(candidate,run)}<div class="screening-actions">${canJoin?control(group==='not_fit'?'人工复核后加入':'加入项目跟进','prepare_attach',candidate.id,busy,group!=='not_fit'):''}${canDecide?control('本轮跳过','prepare_reject',candidate.id,busy):''}${!readOnly&&['failed','unknown_outcome'].includes(candidate.stage)&&b.retryable!==false?control('核对后恢复步骤','prepare_retry',candidate.id,busy):''}${expired&&!readOnly?control('用原标识新建筛选','from_aliases',candidate.id,busy):''}${control('查看角色交接','agent_candidate',candidate.id)}${control('查看资料与步骤','evidence',candidate.id,busy)}</div></section></div><div data-screening-confirm="${esc(candidate.id)}"></div><div data-screening-detail="${esc(candidate.id)}"></div></article>`;
}
export function renderScreeningResults(run,{sort=run?.sort??'recommendation',readOnly=false,busy=false,focusCandidate=null,listNotice='',now=Date.now()}={}){
 if(!run)return '';
 const rows=run.candidates??[],counts=run.resultCounts,options={readOnly,busy,now},pinned=focusCandidate&&!rows.some(c=>c.id===focusCandidate.id);
 let previous='';const cards=rows.map(candidate=>{const group=candidateResultGroup(candidate,now),heading=previous!==group?`<h3 class="result-section-heading">${esc(groups[group])}</h3>`:'';previous=group;return heading+card(candidate,run,options);}).join('');
 return `<section class="panel screening-results business-results"><div class="result-toolbar"><div><h2>筛选建议</h2><p>共 ${number(run.total??run.input_count)} 位 · 当前展示 ${rows.length?number((run.offset??0)+1):'0'}—${number((run.offset??0)+rows.length)} 位。建议仍需人工确认。</p></div><label>结果排序<select data-screening-sort ${busy?'disabled':''}><option value="recommendation" ${sort==='recommendation'?'selected':''}>全任务推荐顺序</option><option value="position" ${sort==='position'?'selected':''}>原始入队顺序</option></select></label></div>${listNotice?`<p role="status" class="notice">${esc(listNotice)}</p>`:''}${counts?`<p class="result-totals">全任务待人工复核：优先 ${number(counts.priority??0)} · 备选 ${number(counts.consider??0)} · 资料不足 ${number(counts.insufficient??0)} · 暂不符合 ${number(counts.not_fit??0)}。其他状态另列，不计入这四类。</p>`:'<p class="field-help">以下按当前页展示；全任务业务分组以推荐顺序的服务端结果为准。</p>'}${run.mode==='demo'?'<p class="notice">合成脚本示例，未调用模型或 YouTube，不能入库。</p>':''}${pinned?`<section class="result-pinned"><h3>正在复核的达人（当前页之外）</h3>${card(focusCandidate,run,options)}</section>`:''}${cards||'<p class="notice">当前页暂无候选。尚在找人或需要调整方案时，不据此判断达人不匹配。</p>'}</section>`;
}
