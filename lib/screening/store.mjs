import { MODEL_FINISH_REASONS, POLICY, ScreeningError, RUN_STATES, CANDIDATE_STAGES, Rubric } from './contracts.mjs';
import { parseYouTubeList } from '../../public/screening-input.mjs';
const fail=(code,message=code,status=409)=>{throw new ScreeningError(code,message,status);};
const id=()=>crypto.randomUUID(), stamp=()=>new Date().toISOString();
const s=(db,sql,...v)=>db.prepare(sql).bind(...v);
const first=(db,sql,...v)=>s(db,sql,...v).first();
const all=async(db,sql,...v)=>(await s(db,sql,...v).all()).results;
const parse=v=>v==null?null:JSON.parse(v);
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b))):x);
const runView=r=>{const {rubric_json,settings_json,manifest_json,input_errors_json,...rest}=r;return {...rest,rubric:parse(rubric_json),settings:parse(settings_json),manifest:parse(manifest_json),input_errors:parse(input_errors_json)};};
const candidateView=c=>{const {body_json,...rest}=c;return {...rest,body:parse(body_json)};};
// Rechecked inside every write statement, including after asynchronous reads.
const permission=`EXISTS (SELECT 1 FROM crm_members m JOIN crm_projects p ON p.id=screening_runs.project_id WHERE m.id=? AND m.active=1 AND m.role IN ('member','admin') AND (m.role='admin' OR (screening_runs.owner_id=m.id AND p.owner_id=m.id AND COALESCE(json_extract(screening_runs.settings_json,'$.evaluation_variant'),'multi')='multi' AND json_extract(screening_runs.settings_json,'$.source_run_id') IS NULL)))`;
async function getRun(db,key){const r=await first(db,'SELECT * FROM screening_runs WHERE id=?',key);if(!r)fail('NOT_FOUND','Run not found',404);return r;}
async function authorized(db,a,r){if(!a?.id)fail('FORBIDDEN','Write access required',403);const ok=await first(db,`SELECT id FROM screening_runs WHERE id=? AND ${permission}`,r.id,a.id);if(!ok)fail('FORBIDDEN','Current project and run ownership required',403);}
async function atomic(db,statements){try {const result=await db.batch(statements);if(result[0].meta.changes!==1)fail('CONFLICT');return result;}catch(e){if(String(e.message).includes('screening_events.actor_id'))fail('CONFLICT');throw e;}}
function eventStmt(db,a,runId,candidateId,event={}) {
  // Event summaries accept controller-authored operational fields only; never model conversations.
  const summary={};for(const k of ['code','stage','action','reason','duplicate_of','count','model','tool','summary','prompt_version']) if(['string','number','boolean'].includes(typeof event[k]))summary[k]=typeof event[k]==='string'?event[k].slice(0,300):event[k];
  if(MODEL_FINISH_REASONS.includes(event.finishReason))summary.finishReason=event.finishReason;
  if(Number.isFinite(event.duration_ms)&&event.duration_ms>=0)summary.duration_ms=event.duration_ms;
  if(event.usage){summary.usage={};for(const k of ['prompt_tokens','completion_tokens','total_tokens','input_tokens','output_tokens'])if(Number.isFinite(event.usage[k])&&event.usage[k]>=0)summary.usage[k]=event.usage[k];}
  return s(db,`INSERT INTO screening_events(id,run_id,candidate_id,actor_id,kind,role,summary_json,created_at) VALUES (?,?,?,CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?)`,id(),runId,candidateId||null,a.id,String(event.kind||'checkpoint').slice(0,80),event.role||null,JSON.stringify(summary),stamp());
}
export async function createRun(db,a,input) {
  const raw=input.input_text;
  const projectId=input.project_id, requestId=input.request_id;
  if(typeof requestId!=='string'||!requestId.trim()||requestId.length>160)fail('INVALID_INPUT','request_id required',422);
  const project=await first(db,`SELECT p.* FROM crm_projects p JOIN crm_members m ON m.id=? WHERE p.id=? AND m.active=1 AND m.role IN ('member','admin') AND (m.role='admin' OR p.owner_id=m.id)`,a?.id||'',projectId);
  if(!project)fail('FORBIDDEN','Project ownership required',403);
  let old=await first(db,'SELECT * FROM screening_runs WHERE owner_id=? AND request_id=?',a.id,requestId);
  const briefValue=input.brief_override===undefined?(old?.brief??project.brief):input.brief_override;
  const brief=typeof briefValue==='string'?briefValue.trim():'';
  if(!brief||brief.length>5000||!['live','demo'].includes(input.mode))fail('INVALID_INPUT','Invalid brief or mode',422);
  let parsed;try{parsed=parseYouTubeList(raw);}catch(e){fail('INVALID_INPUT',e.message,422);}
  if(!parsed.items.length)fail('INVALID_INPUT','No valid YouTube inputs',422);
  const settings=input.settings||{};
  if(settings.evaluation_variant!==undefined&&!['single','multi'].includes(settings.evaluation_variant))fail('INVALID_INPUT','Invalid evaluation variant',422);
  if(input.mode==='demo'&&settings.evaluation_variant==='single')fail('INVALID_INPUT','Demo is fixed multi',422);
  const privileged=settings.evaluation_variant==='single'||settings.source_run_id!=null;
  if(privileged&&!await first(db,"SELECT id FROM crm_members WHERE id=? AND active=1 AND role='admin'",a.id))fail('FORBIDDEN','Admin required',403);
  const request={project_id:projectId,brief,input:raw,mode:input.mode,settings};
  if(old&&stable(parse(old.manifest_json).request)!==stable(request))fail('IDEMPOTENCY_CONFLICT','Request id already used',409);
  if(!old){
    const manifest={request,items:parsed.items}, t=stamp();
    await s(db,`INSERT OR IGNORE INTO screening_runs(id,project_id,owner_id,request_id,mode,status,brief,settings_json,manifest_json,input_errors_json,input_count,active_until,created_at,updated_at) SELECT ?,?,?,?,?,'initializing',?,?,?,?,?,?,?,? FROM crm_members m JOIN crm_projects p ON p.id=? WHERE m.id=? AND m.active=1 AND m.role IN ('member','admin') AND (m.role='admin' OR p.owner_id=m.id) AND (?=0 OR m.role='admin')`,id(),projectId,a.id,requestId,input.mode,brief,JSON.stringify(settings),JSON.stringify(manifest),JSON.stringify(parsed.errors),parsed.items.length,Math.min(POLICY.batchSize,parsed.items.length),t,t,projectId,a.id,privileged?1:0).run();
    old=await first(db,'SELECT * FROM screening_runs WHERE owner_id=? AND request_id=?',a.id,requestId);
    if(!old)fail('FORBIDDEN','Access changed',403);
    if(stable(parse(old.manifest_json).request)!==stable(request))fail('IDEMPOTENCY_CONFLICT');
  }
  await authorized(db,a,old);
  if(old.status==='initializing'||old.status==='paused'&&parse(old.settings_json).source_run_id&&!parse(old.settings_json).comparison_ready){
    const items=parse(old.manifest_json).items;
    for(let start=0;start<items.length;start+=50){
      const t=stamp();
      await db.batch(items.slice(start,start+50).map((ref,i)=>s(db,`INSERT OR IGNORE INTO screening_candidates(id,run_id,position,input_key,stage,body_json,created_at,updated_at) SELECT ?,?,?,?,'collect',?,?,? FROM screening_runs WHERE id=? AND (status='initializing' OR (status='paused' AND json_extract(settings_json,'$.source_run_id') IS NOT NULL AND json_extract(settings_json,'$.comparison_ready')=0)) AND ${permission}`,id(),old.id,start+i,ref.key,JSON.stringify({ref,inputAliases:[ref.input]}),t,t,old.id,a.id)));
    }
    const result=await s(db,`UPDATE screening_runs SET status=CASE WHEN status='paused' THEN 'paused' ELSE 'needs_plan' END,version=version+1,updated_at=? WHERE id=? AND (status='initializing' OR (status='paused' AND json_extract(settings_json,'$.source_run_id') IS NOT NULL AND json_extract(settings_json,'$.comparison_ready')=0)) AND (SELECT count(*) FROM screening_candidates WHERE run_id=screening_runs.id)=input_count AND ${permission}`,stamp(),old.id,a.id).run();
    if(!result.meta.changes&&(await getRun(db,old.id)).status==='initializing')fail('CONFLICT');
  }
  return readRun(db,old.id);
}
function scrub(value,key='') {
  if(Array.isArray(value))return value.map(v=>scrub(v,key));
  if(!value||typeof value!=='object')return value;
  const out={};for(const [k,v] of Object.entries(value)) {
    if(['title','description','text','quote'].includes(k))continue;
    if(['assessment','review','research'].includes(key)&&['reason','notes','requests','missing'].includes(k))continue;
    out[k]=scrub(v,k);
  }return out;
}
function expired(body,time){const expiries=[body.expiresAt,body.snapshot?.expiresAt,body.initialSnapshot?.expiresAt].filter(x=>x!=null);return expiries.some(x=>(typeof x==='number'?x:Date.parse(x))<=time);}
// Lazy cleanup of accessed records only; not a background hard-purge guarantee.
async function expire(db,r,rows,time=Date.now()){
  const updates=[];
  for(const c of rows){const body=parse(c.body_json);if(c.stage==='expired'||!expired(body,time))continue;
    const cleaned=JSON.stringify({...scrub(body),expired:true,stopReason:'Evidence expired; create a new run to refresh.'});
    if(r.lease_until<=time)updates.push(s(db,`UPDATE screening_candidates SET body_json=?,stage='expired',version=version+1,updated_at=? WHERE id=? AND version=? AND EXISTS(SELECT 1 FROM screening_runs WHERE id=? AND version=? AND lease_until<=?)`,cleaned,stamp(),c.id,c.version,r.id,r.version,time));
    // Even while a lease prevents persisted cleanup, never return expired prose.
    c.body_json=cleaned;c.stage='expired';
  }
  if(updates.length)await db.batch(updates);
}
export async function readRun(db,key,{offset=0,limit=50}={}){
  const r=await getRun(db,key);
  offset=Math.max(0,Math.floor(Number(offset)||0));limit=Math.max(1,Math.min(50,Math.floor(Number(limit)||50)));
  const rows=await all(db,'SELECT * FROM screening_candidates WHERE run_id=? ORDER BY position LIMIT ? OFFSET ?',key,limit,offset);
  await expire(db,r,rows);
  // Refetch version after cleanup so human actions use the persisted CAS version.
  const candidates=(await all(db,'SELECT * FROM screening_candidates WHERE run_id=? ORDER BY position LIMIT ? OFFSET ?',key,limit,offset));
  for(const c of candidates)if(expired(parse(c.body_json),Date.now())){c.body_json=JSON.stringify({...scrub(parse(c.body_json)),expired:true});c.stage='expired';}
  const events=(await all(db,'SELECT * FROM screening_events WHERE run_id=? ORDER BY created_at DESC,id DESC LIMIT 100',key)).map(e=>{const {summary_json,...rest}=e;return {...rest,summary:parse(summary_json)};});
  const usage=await first(db,`SELECT SUM(json_extract(summary_json,'$.usage.prompt_tokens')) prompt_tokens,SUM(json_extract(summary_json,'$.usage.completion_tokens')) completion_tokens,SUM(json_extract(summary_json,'$.usage.total_tokens')) total_tokens,COUNT(*) model_events,COUNT(json_extract(summary_json,'$.usage.total_tokens')) known_model_events,COUNT(*)-COUNT(json_extract(summary_json,'$.usage.total_tokens')) unknown_model_events,COUNT(json_extract(summary_json,'$.usage.prompt_tokens')) prompt_tokens_known_events,COUNT(json_extract(summary_json,'$.usage.completion_tokens')) completion_tokens_known_events FROM screening_events WHERE run_id=? AND kind='model'`,key);
  return {...runView(r),candidates:candidates.map(candidateView),events,usage,total:r.input_count,offset,nextOffset:offset+candidates.length<r.input_count?offset+candidates.length:null};
}
async function recoverLease(db,a,r,now){
  if(!r.lease_token||r.lease_until>now)return r;
  const [stage,candidateId]=r.lease_stage.split(':');let extra=[],recoveryCandidate=null;
  let settings=parse(r.settings_json), status=r.status;
  if(r.lease_model_reserved){
    if(stage==='plan'){settings={...settings,plan_error:'MODEL_OUTCOME_UNKNOWN'};status='paused';}
    else {const c=await first(db,'SELECT * FROM screening_candidates WHERE id=? AND run_id=?',candidateId,r.id);if(!c)fail('CONFLICT');recoveryCandidate=c;extra.push(s(db,"UPDATE screening_candidates SET stage='unknown_outcome',body_json=?,version=version+1,updated_at=? WHERE id=? AND version=?",JSON.stringify({...parse(c.body_json),failedStage:stage,errorCode:'MODEL_OUTCOME_UNKNOWN'}),stamp(),c.id,c.version));}
  }
  await atomic(db,[s(db,`UPDATE screening_runs SET lease_token=NULL,lease_until=0,lease_stage=NULL,lease_model_reserved=0,status=?,settings_json=?,version=version+1,updated_at=? WHERE id=? AND version=? AND lease_until<=? AND ${permission}${recoveryCandidate?' AND EXISTS(SELECT 1 FROM screening_candidates WHERE id=? AND run_id=screening_runs.id AND version=?)':''}`,status,JSON.stringify(settings),stamp(),r.id,r.version,now,a.id,...(recoveryCandidate?[recoveryCandidate.id,recoveryCandidate.version]:[])),eventStmt(db,a,r.id,candidateId,{kind:'lease_expired',code:r.lease_model_reserved?'MODEL_OUTCOME_UNKNOWN':'SAFE_RETRY'}),...extra]);
  return getRun(db,r.id);
}
export async function claimStep(db,a,{runId,version,now=Date.now(),kind='advance',candidateId,candidateVersion}){
  let r=await getRun(db,runId);await authorized(db,a,r);
  if(r.version!==version)fail('CONFLICT');
  if(parse(r.settings_json).source_run_id&&!parse(r.settings_json).comparison_ready)fail('COMPARISON_NOT_READY');
  if(r.lease_until>now)fail('CONFLICT');
  const originalVersion=r.version;r=await recoverLease(db,a,r,now);
  if(r.version!==originalVersion&&r.status==='paused')fail('MODEL_OUTCOME_UNKNOWN');
  let candidate=null, stage;
  if(kind==='plan'){if(r.status!=='needs_plan')fail('INVALID_STAGE');stage='plan';}
  else if(kind==='attach'){
    candidate=await first(db,"SELECT * FROM screening_candidates WHERE id=? AND run_id=? AND stage='human'",candidateId,runId);
    if(!candidate||r.mode!=='live'||expired(parse(candidate.body_json),now))fail('INVALID_STAGE');if(candidate.version!==candidateVersion)fail('CONFLICT');stage='attach';
  }else if(kind==='advance'){
    if(r.status!=='running'||!r.rubric_json||!parse(r.settings_json).rubric_confirmed)fail('INVALID_STAGE');
    candidate=await first(db,"SELECT * FROM screening_candidates WHERE run_id=? AND position<? AND stage IN ('collect','research','analyze','review') ORDER BY position LIMIT 1",runId,r.active_until);
    if(!candidate)fail('NO_WORK');
    await expire(db,r,[candidate],now);if(candidate.stage==='expired')fail('EVIDENCE_EXPIRED');stage=candidate.stage;
  }else fail('INVALID_STAGE');
  const token=id(), encoding=stage+(candidate?':'+candidate.id:'');
  const result=await s(db,`UPDATE screening_runs SET lease_token=?,lease_until=?,lease_stage=?,lease_model_reserved=0,version=version+1,updated_at=? WHERE id=? AND version=? AND lease_until<=? AND ${permission}${candidate?' AND EXISTS(SELECT 1 FROM screening_candidates WHERE id=? AND version=? AND stage=?)':''}`,token,now+POLICY.leaseMs,encoding,stamp(),runId,r.version,now,a.id,...(candidate?[candidate.id,candidate.version,candidate.stage]:[])).run();
  if(result.meta.changes!==1)fail('CONFLICT');
  return {leaseToken:token,leaseStage:encoding,run:runView(await getRun(db,runId)),candidate:candidate?candidateView(candidate):null};
}
function leaseGuard(){return `id=? AND lease_token=? AND lease_until>? AND ${permission}`;}
export async function reserveCall(db,a,{runId,candidateId,leaseToken}){
  const r=await getRun(db,runId);await authorized(db,a,r);
  const [stage,boundId]=r.lease_stage?.split(':')||[];
  if(!['plan','research','analyze','review'].includes(stage)||boundId!==(candidateId||undefined))fail('INVALID_STAGE');
  if(r.batch_calls>=POLICY.maxBatchCalls)fail('BATCH_BUDGET');
  if(stage==='plan'&&r.planner_calls>=2)fail('PLANNER_LIMIT');
  const c=candidateId?await first(db,'SELECT * FROM screening_candidates WHERE id=? AND run_id=?',candidateId,runId):null;
  if(c&&c.model_calls>=POLICY.maxCandidateCalls)fail('CANDIDATE_BUDGET');
  const guard=s(db,`UPDATE screening_runs SET batch_calls=batch_calls+1,reserved_calls=reserved_calls+1,planner_calls=planner_calls+?,lease_model_reserved=1 WHERE ${leaseGuard()} AND batch_calls<? AND ${stage==='plan'?'planner_calls<2':`EXISTS(SELECT 1 FROM screening_candidates WHERE id=? AND run_id=screening_runs.id AND model_calls<${POLICY.maxCandidateCalls})`}`,stage==='plan'?1:0,runId,leaseToken,Date.now(),a.id,POLICY.maxBatchCalls,...(c?[c.id]:[]));
  const statements=[guard];if(c)statements.push(s(db,'UPDATE screening_candidates SET model_calls=model_calls+1 WHERE id=? AND changes()=1',c.id));
  try{return await atomic(db,statements);}catch(e){
    if(e.code==='CONFLICT'){
      const latest=await getRun(db,runId);
      if(latest.lease_token===leaseToken&&latest.lease_until>Date.now()){
        if(latest.batch_calls>=POLICY.maxBatchCalls)fail('BATCH_BUDGET');
        if(stage==='plan'&&latest.planner_calls>=2)fail('PLANNER_LIMIT');
        if(c&&(await first(db,'SELECT model_calls FROM screening_candidates WHERE id=?',c.id)).model_calls>=POLICY.maxCandidateCalls)fail('CANDIDATE_BUDGET');
      }
    }throw e;
  }
}
export async function recordEvent(db,a,{runId,candidateId,leaseToken,event}){
  const r=await getRun(db,runId);await authorized(db,a,r);
  const boundId=r.lease_stage?.split(':')[1];if(boundId!==(candidateId||undefined))fail('CONFLICT');
  await atomic(db,[s(db,`UPDATE screening_runs SET updated_at=updated_at WHERE ${leaseGuard()}`,runId,leaseToken,Date.now(),a.id),eventStmt(db,a,runId,candidateId,event)]);
}
export async function finishStep(db,a,{runId,candidateId,leaseToken,next,event}){
  const r=await getRun(db,runId);await authorized(db,a,r);
  const [stage,boundId]=r.lease_stage?.split(':')||[];
  if(boundId!==(candidateId||undefined))fail('CONFLICT');
  const now=Date.now();let extra=[],fields={}, candidateGuards=[],candidateGuardArgs=[];
  if(candidateId){
    const c=await first(db,'SELECT * FROM screening_candidates WHERE id=? AND run_id=?',candidateId,runId);if(!c)fail('CONFLICT');
    candidateGuards.push('EXISTS(SELECT 1 FROM screening_candidates WHERE id=? AND version=?)');candidateGuardArgs.push(c.id,c.version);
    let body=next.body??parse(c.body_json), channelId=next.channel_id??next.channelId??c.channel_id, nextStage=next.stage??c.stage;
    if(!CANDIDATE_STAGES.includes(nextStage))fail('INVALID_STAGE');
    if(stage==='collect'&&channelId){
      const duplicate=await first(db,'SELECT * FROM screening_candidates WHERE run_id=? AND channel_id=? AND id<>?',runId,channelId,c.id);
      if(duplicate){candidateGuards.push('EXISTS(SELECT 1 FROM screening_candidates WHERE id=? AND version=?)');candidateGuardArgs.push(duplicate.id,duplicate.version);const existing=parse(duplicate.body_json);existing.inputAliases=[...new Set([...(existing.inputAliases||[]),...(body.inputAliases||parse(c.body_json).inputAliases||[])])];extra.push(s(db,'UPDATE screening_candidates SET body_json=?,version=version+1,updated_at=? WHERE id=? AND version=?',JSON.stringify(existing),stamp(),duplicate.id,duplicate.version));body={...body,duplicate_of:duplicate.id};channelId=null;nextStage='duplicate';}
    }
    extra.push(s(db,'UPDATE screening_candidates SET body_json=?,stage=?,channel_id=?,rework=?,version=version+1,updated_at=? WHERE id=? AND version=?',JSON.stringify(body),nextStage,channelId,next.rework??c.rework,stamp(),c.id,c.version));
    if(next.status)fields.status=next.status;
    if(stage==='collect'&&body.initialSnapshot?.id){const settings=parse(r.settings_json);fields.settings_json=JSON.stringify({...settings,snapshot_ids:[...new Set([...(settings.snapshot_ids||[]),body.initialSnapshot.id])]});}
  }else{
    if(stage!=='plan')fail('INVALID_STAGE');
    if(next.rubric!==undefined){if(parse(r.settings_json).rubric_confirmed)fail('RUBRIC_CONFIRMED');fields.rubric_json=JSON.stringify(next.rubric);}
    if(next.settings)fields.settings_json=JSON.stringify(next.settings);
    if(next.status)fields.status=next.status;
  }
  if(fields.status&&!RUN_STATES.includes(fields.status))fail('INVALID_STAGE');
  const keys=Object.keys(fields);
  await atomic(db,[s(db,`UPDATE screening_runs SET ${keys.map(k=>k==='status'?"status=CASE WHEN status='paused' THEN 'paused' ELSE ? END":k+'=?').concat(['lease_token=NULL','lease_until=0','lease_stage=NULL','lease_model_reserved=0','version=version+1','updated_at=?']).join(',')} WHERE ${leaseGuard()}${candidateGuards.length?' AND '+candidateGuards.join(' AND '):''}`,...Object.values(fields),stamp(),runId,leaseToken,now,a.id,...candidateGuardArgs),eventStmt(db,a,runId,candidateId,event),...extra]);
  return readRun(db,runId);
}
export async function mutateRun(db,a,{runId,version,change}){
  const r=await getRun(db,runId);await authorized(db,a,r);const fields={};
  const allowed=['status','rubric','settings','active_until','batch_calls'];
  if(Object.keys(change).some(k=>!allowed.includes(k)))fail('INVALID_CHANGE');
  if(change.status!==undefined){if(!RUN_STATES.includes(change.status))fail('INVALID_CHANGE');fields.status=change.status;}
  if(change.rubric!==undefined){if(parse(r.settings_json).rubric_confirmed)fail('RUBRIC_CONFIRMED');fields.rubric_json=JSON.stringify(change.rubric);}
  if(change.settings!==undefined){if(parse(r.settings_json).rubric_confirmed&&!change.settings.rubric_confirmed)fail('RUBRIC_CONFIRMED');fields.settings_json=JSON.stringify(change.settings);}
  if(change.active_until!==undefined){if(!Number.isInteger(change.active_until)||change.active_until<r.active_until||change.active_until>Math.min(r.input_count,r.active_until+20))fail('INVALID_CHANGE');fields.active_until=change.active_until;}
  if(change.batch_calls!==undefined){if(change.batch_calls!==0||r.status!=='batch_complete'||!(change.active_until>r.active_until))fail('INVALID_CHANGE');fields.batch_calls=0;}
  if(!Object.keys(fields).length)fail('INVALID_CHANGE');
  const currentSettings=parse(r.settings_json);
  if(currentSettings.source_run_id&&change.rubric!==undefined&&stable(change.rubric)!==stable(currentSettings.inherited_rubric))fail('COMPARISON_CRITERIA_MISMATCH');
  const privilegedChange=change.settings&&(change.settings.evaluation_variant==='single'||change.settings.source_run_id!=null);
  const pauseOnly=Object.keys(change).length===1&&change.status==='paused';
  await atomic(db,[s(db,`UPDATE screening_runs SET ${Object.keys(fields).map(k=>k+'=?').join(',')},version=version+1,updated_at=? WHERE id=? AND version=? ${pauseOnly?'':'AND lease_until<=?'} AND ${permission} AND (?=0 OR EXISTS(SELECT 1 FROM crm_members WHERE id=? AND active=1 AND role='admin'))`,...Object.values(fields),stamp(),runId,version,...(pauseOnly?[]:[Date.now()]),a.id,privilegedChange?1:0,a.id),eventStmt(db,a,runId,null,{kind:'run_changed',action:change.status})]);
  return readRun(db,runId);
}
export async function mutateCandidate(db,a,{runId,version,candidateId,candidateVersion,change,event}){
  const r=await getRun(db,runId);await authorized(db,a,r);
  if(Object.keys(change).some(k=>!['body','stage','rework'].includes(k))||change.stage&&!CANDIDATE_STAGES.includes(change.stage))fail('INVALID_CHANGE');
  const c=await first(db,'SELECT * FROM screening_candidates WHERE id=? AND run_id=?',candidateId,runId);if(!c)fail('NOT_FOUND','Candidate not found',404);
  await atomic(db,[s(db,`UPDATE screening_candidates SET body_json=?,stage=?,rework=?,version=version+1,updated_at=? WHERE id=? AND version=? AND EXISTS(SELECT 1 FROM screening_runs WHERE id=? AND version=? AND lease_until<=? AND ${permission})`,JSON.stringify(change.body??parse(c.body_json)),change.stage??c.stage,change.rework??c.rework,stamp(),candidateId,candidateVersion,runId,version,Date.now(),a.id),eventStmt(db,a,runId,candidateId,event)]);
  return candidateView(await first(db,'SELECT * FROM screening_candidates WHERE id=?',candidateId));
}

