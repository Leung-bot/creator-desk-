import { ScreeningError } from './contracts.mjs';
import { canAttach } from './workflow.mjs';
import { youtubeIdentity as identity, verifiedHandle, candidateIdentityKeys, matchCreatorIdentities, readScopedCreatorIdentitySnapshot, assertContactableMatches } from './creator-identity.mjs';
import { claimStep, guardedAttachmentDb, checkpointAttachment, releaseAttachmentLease } from './store.mjs';
const fail=(code,message,status=409)=>{throw new ScreeningError(code,message,status);};
const first=(db,sql,...v)=>db.prepare(sql).bind(...v).first();
async function matches(db,body) {
 const keys=candidateIdentityKeys(body);
 if(!keys.length)return {items:[],conflictingIds:[]};
 const rows=(await db.prepare(`SELECT DISTINCT c.id,c.name,c.owner_id,c.platform,c.handle,c.profile_url,c.do_not_contact,c.version FROM crm_creators c WHERE c.id IN (SELECT i.creator_id FROM crm_creator_identities i WHERE i.identity_key IN (SELECT value FROM json_each(?)) UNION SELECT u.id FROM crm_creators u WHERE instr(u.profile_url,'%')>0 OR (u.platform='YouTube' AND instr(u.handle,'%')>0)) ORDER BY c.id`).bind(JSON.stringify(keys)).all()).results;
 return matchCreatorIdentities(rows,body);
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
 const hasGaps=[body.research?.missing,body.assessment?.missing,body.review?.requests].some(list=>Array.isArray(list)&&list.some(value=>typeof value==='string'&&value.trim().length>0));
 if((hasGaps||['insufficient','not_fit'].includes(body.assessment.verdict)||body.stopReason||body.review?.action!=='ready_for_human')&&v.acknowledge_gaps!==true)fail('ACKNOWLEDGE_GAPS','请明确确认资料缺口及未完成审查。',422);
 if(identity(`https://youtube.com/channel/${body.channel?.id}`)!==`channel:${body.channel?.id}`||!body.channel?.title)fail('INVALID_STAGE','频道资料无效。');
 const identityKeys=candidateIdentityKeys(body);
 const identitySnapshot=run.settings.sourceType==='discover'?await readScopedCreatorIdentitySnapshot(db,identityKeys):null;
 if(identitySnapshot)assertContactableMatches(identitySnapshot,body);
 const {items:found,conflictingIds}=await matches(db,body);
 if(identitySnapshot&&found.some(row=>row.do_not_contact))fail('DO_NOT_CONTACT','此频道的团队档案已标记不再联系。');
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
 if(identitySnapshot){ctx.identityKeys=identitySnapshot.keys;ctx.identityKeysJson=identitySnapshot.keysJson;ctx.identitySnapshot=identitySnapshot.json;ctx.identityBody={channel:{id:body.channel.id,handle:body.channel.handle},inputAliases:body.inputAliases};}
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
