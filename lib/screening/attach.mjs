import { ScreeningError } from './contracts.mjs';
import { canAttach } from './workflow.mjs';
import { parseYouTubeInput } from '../../public/screening-input.mjs';
import { claimStep, guardedAttachmentDb, checkpointAttachment, releaseAttachmentLease } from './store.mjs';
const fail=(code,message,status=409)=>{throw new ScreeningError(code,message,status);};
const first=(db,sql,...v)=>db.prepare(sql).bind(...v).first();
function identity(value) {try {const parsed=parseYouTubeInput(value);return parsed.kind==='video'?null:parsed.key;}catch{return null;}}
function handle(value) {return identity(typeof value==='string'&&value?(value.startsWith('@')?value:'@'+value):'');}
function verifiedHandle(body) {
 const values=[typeof body.channel?.handle==='string'&&body.channel.handle.startsWith('@')?body.channel.handle:'',...(body.inputAliases||[])];
 for(const value of values){const key=identity(value);if(key?.startsWith('handle:'))return key.slice(7);}
 return '';
}
async function matches(db,body) {
 const canonical=identity(`https://youtube.com/channel/${body.channel.id}`);
 const keys=new Set([canonical,handle(verifiedHandle(body)),...(body.inputAliases||[]).map(identity)].filter(Boolean));
 const rows=(await db.prepare('SELECT id,name,owner_id,platform,handle,profile_url,do_not_contact,version FROM crm_creators').all()).results;
 const conflictingIds=[];
 const items=rows.filter(row=>{
  const profile=identity(row.profile_url);
  const handleMatch=row.platform==='YouTube'&&(keys.has(profile)||keys.has(handle(row.handle)));
  // Handles can change owners. A known channel ID overrides every handle alias;
  // contradictory identity needs manual repair before any selection or write.
  if(profile?.startsWith('channel:')){
   if(profile===canonical)return true;
   if(handleMatch)conflictingIds.push(row.id);
   return false;
  }
  return handleMatch;
 });
 return {items,conflictingIds};
}
function fresh(body) {return [body.expiresAt,body.initialSnapshot?.expiresAt,body.snapshot?.expiresAt].filter(x=>x!=null).every(x=>Number.isFinite(Date.parse(x))&&Date.parse(x)>Date.now())&&!!body.expiresAt;}
export async function attachCandidate({db,actor,run,input:v,crm}) {
 const row=await first(db,'SELECT * FROM screening_candidates WHERE id=? AND run_id=?',v.candidate_id||'',run.id);
 if(!row)fail('NOT_FOUND','筛选候选不存在。',404);
 const candidate={...row,body:JSON.parse(row.body_json)},body=candidate.body;
 // Service has already checked current membership, run ownership and project ownership.
 // Replay precedes version checks, but cannot transfer another approver's decision.
 if(candidate.stage==='attached'&&body.attach?.completed&&body.humanDecision?.actor_id===actor.id){
  const active=await first(db,'SELECT id FROM crm_links WHERE id=? AND creator_id=? AND project_id=? AND archived_at IS NULL',body.attach.link_id,body.attach.creator_id,run.project_id);
  if(!active)fail('ATTACH_RECORD_MISSING','这条合作已移出或不存在，请到项目名单核对；筛选历史仍保留。');
  return {creator_id:body.attach.creator_id,link_id:body.attach.link_id,project_id:body.attach.project_id};
 }
 if(run.version!==v.version||candidate.version!==v.candidate_version)fail('CONFLICT','记录已更新，请刷新。');
 if(!canAttach(run,candidate)||!run.settings.rubric_confirmed||!run.rubric||body.rubricVersion!==run.rubric_version)fail('INVALID_STAGE','请确认筛选标准和人工审查状态。');
 if(!fresh(body))fail('EVIDENCE_EXPIRED','资料已过期，请刷新。');
 const note=typeof v.note==='string'?v.note.trim():'';
 if(!note||note.length>2000)fail('INVALID_INPUT','请填写不超过 2000 字的人工说明。',422);
 if((['insufficient','not_fit'].includes(body.assessment.verdict)||body.stopReason||body.review?.action!=='ready_for_human')&&v.acknowledge_gaps!==true)fail('ACKNOWLEDGE_GAPS','请明确确认资料缺口及未完成审查。',422);
 if(identity(`https://youtube.com/channel/${body.channel?.id}`)!==`channel:${body.channel?.id}`||!body.channel?.title)fail('INVALID_STAGE','频道资料无效。');
 const {items:found,conflictingIds}=await matches(db,body);
 if((!found.length&&conflictingIds.length)||conflictingIds.includes(v.existing_creator_id))fail('IDENTITY_CONFLICT','匹配账号的频道 ID 不一致，请刷新并人工核对达人档案。');
 let selected;
 if(v.existing_creator_id!==undefined){
  if(found.length<2||!found.some(x=>x.id===v.existing_creator_id))fail('INVALID_SELECTION','请选择当前匹配列表中的达人。',422);
  selected=found.find(x=>x.id===v.existing_creator_id);
 }else if(found.length>1&&!body.attach?.creator_id)return {needs_selection:true,matches:found.slice(0,50).map(({id,name,owner_id,handle,profile_url})=>({id,name,owner_id,handle,profile_url}))};
 else if(found.length===1)selected=found[0];
 if(body.attach?.creator_id){
  selected=await first(db,'SELECT * FROM crm_creators WHERE id=?',body.attach.creator_id);
  if(!selected)fail('ATTACH_RECORD_MISSING','已保存的达人不存在，请刷新并人工处理。');
  const validated=found.find(row=>row.id===selected.id);
  if(!validated)fail('IDENTITY_CONFLICT','已保存达人的频道身份已变化，请刷新并人工核对。');
  if(selected.version!==validated.version)fail('CONFLICT','达人资料已更新，请刷新。');
 }
 if(selected?.do_not_contact)fail('DO_NOT_CONTACT','此达人已标记不再联系。');
 const lease=await claimStep(db,actor,{runId:run.id,version:v.version,kind:'attach',candidateId:candidate.id,candidateVersion:v.candidate_version});
 const ctx={runId:run.id,candidateId:candidate.id,leaseToken:lease.leaseToken,candidateVersion:lease.candidate.version,creatorId:selected?.id,creatorVersion:selected?.version};
 const guarded=guardedAttachmentDb(db,actor,ctx),ledger={...body.attach,project_id:run.project_id};
 try {
  if(!selected){
   const saved=await crm('creator.save',{name:body.channel.title,platform:'YouTube',profile_url:`https://youtube.com/channel/${body.channel.id}`,handle:verifiedHandle(body),country:'',email:'',source:`YouTube public data; fetched ${body.fetchedAt}`,note:`Public channel: https://youtube.com/channel/${body.channel.id}\nFetched: ${body.fetchedAt}`},guarded);
   selected=await first(db,'SELECT * FROM crm_creators WHERE id=?',saved.id);
   if(!selected)fail('ATTACH_RECORD_MISSING','已保存的达人不存在，请刷新并人工处理。');
   if(identity(selected.profile_url)!==`channel:${body.channel.id}`)fail('IDENTITY_CONFLICT','已保存达人的频道身份已变化，请刷新并人工核对。');
   ctx.creatorId=selected.id;ctx.creatorVersion=selected.version;
  }
  ledger.creator_id=selected.id;
  await checkpointAttachment(db,actor,ctx,{attach:ledger});
  let link=ledger.link_id?await first(db,'SELECT * FROM crm_links WHERE id=? AND creator_id=? AND project_id=?',ledger.link_id,selected.id,run.project_id):await first(db,'SELECT * FROM crm_links WHERE creator_id=? AND project_id=?',selected.id,run.project_id);
  if(link?.archived_at)fail('PROJECT_LINK_ARCHIVED','这位达人已移出本项目，请人工核对后从项目的“已移出”名单恢复。');
  if(ledger.link_id&&!link)fail('ATTACH_RECORD_MISSING','已保存的关联不存在，请刷新并人工处理。');
  if(!link)link=await crm('link.save',{creator_id:selected.id,project_id:run.project_id,status:'待联系',next_followup:'',note,require_contactable:true},guarded);
  ledger.link_id=link.id;ctx.linkId=link.id;
  await checkpointAttachment(db,actor,ctx,{attach:ledger});
  const humanDecision={action:'attach',note,actor_id:actor.id,at:new Date().toISOString(),acknowledge_gaps:v.acknowledge_gaps===true};
  await checkpointAttachment(db,actor,ctx,{attach:{...ledger,completed:true},humanDecision,complete:true});
  return {creator_id:ledger.creator_id,link_id:ledger.link_id,project_id:ledger.project_id};
 }finally {await releaseAttachmentLease(db,ctx);}
}