// Attachment writes bind a single candidate version and a server-issued lease.
// The same predicate precedes CRM batches so a transfer/deactivation rolls back
// the business insert and its audit as well as the attachment guard.
function attachmentGuard(db,a,ctx) {
 const {runId,candidateId,leaseToken,candidateVersion,creatorId,creatorVersion,linkId}=ctx;
 return s(db,`UPDATE screening_runs SET updated_at=updated_at WHERE ${leaseGuard()}
 AND mode='live' AND lease_stage=? AND json_extract(settings_json,'$.rubric_confirmed')=1 AND rubric_json IS NOT NULL
 AND EXISTS(SELECT 1 FROM screening_candidates c WHERE c.id=? AND c.run_id=screening_runs.id AND c.version=? AND c.stage='human'
 AND json_extract(c.body_json,'$.rubricVersion')=screening_runs.rubric_version
 AND json_extract(c.body_json,'$.assessment.verdict') IN ('priority','consider','insufficient','not_fit')
 AND julianday(json_extract(c.body_json,'$.expiresAt'))>julianday('now')
 AND (json_extract(c.body_json,'$.initialSnapshot.expiresAt') IS NULL OR julianday(json_extract(c.body_json,'$.initialSnapshot.expiresAt'))>julianday('now'))
 AND (json_extract(c.body_json,'$.snapshot.expiresAt') IS NULL OR julianday(json_extract(c.body_json,'$.snapshot.expiresAt'))>julianday('now')))
 ${creatorId?'AND EXISTS(SELECT 1 FROM crm_creators WHERE id=? AND version=? AND do_not_contact=0)':''}
 ${linkId?'AND EXISTS(SELECT 1 FROM crm_links WHERE id=? AND creator_id=? AND project_id=screening_runs.project_id AND archived_at IS NULL)':''}`,
 runId,leaseToken,Date.now(),a.id,'attach:'+candidateId,candidateId,candidateVersion,...(creatorId?[creatorId,creatorVersion]:[]),...(linkId?[linkId,creatorId]:[]));
}
export function guardedAttachmentDb(db,a,ctx) {
 // Not exposed to request input; the controller owns and advances this context.
 if(!ctx.leaseToken||!ctx.candidateId||!Number.isInteger(ctx.candidateVersion))fail('CONFLICT');
 return {prepare:sql=>db.prepare(sql),async batch(statements) {
  const results=await atomic(db,[attachmentGuard(db,a,ctx),eventStmt(db,a,ctx.runId,ctx.candidateId,{kind:'attach_write_guard'}),...statements]);
  return results.slice(2);
 }};
}
export async function checkpointAttachment(db,a,ctx,{attach,humanDecision,complete=false}) {
 const c=await first(db,'SELECT * FROM screening_candidates WHERE id=? AND run_id=?',ctx.candidateId,ctx.runId);
 if(!c||c.version!==ctx.candidateVersion)fail('CONFLICT');
 const body={...parse(c.body_json),attach,...(complete?{humanDecision,attached:{creator_id:attach.creator_id,link_id:attach.link_id,project_id:attach.project_id}}:{})};
 await atomic(db,[attachmentGuard(db,a,ctx),eventStmt(db,a,ctx.runId,ctx.candidateId,{kind:complete?'attached':'attach_checkpoint',action:complete?'attached':'checkpoint'}),
 s(db,'UPDATE screening_candidates SET body_json=?,stage=?,version=version+1,updated_at=? WHERE id=? AND version=?',JSON.stringify(body),complete?'attached':'human',stamp(),c.id,c.version),
 ...(complete?[s(db,"UPDATE screening_runs SET lease_token=NULL,lease_until=0,lease_stage=NULL,lease_model_reserved=0,version=version+1,updated_at=? WHERE id=? AND lease_token=?",stamp(),ctx.runId,ctx.leaseToken)]:[])]);
 ctx.candidateVersion++;
}
export async function releaseAttachmentLease(db,ctx) {
 // A failed action must release even if ownership changed; this token can only
 // release its own attach lease and cannot approve or alter business records.
 await s(db,"UPDATE screening_runs SET lease_token=NULL,lease_until=0,lease_stage=NULL,lease_model_reserved=0,version=version+1 WHERE id=? AND lease_token=? AND lease_stage=?",ctx.runId,ctx.leaseToken,'attach:'+ctx.candidateId).run();
}

// At most 20 original snapshots are materialized. The ordinary resumable queue
// initializer owns candidate creation; this transaction owns comparison readiness.
export async function createComparison(db,a,{source_run_id,request_id,evaluation_variant,candidate_ids,model_name}) {
 if(!await first(db,"SELECT id FROM crm_members WHERE id=? AND active=1 AND role='admin'",a?.id||''))fail('FORBIDDEN','Admin required',403);
 if(!['single','multi'].includes(evaluation_variant)||typeof source_run_id!=='string'||!source_run_id)fail('INVALID_INPUT','Invalid comparison',422);
 if(candidate_ids!==undefined&&(!Array.isArray(candidate_ids)||!candidate_ids.length||candidate_ids.length>20||candidate_ids.some(x=>typeof x!=='string'||!x)))fail('INVALID_INPUT','Select 1–20 source candidates',422);
 const source=await getRun(db,source_run_id), settings=parse(source.settings_json);
 if(source.mode!=='live'||!settings.rubric_confirmed||!source.rubric_json||!Rubric.safeParse(parse(source.rubric_json)).success||!source.brief?.trim()||source.brief.length>5000||source.status==='initializing')fail('INVALID_COMPARISON_SOURCE','Confirmed live source required');
 if(settings.model_name!==model_name)fail('EVALUATION_MODEL_MISMATCH','Use the source requested model');
 const selected=candidate_ids===undefined?null:[...new Set(candidate_ids)];
 const rows=await all(db,`SELECT id,position,channel_id,version,json_extract(body_json,'$.initialSnapshot') snapshot_json FROM screening_candidates WHERE run_id=? AND position<? AND channel_id IS NOT NULL AND stage NOT IN ('duplicate','invalid','expired') AND json_extract(body_json,'$.initialSnapshot.id') IS NOT NULL ${selected?'AND id IN (SELECT value FROM json_each(?))':''} ORDER BY position LIMIT 20`,source.id,source.active_until,...(selected?[JSON.stringify(selected)]:[]));
 if(!rows.length||selected&&rows.length!==selected.length)fail('INVALID_SELECTION','Select opened source channels with initial snapshots',422);
 const canonical=new Set(), copies=[];
 for(const row of rows){
  const snapshot=parse(row.snapshot_json);
  if(!/^UC[A-Za-z0-9_-]{22}$/.test(row.channel_id)||snapshot?.channel?.id!==row.channel_id||typeof snapshot.id!=='string'||!snapshot.id||!Array.isArray(snapshot.videos)||snapshot.videos.length>10||!snapshot.evidence?.docs||!Number.isFinite(Date.parse(snapshot.fetchedAt))||!Number.isFinite(Date.parse(snapshot.expiresAt)))fail('INVALID_COMPARISON_SOURCE','Incomplete original snapshot');
  if(Date.parse(snapshot.expiresAt)<=Date.now())fail('EVIDENCE_EXPIRED','Original evidence expired');
  if(canonical.has(row.channel_id))continue;canonical.add(row.channel_id);copies.push({...row,snapshot});
 }
 const comparisonSettings={evaluation_variant,model_name,requested_model:model_name,prompt_version:settings.prompt_version||'screening-v1',rubric_confirmed:false,comparison_ready:false,source_run_id:source.id,source_version:source.version,source_criteria_version:source.rubric_version,source_candidate_ids:copies.map(c=>c.id),snapshot_ids:copies.map(c=>c.snapshot.id),inherited_rubric:parse(source.rubric_json)};
 const target=await createRun(db,a,{project_id:source.project_id,request_id,input_text:copies.map(c=>'https://youtube.com/channel/'+c.channel_id).join('\n'),brief_override:source.brief,mode:'live',settings:comparisonSettings});
 if(target.settings.comparison_ready)return target;
 const candidates=await all(db,'SELECT id,position,version FROM screening_candidates WHERE run_id=? ORDER BY position LIMIT 20',target.id);
 if(candidates.length!==copies.length)fail('CONFLICT');
 const ready={...comparisonSettings,comparison_ready:true};
 const guards=copies.map(()=>"EXISTS(SELECT 1 FROM screening_candidates WHERE id=? AND run_id=? AND version=? AND julianday(json_extract(body_json,'$.initialSnapshot.expiresAt'))>julianday('now'))").join(' AND ');
 const statements=[s(db,`UPDATE screening_runs SET settings_json=?,rubric_json=?,rubric_version=?,status=CASE WHEN status='paused' THEN 'paused' ELSE 'needs_confirmation' END,version=version+1,updated_at=? WHERE id=? AND version=? AND lease_until<=? AND ${permission} AND EXISTS(SELECT 1 FROM screening_runs src WHERE src.id=? AND src.version=? AND src.mode='live' AND json_extract(src.settings_json,'$.rubric_confirmed')=1) AND ${guards} AND (SELECT count(*) FROM screening_candidates c JOIN json_each(?) j ON c.id=json_extract(j.value,'$.id') AND c.version=json_extract(j.value,'$.version') WHERE c.run_id=screening_runs.id)=?`,JSON.stringify(ready),source.rubric_json,source.rubric_version,stamp(),target.id,target.version,Date.now(),a.id,source.id,source.version,...copies.flatMap(c=>[c.id,source.id,c.version]),JSON.stringify(candidates.map(c=>({id:c.id,version:c.version}))),copies.length),eventStmt(db,a,target.id,null,{kind:'comparison_ready',count:copies.length})];
 for(const c of candidates){
  const copy=copies[c.position],snapshot=copy.snapshot,ref={kind:'channel',value:copy.channel_id,key:'channel:'+copy.channel_id};
  const body={ref,inputAliases:['https://youtube.com/channel/'+copy.channel_id],...snapshot,initialSnapshot:snapshot,rubricVersion:source.rubric_version};
  statements.push(s(db,"UPDATE screening_candidates SET body_json=?,channel_id=?,stage='collect',version=version+1,updated_at=? WHERE id=? AND version=?",JSON.stringify(body),copy.channel_id,stamp(),c.id,c.version));
 }
 await atomic(db,statements);
 return readRun(db,target.id);
}
