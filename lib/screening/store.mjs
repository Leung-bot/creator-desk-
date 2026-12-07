import { DiscoveryPlan, DiscoveryTargetCount, ERROR_CODES, MODEL_FINISH_REASONS, POLICY, ScreeningError, RUN_STATES, CANDIDATE_STAGES, Rubric } from './contracts.mjs';
import { parseYouTubeList } from '../../public/screening-input.mjs';
import { SCOPED_CREATOR_IDENTITY_SQL, assertContactableMatches, discoveryIdentityKeys, readScopedCreatorIdentitySnapshot } from './creator-identity.mjs';
import { assertFreshDiscovery, canonicalJson, nextDiscoveryWork, safeSearchResult, safeSummaries, selectDiscoveryCandidates } from './discovery.mjs';
import { makeEvidence } from './facts.mjs';
import { evaluateHardFilters } from './criteria.mjs';
const fail=(code,message=code,status=409)=>{throw new ScreeningError(code,message,status);};
const id=()=>crypto.randomUUID(), stamp=()=>new Date().toISOString();
const s=(db,sql,...v)=>db.prepare(sql).bind(...v);
const first=(db,sql,...v)=>s(db,sql,...v).first();
const all=async(db,sql,...v)=>(await s(db,sql,...v).all()).results;
const parse=v=>v==null?null:JSON.parse(v);
const stable=canonicalJson;
const runView=r=>{const {rubric_json,settings_json,manifest_json,input_errors_json,...rest}=r;return {...rest,rubric:parse(rubric_json),settings:parse(settings_json),manifest:parse(manifest_json),input_errors:parse(input_errors_json)};};
const candidateView=c=>{const {body_json,evidence_expired,_resultCountsJson,_sortVersion,...rest}=c;return {...rest,body:parse(body_json)};};
// Rechecked inside every write statement, including after asynchronous reads.
const permission=`EXISTS (SELECT 1 FROM crm_members m JOIN crm_projects p ON p.id=screening_runs.project_id WHERE m.id=? AND m.active=1 AND m.role IN ('member','admin') AND (m.role='admin' OR (screening_runs.owner_id=m.id AND p.owner_id=m.id AND COALESCE(json_extract(screening_runs.settings_json,'$.evaluation_variant'),'multi')='multi' AND json_extract(screening_runs.settings_json,'$.source_run_id') IS NULL)))`;
async function getRun(db,key){const r=await first(db,'SELECT * FROM screening_runs WHERE id=?',key);if(!r)fail('NOT_FOUND','Run not found',404);return r;}
async function authorized(db,a,r){if(!a?.id)fail('FORBIDDEN','Write access required',403);const ok=await first(db,`SELECT id FROM screening_runs WHERE id=? AND ${permission}`,r.id,a.id);if(!ok)fail('FORBIDDEN','Current project and run ownership required',403);}
async function atomic(db,statements){try {const result=await db.batch(statements);if(result[0].meta.changes!==1)fail('CONFLICT');return result;}catch(e){if(String(e.message).includes('screening_events.actor_id'))fail('CONFLICT');throw e;}}
function eventStmt(db,a,runId,candidateId,event={}) {
  // Event summaries accept controller-authored operational fields only; never model conversations.
  const summary={};for(const k of ['code','stage','action','reason','duplicate_of','count','model','tool','summary','prompt_version','queryId','attemptId','planRevision','searchCalls','returnedVideos','uniqueChannels','skippedDoNotContact']) if(['string','number','boolean'].includes(typeof event[k]))summary[k]=typeof event[k]==='string'?event[k].slice(0,300):event[k];
  if(MODEL_FINISH_REASONS.includes(event.finishReason))summary.finishReason=event.finishReason;
  if(Number.isFinite(event.duration_ms)&&event.duration_ms>=0)summary.duration_ms=event.duration_ms;
  if(event.usage){summary.usage={};for(const k of ['prompt_tokens','completion_tokens','total_tokens','input_tokens','output_tokens'])if(Number.isFinite(event.usage[k])&&event.usage[k]>=0)summary.usage[k]=event.usage[k];}
  return s(db,`INSERT INTO screening_events(id,run_id,candidate_id,actor_id,kind,role,summary_json,created_at) VALUES (?,?,?,CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?)`,id(),runId,candidateId||null,a.id,String(event.kind||'checkpoint').slice(0,80),event.role||null,JSON.stringify(summary),stamp());
}
export async function createRun(db,a,input) {
  if(input.sourceType==='discover')return createDiscoveryRun(db,a,input);
  if(input.sourceType!==undefined&&input.sourceType!=='manual')fail('INVALID_INPUT','Unknown source type',422);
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
  if(settings.sourceType!==undefined&&settings.sourceType!=='manual')fail('INVALID_INPUT','Source type must use the creation argument',422);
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
export async function createDiscoveryRun(db,a,input) {
  const allowed=['project_id','request_id','brief_override','input_text','sourceType','targetCount','mode','settings'];
  if(Object.keys(input).some(key=>!allowed.includes(key))||(input.mode??'live')!=='live'||input.sourceType!=='discover'
    ||input.input_text!==undefined&&(typeof input.input_text!=='string'||input.input_text.trim()))fail('INVALID_INPUT','Invalid discovery input',422);
  if(typeof input.request_id!=='string'||!input.request_id.trim()||input.request_id.length>160)fail('INVALID_INPUT','request_id required',422);
  const count=DiscoveryTargetCount.safeParse(input.targetCount);if(!count.success)fail('INVALID_INPUT','targetCount must be 1–50',422);
  const base=input.settings??{};
  const settingsKeys=['model_name','requested_model','prompt_version','discovery_prompt_version','evaluation_variant','snapshot_ids','rubric_confirmed'];
  if(!base||typeof base!=='object'||Array.isArray(base)||Object.keys(base).some(key=>!settingsKeys.includes(key))
    ||base.evaluation_variant!==undefined&&base.evaluation_variant!=='multi'||base.rubric_confirmed===true
    ||base.snapshot_ids!==undefined&&(!Array.isArray(base.snapshot_ids)||base.snapshot_ids.length))fail('INVALID_INPUT','Invalid initial settings',422);
  for(const key of ['model_name','requested_model','prompt_version','discovery_prompt_version'])if(base[key]!==undefined&&(typeof base[key]!=='string'||!base[key].trim()||base[key].length>160))fail('INVALID_INPUT','Invalid model or prompt setting',422);
  if(base.rubric_confirmed!==undefined&&base.rubric_confirmed!==false)fail('INVALID_INPUT','Invalid initial confirmation',422);
  const project=await first(db,`SELECT p.* FROM crm_projects p JOIN crm_members m ON m.id=? WHERE p.id=? AND m.active=1 AND m.role IN ('member','admin') AND (m.role='admin' OR p.owner_id=m.id)`,a?.id||'',input.project_id);
  if(!project)fail('FORBIDDEN','Project ownership required',403);
  const old=await first(db,'SELECT * FROM screening_runs WHERE owner_id=? AND request_id=?',a.id,input.request_id);
  const value=input.brief_override===undefined?(old?.brief??project.brief):input.brief_override;
  if(typeof value!=='string'||!value.trim()||value.trim().length>5000)fail('INVALID_INPUT','Invalid brief',422);
  const brief=value.trim(),request={project_id:input.project_id,brief,sourceType:'discover',targetCount:count.data,mode:'live',settings:base};
  if(old){if(stable(parse(old.manifest_json).request)!==stable(request))fail('IDEMPOTENCY_CONFLICT');await authorized(db,a,old);return readRun(db,old.id);}
  const settings={...base,sourceType:'discover',targetCount:count.data,rubric_confirmed:false,snapshot_ids:[],discovery:{phase:'needs_plan',revision:0,queries:[],attempts:[],activeAttemptId:null}};
  const manifest={request,items:[],discovery:{searches:[],hydratedIds:[],summaries:[],frozen:null,skipped:[]}},t=stamp();
  await s(db,`INSERT OR IGNORE INTO screening_runs(id,project_id,owner_id,request_id,mode,status,brief,settings_json,manifest_json,input_errors_json,input_count,active_until,created_at,updated_at) SELECT ?,?,?,?,'live','needs_plan',?,?,?,'[]',0,0,?,? FROM crm_members m JOIN crm_projects p ON p.id=? WHERE m.id=? AND m.active=1 AND m.role IN ('member','admin') AND (m.role='admin' OR p.owner_id=m.id)`,id(),project.id,a.id,input.request_id,brief,JSON.stringify(settings),JSON.stringify(manifest),t,t,project.id,a.id).run();
  const saved=await first(db,'SELECT * FROM screening_runs WHERE owner_id=? AND request_id=?',a.id,input.request_id);
  if(!saved)fail('FORBIDDEN','Access changed',403);
  if(stable(parse(saved.manifest_json).request)!==stable(request))fail('IDEMPOTENCY_CONFLICT');
  return readRun(db,saved.id);
}

async function discoveryRecord(db,a,runId,options={}) {
  const {version,leaseToken}=options;
  if(Object.hasOwn(options,'leaseToken')&&(typeof leaseToken!=='string'||!leaseToken))fail('CONFLICT');
  const r=await getRun(db,runId);await authorized(db,a,r);
  const settings=parse(r.settings_json),manifest=parse(r.manifest_json);
  if(settings.sourceType!=='discover'||r.mode!=='live'||!settings.discovery||!manifest.discovery)fail('INVALID_STAGE');
  if(version!==undefined&&r.version!==version)fail('CONFLICT');
  if(leaseToken!==undefined&&(r.lease_token!==leaseToken||r.lease_until<=Date.now()))fail('CONFLICT');
  if(!Array.isArray(settings.discovery.attempts)||settings.discovery.attempts.length>POLICY.maxSearchCalls)fail('INVALID_STAGE');
  return {r,settings,manifest};
}
async function writeDiscovery(db,a,r,{settings,manifest,status,event={},leaseToken,release=true,preservePause=true}) {
  // The request portion is immutable even when a controller updates recall metadata.
  if(stable(manifest.request)!==stable(parse(r.manifest_json).request))fail('INVALID_CHANGE');
  await atomic(db,[s(db,`UPDATE screening_runs SET settings_json=?,manifest_json=?,status=${preservePause?"CASE WHEN status='paused' THEN 'paused' ELSE ? END":'?'},${release?'lease_token=NULL,lease_until=0,lease_stage=NULL,lease_model_reserved=0,':''}version=version+1,updated_at=? WHERE id=? AND version=? AND settings_json=? AND manifest_json=? AND ${permission} ${leaseToken!==undefined?'AND lease_token=? AND lease_until>?':'AND lease_until<=?'}`,JSON.stringify(settings),JSON.stringify(manifest),status,stamp(),r.id,r.version,r.settings_json,r.manifest_json,a.id,...(leaseToken!==undefined?[leaseToken,Date.now()]:[Date.now()])),eventStmt(db,a,r.id,null,event)]);
  return readRun(db,r.id);
}
async function planFingerprint(value) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(value)));
  return [...new Uint8Array(bytes)].map(value=>value.toString(16).padStart(2,'0')).join('');
}
export async function finishDiscoveryPlan(db,a,{runId,leaseToken,plan,errorCode}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId,{leaseToken});
  if(r.lease_stage!=='plan'||settings.rubric_confirmed)fail('INVALID_STAGE');
  if(errorCode!==undefined){
    const code=Object.values(ERROR_CODES).includes(errorCode)?errorCode:'SCREENING_FAILED';
    return writeDiscovery(db,a,r,{settings:{...settings,plan_error:code},manifest,status:['MODEL_OUTCOME_UNKNOWN','MODEL_RATE_LIMIT'].includes(code)?'paused':'needs_plan',leaseToken,event:{kind:'step_error',role:'planner',code}});
  }
  const checked=DiscoveryPlan.safeParse(plan);if(!checked.success)fail('INVALID_INPUT','Invalid discovery plan',422);
  const next={...settings,searchPlan:checked.data.searchPlan,plan_error:null,discovery:{...settings.discovery,phase:'needs_confirmation'}};
  // Rubric and the JSON checkpoint must commit under the same lease.
  await atomic(db,[s(db,`UPDATE screening_runs SET rubric_json=?,settings_json=?,status=CASE WHEN status='paused' THEN 'paused' ELSE 'needs_confirmation' END,lease_token=NULL,lease_until=0,lease_stage=NULL,lease_model_reserved=0,version=version+1,updated_at=? WHERE ${leaseGuard()} AND lease_stage='plan' AND version=?`,JSON.stringify(checked.data.rubric),JSON.stringify(next),stamp(),runId,leaseToken,Date.now(),a.id,r.version),eventStmt(db,a,runId,null,{kind:'step',role:'planner',action:'needs_confirmation'})]);
  return readRun(db,runId);
}
export async function confirmDiscovery(db,a,{runId,version,rubric,searchPlan}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId);
  const checked=DiscoveryPlan.safeParse({rubric,searchPlan});if(!checked.success)fail('INVALID_INPUT','Invalid discovery plan',422);
  const fingerprint=await planFingerprint(checked.data),d=settings.discovery;
  if(settings.rubric_confirmed&&d.confirmation===fingerprint)return readRun(db,runId);
  if(r.version!==version)fail('CONFLICT');
  if(r.lease_until>Date.now()||r.input_count||!['needs_plan','needs_confirmation',...(!settings.rubric_confirmed?['paused']:[])].includes(r.status))fail('INVALID_STAGE');
  if(settings.rubric_confirmed&&(d.phase!=='empty'||stable(parse(r.rubric_json))!==stable(checked.data.rubric)))fail('RUBRIC_CONFIRMED');
  if(settings.rubric_confirmed&&d.attempts.length<=d.confirmedAtAttempt)fail('INVALID_STAGE','尚未执行新的搜索，请新建任务调整已确认方案。');
  if(checked.data.searchPlan.queries.length>POLICY.maxSearchCalls-d.attempts.length)fail('SEARCH_BUDGET','本任务剩余搜索次数不足。');
  const revision=d.revision+1,nextSettings={...settings,rubric_confirmed:true,hardFilters:checked.data.rubric.hard_filters || {},plan_error:null,searchPlan:checked.data.searchPlan,discovery:{...d,phase:'search',revision,confirmation:fingerprint,confirmedAtAttempt:d.attempts.length,activeAttemptId:null,queries:[...d.queries,...checked.data.searchPlan.queries.map((spec,i)=>({id:`q${revision}_${i}`,revision,spec,status:'pending'}))]}};
  const nextManifest={...manifest,discovery:{...manifest.discovery,frozen:null}};
  await atomic(db,[s(db,`UPDATE screening_runs SET rubric_json=?,settings_json=?,manifest_json=?,status='discovering',version=version+1,updated_at=? WHERE id=? AND version=? AND lease_until<=? AND ${permission}`,JSON.stringify(checked.data.rubric),JSON.stringify(nextSettings),JSON.stringify(nextManifest),stamp(),runId,version,Date.now(),a.id),eventStmt(db,a,runId,null,{kind:'discovery',action:'confirmed',planRevision:revision,searchCalls:d.attempts.length})]);
  return readRun(db,runId);
}
export async function reserveSearch(db,a,{runId,leaseToken,queryId}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId,{leaseToken}),d=settings.discovery;
  if(r.lease_stage!=='discover'||r.status!=='discovering')fail('INVALID_STAGE');
  if(d.attempts.length>=POLICY.maxSearchCalls)fail('SEARCH_BUDGET','本任务搜索预算已用尽。');
  const work=nextDiscoveryWork(settings,manifest);
  if(work.type!=='search'||work.queryId!==queryId)fail('INVALID_STAGE');
  const attempt={id:id(),queryId,state:'reserved',at:stamp()};
  await writeDiscovery(db,a,r,{settings:{...settings,discovery:{...d,attempts:[...d.attempts,attempt],activeAttemptId:attempt.id}},manifest,status:r.status,leaseToken,release:false,event:{kind:'search',action:'reserved',queryId,attemptId:attempt.id,searchCalls:d.attempts.length+1}});
  return {attemptId:attempt.id,query:work.query};
}
export async function finishSearch(db,a,{runId,leaseToken,attemptId,result}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId,{leaseToken}),d=settings.discovery;
  if(r.lease_stage!=='discover'||d.phase!=='search'||d.activeAttemptId!==attemptId)fail('CONFLICT');
  const attempt=d.attempts.find(row=>row.id===attemptId);
  if(attempt?.state!=='reserved')fail('CONFLICT');
  const output=safeSearchResult(result),queries=d.queries.map(row=>row.id===attempt.queryId?{...row,status:'done'}:row);
  const pending=queries.some(row=>row.status==='pending'),exhausted=pending&&d.attempts.length>=POLICY.maxSearchCalls;
  return writeDiscovery(db,a,r,{settings:{...settings,discovery:{...d,queries,phase:pending?'search':'hydrate',activeAttemptId:null,attempts:d.attempts.map(row=>row.id===attemptId?{...row,state:'completed'}:row),...(exhausted?{errorCode:'SEARCH_BUDGET'}:{})}},manifest:{...manifest,discovery:{...manifest.discovery,searches:[...manifest.discovery.searches,{queryId:attempt.queryId,attemptId,...output,fetchedAt:stamp()}]}},status:exhausted?'paused':'discovering',leaseToken,event:{kind:'search',action:'completed',queryId:attempt.queryId,attemptId,returnedVideos:output.returnedVideos,count:output.items.length,searchCalls:d.attempts.length}});
}
export async function finishChannelSummaries(db,a,{runId,leaseToken,channelIds,summaries}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId,{leaseToken}),work=nextDiscoveryWork(settings,manifest);
  if(r.lease_stage!=='discover'||work.type!=='hydrate'||stable(work.channelIds)!==stable(channelIds))fail('INVALID_STAGE');
  const clean=safeSummaries(summaries,work.channelIds),m=manifest.discovery;
  const updated={...manifest,discovery:{...m,hydratedIds:[...new Set([...m.hydratedIds,...work.channelIds])],summaries:[...m.summaries,...clean]}};
  const next=nextDiscoveryWork(settings,updated);
  return writeDiscovery(db,a,r,{settings:{...settings,discovery:{...settings.discovery,phase:next.type==='enqueue'?'enqueue':next.type==='precheck'?'prefilter':'hydrate'}},manifest:updated,status:'discovering',leaseToken,event:{kind:'discovery',action:'hydrated',count:clean.length}});
}
export async function finishPrecheck(db,a,{runId,leaseToken,channelId,snapshot}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId,{leaseToken});
  const identities=await readScopedCreatorIdentitySnapshot(db,discoveryIdentityKeys(manifest)),work=nextDiscoveryWork(settings,manifest,identities.rows);
  if(r.lease_stage!=='discover'||work.type!=='precheck'||work.channelId!==channelId)fail('CONFLICT');
  if(snapshot?.channel?.id!==channelId||!Array.isArray(snapshot.videos)||snapshot.videos.length>POLICY.initialVideos||!Number.isFinite(Date.parse(snapshot.fetchedAt)))fail('DISCOVERY_INVALID_RESULT');
  const clean={id:id(),channel:snapshot.channel,videos:snapshot.videos,fetchedAt:snapshot.fetchedAt,expiresAt:new Date(Date.parse(snapshot.fetchedAt)+POLICY.evidenceTtlMs).toISOString(),evidence:makeEvidence(snapshot.channel,snapshot.videos)};
  const gate=evaluateHardFilters(settings.hardFilters,clean.channel,clean.videos),m=manifest.discovery;
  const updated={...manifest,discovery:{...m,prechecks:[...(m.prechecks || []),{channelId,snapshot:clean}]}};
  const next=nextDiscoveryWork(settings,updated,identities.rows);
  return writeDiscovery(db,a,r,{settings:{...settings,discovery:{...settings.discovery,phase:next.type==='enqueue'?'enqueue':'prefilter'}},manifest:updated,status:'discovering',leaseToken,event:{kind:'discovery',action:'prefilter_'+gate.status,count:clean.evidence.views.sampleSize,reason:`${channelId} · ${gate.checks.map(row=>`${row.key}: ${JSON.stringify(row.actual)} (${row.status})`).join('; ')}`}});
}
export async function failDiscovery(db,a,{runId,leaseToken,errorCode}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId,{leaseToken}),d=settings.discovery;
  if(r.lease_stage!=='discover')fail('INVALID_STAGE');
  const code=Object.values(ERROR_CODES).includes(errorCode)?errorCode:'SCREENING_FAILED';
  const unknown=['YOUTUBE_TIMEOUT','YOUTUBE_UNAVAILABLE'].includes(code),attemptId=d.activeAttemptId;
  const next={...d,resumePhase:d.phase,phase:'blocked',errorCode:code,attempts:d.attempts.map(row=>row.id===attemptId?{...row,state:unknown?'unknown':'failed'}:row)};
  return writeDiscovery(db,a,r,{settings:{...settings,discovery:next},manifest,status:'paused',leaseToken,event:{kind:'discovery',action:'failed',code,attemptId,searchCalls:d.attempts.length}});
}
export async function resolveDiscovery(db,a,{runId,version,action,queryIds,confirmUnknown=false}) {
  if(!Number.isInteger(version)||version<1)fail('INVALID_INPUT','A current task version is required',422);
  const {r,settings,manifest}=await discoveryRecord(db,a,runId,{version}),d=structuredClone(settings.discovery),m=structuredClone(manifest.discovery);
  if(!settings.rubric_confirmed||r.input_count||d.phase==='completed')fail('INVALID_STAGE');
  if(!['resume','retry','skip','finish_searches','partial'].includes(action))fail('INVALID_INPUT','Invalid recovery action',422);
  const active=d.attempts.find(row=>row.id===d.activeAttemptId);
  if(r.lease_until>Date.now()&&!(r.status==='paused'&&['retry','skip','finish_searches','partial'].includes(action)))fail('CONFLICT');
  if(active?.state==='reserved')active.state='unknown';
  if(action==='retry'){
    if(!active||!['failed','unknown'].includes(active.state))fail('INVALID_STAGE');
    if(active.state==='unknown'&&confirmUnknown!==true)fail('DISCOVERY_OUTCOME_UNKNOWN','上次搜索结果未知，重试需要明确确认。');
    if(d.attempts.length>=POLICY.maxSearchCalls)fail('SEARCH_BUDGET');
    d.phase='search';
  }else if(action==='skip'){
    if(!active)fail('INVALID_STAGE');d.queries=d.queries.map(row=>row.id===active.queryId?{...row,status:'skipped'}:row);d.phase=d.queries.some(row=>row.status==='pending')?'search':'hydrate';
  }else if(['finish_searches','partial'].includes(action)){
    d.queries=d.queries.map(row=>row.status==='pending'?{...row,status:'skipped'}:row);d.phase=action==='partial'?'enqueue':'hydrate';
  }else{
    if(active)fail('DISCOVERY_ACTION_REQUIRED','请先决定重试或跳过未完成搜索。');
    if(d.phase==='blocked')d.phase=d.resumePhase;
    if(!['search','hydrate','prefilter','enqueue'].includes(d.phase))fail('INVALID_STAGE');
  }
  if(queryIds!==undefined){
    const pending=d.queries.filter(row=>row.status==='pending');
    if(!Array.isArray(queryIds)||!queryIds.length||new Set(queryIds).size!==queryIds.length||queryIds.some(key=>!pending.some(row=>row.id===key)))fail('INVALID_INPUT','Select remaining queries',422);
    d.queries=d.queries.map(row=>row.status==='pending'&&!queryIds.includes(row.id)?{...row,status:'skipped'}:row);
  }
  if(d.phase==='search'&&d.queries.filter(row=>row.status==='pending').length>POLICY.maxSearchCalls-d.attempts.length)fail('SEARCH_BUDGET','请选择剩余预算能执行的搜索词，或采用部分结果。');
  d.activeAttemptId=null;delete d.errorCode;delete d.resumePhase;
  // Retires the old lease, so a response arriving after this choice cannot commit.
  return writeDiscovery(db,a,r,{settings:{...settings,discovery:d},manifest:{...manifest,discovery:m},status:'discovering',preservePause:false,leaseToken:r.lease_until>Date.now()?r.lease_token:undefined,event:{kind:'discovery',action,searchCalls:d.attempts.length}});
}
export async function freezeDiscoveryCandidates(db,a,{runId,leaseToken}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId,{leaseToken});
  assertFreshDiscovery(manifest);
  const snapshot=await readScopedCreatorIdentitySnapshot(db,discoveryIdentityKeys(manifest));
  if(r.lease_stage!=='discover'||nextDiscoveryWork(settings,manifest,snapshot.rows).type!=='enqueue')fail('INVALID_STAGE');
  if(manifest.discovery.frozen!==null)return readRun(db,runId);
  const selection=selectDiscoveryCandidates(settings,manifest,snapshot.rows);
  return writeDiscovery(db,a,r,{settings:{...settings,discovery:{...settings.discovery,phase:'enqueue'}},manifest:{...manifest,discovery:{...manifest.discovery,frozen:selection.selected,skipped:selection.skipped,statistics:selection.statistics}},status:r.status,leaseToken,release:false,event:{kind:'discovery',action:'queue_frozen',count:selection.selected.length,skippedDoNotContact:selection.statistics.skippedDoNotContact}});
}
export async function materializeDiscovery(db,a,{runId,leaseToken}) {
  const {r,settings,manifest}=await discoveryRecord(db,a,runId);
  if(settings.discovery.phase==='completed')return readRun(db,runId);
  assertFreshDiscovery(manifest);
  if(r.lease_token!==leaseToken||r.lease_until<=Date.now()||r.lease_stage!=='discover'||settings.discovery.phase!=='enqueue'||!Array.isArray(manifest.discovery.frozen))fail('INVALID_STAGE');
  const snapshot=await readScopedCreatorIdentitySnapshot(db,discoveryIdentityKeys(manifest)),m=manifest.discovery;
  // Revalidate the entire frozen set, prune only, and never backfill or search.
  const current=selectDiscoveryCandidates({...settings,targetCount:POLICY.maxDiscoverCandidates},manifest,snapshot.rows);
  const eligible=new Map(current.eligible.map(row=>[row.channelId,row]));
  const kept=m.frozen.filter(row=>eligible.has(row.channelId)).map(row=>eligible.get(row.channelId));
  const dropped=m.frozen.filter(row=>!eligible.has(row.channelId)).map(row=>({channelId:row.channelId,reason:'identity_changed_before_enqueue',detail:current.skipped.find(item=>item.channelId===row.channelId)?.reason??'identity_unresolved'}));
  const phase=kept.length?'completed':'empty',nextSettings={...settings,discovery:{...settings.discovery,phase,activeAttemptId:null}};
  const beyondTarget=Math.max(0,current.statistics.eligibleChannels-settings.targetCount);
  const nextManifest={...manifest,discovery:{...m,frozen:kept,skipped:[...m.skipped,...dropped],statistics:{...current.statistics,admitted:kept.length,beyondTarget,notBackfilled:current.statistics.eligibleChannels-kept.length-beyondTarget},queueRevision:(m.queueRevision??0)+1}};
  const t=stamp(),candidates=kept.map((row,position)=>({id:id(),position,key:'channel:'+row.channelId,channelId:row.channelId,body:{ref:{kind:'channel',value:row.channelId,key:'channel:'+row.channelId},inputAliases:[`https://youtube.com/channel/${row.channelId}`],...(row.snapshot?{...row.snapshot,initialSnapshot:row.snapshot,prefiltered:true}:{}),discovery:{origins:row.origins,crm:row.crm}}}));
  const statements=[
    s(db,`UPDATE screening_runs SET updated_at=updated_at WHERE ${leaseGuard()} AND version=? AND settings_json=? AND manifest_json=? AND ${SCOPED_CREATOR_IDENTITY_SQL}=? AND NOT EXISTS(SELECT 1 FROM screening_candidates WHERE run_id=screening_runs.id)`,runId,leaseToken,Date.now(),a.id,r.version,r.settings_json,r.manifest_json,snapshot.keysJson,snapshot.json),
    eventStmt(db,a,runId,null,{kind:'discovery',action:'queue_write_guard'}),
    s(db,`INSERT INTO screening_candidates(id,run_id,position,input_key,channel_id,stage,body_json,created_at,updated_at) SELECT json_extract(value,'$.id'),?,CAST(key AS INTEGER),json_extract(value,'$.key'),json_extract(value,'$.channelId'),'collect',json_extract(value,'$.body'),?,? FROM json_each(?)`,runId,t,t,JSON.stringify(candidates)),
    s(db,`UPDATE screening_runs SET settings_json=?,manifest_json=?,input_count=?,active_until=?,status=CASE WHEN status='paused' THEN 'paused' ELSE ? END,lease_token=NULL,lease_until=0,lease_stage=NULL,lease_model_reserved=0,version=version+1,updated_at=? WHERE ${leaseGuard()} AND (SELECT count(*) FROM screening_candidates WHERE run_id=screening_runs.id)=? AND (?=0 OR ((SELECT min(position) FROM screening_candidates WHERE run_id=screening_runs.id)=0 AND (SELECT max(position) FROM screening_candidates WHERE run_id=screening_runs.id)=?-1))`,JSON.stringify(nextSettings),JSON.stringify(nextManifest),kept.length,Math.min(POLICY.batchSize,kept.length),kept.length?'running':'needs_confirmation',t,runId,leaseToken,Date.now(),a.id,kept.length,kept.length,kept.length),
    eventStmt(db,a,runId,null,{kind:'discovery',action:kept.length?'enqueued':'empty',count:kept.length,searchCalls:settings.discovery.attempts.length}),
  ];
  await atomic(db,statements);return readRun(db,runId);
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
  return updates.length;
}
// Classification is computed across the whole run, including unvisited pages.
// The execution queue below still reads by position, never by this display rank.
const expiryFields=['$.expiresAt','$.snapshot.expiresAt','$.initialSnapshot.expiresAt'];
const rankedCandidates=`WITH source AS (SELECT * FROM screening_candidates WHERE run_id=?), aged AS (
 SELECT *,CASE WHEN ${expiryFields.map(path=>`(CASE WHEN json_type(body_json,'${path}') IN ('integer','real') THEN json_extract(body_json,'${path}') ELSE (julianday(json_extract(body_json,'${path}'))-2440587.5)*86400000 END)<=?`).join(' OR ')} THEN 1 ELSE 0 END evidence_expired FROM source
), ranked AS (SELECT *,CASE
 WHEN evidence_expired=1 OR stage='expired' THEN 'expired'
 WHEN stage='attached' THEN 'attached'
 WHEN json_extract(body_json,'$.humanDecision.action')='reject' THEN 'skipped'
 WHEN json_extract(body_json,'$.humanDecision.action')='hold' THEN 'held'
 WHEN stage IN ('failed','invalid','duplicate','unknown_outcome') THEN stage
 WHEN stage='human' AND json_extract(body_json,'$.errorCode') IS NULL AND COALESCE(json_extract(body_json,'$.review.action'),'ready_for_human')='ready_for_human' AND json_extract(body_json,'$.assessment.verdict') IN ('priority','consider','insufficient','not_fit') THEN json_extract(body_json,'$.assessment.verdict')
 WHEN stage='human' THEN 'needs_review' ELSE 'pending' END resultGroup FROM aged)`;
const recommendationOrder=`CASE resultGroup ${['priority','consider','insufficient','not_fit','needs_review','pending','failed','unknown_outcome','invalid','duplicate','expired','attached','held','skipped'].map((group,index)=>`WHEN '${group}' THEN ${index}`).join(' ')} ELSE 99 END,position,id`;
const rankedArgs=(key,time)=>[key,time,time,time];
async function recommendationMeta(db,key,time){
 const rows=await all(db,`${rankedCandidates} SELECT resultGroup,count(*) count,sum(version) versions,sum(evidence_expired) expired FROM ranked GROUP BY resultGroup`,...rankedArgs(key,time));
 const current=await getRun(db,key);
 return {sortVersion:[current.version,rows.reduce((n,r)=>n+r.count,0),rows.reduce((n,r)=>n+r.versions,0),rows.reduce((n,r)=>n+r.expired,0)].join(':'),resultCounts:Object.fromEntries(rows.map(row=>[row.resultGroup,row.count]))};
}
// Reads the ranked page, full-run group counts, and sortVersion in one atomic SQLite query
// so concurrent mutations cannot cause counts/sortVersion to diverge from the returned page.
async function recommendationPage(db,key,time,limit,offset){
 const rows=await all(db,`${rankedCandidates}, grouped AS (
  SELECT json_group_object(resultGroup,cnt) resultCountsJson,COALESCE(sum(cnt),0) totalCount,COALESCE(sum(versions),0) totalVersions,COALESCE(sum(expiredCount),0) totalExpired
  FROM (SELECT resultGroup,count(*) cnt,sum(version) versions,sum(evidence_expired) expiredCount FROM ranked GROUP BY resultGroup)
 ), run_row AS (SELECT version runVersion FROM screening_runs WHERE id=?)
 SELECT ranked.*,grouped.resultCountsJson _resultCountsJson,(run_row.runVersion||':'||grouped.totalCount||':'||grouped.totalVersions||':'||grouped.totalExpired) _sortVersion
 FROM ranked CROSS JOIN grouped CROSS JOIN run_row
 ORDER BY ${recommendationOrder} LIMIT ? OFFSET ?`,...rankedArgs(key,time),key,limit,offset);
 if(rows.length){
  return {rows,meta:{sortVersion:rows[0]._sortVersion,resultCounts:JSON.parse(rows[0]._resultCountsJson||'{}')}};
 }
 return {rows,meta:await recommendationMeta(db,key,time)};
}
export async function readCandidate(db,key,candidateId){
 const r=await getRun(db,key),time=Date.now();
 let row=await first(db,`${rankedCandidates} SELECT * FROM ranked WHERE id=?`,...rankedArgs(key,time),candidateId);
 if(!row)fail('NOT_FOUND','Candidate not found',404);
 const expiredWrites=await expire(db,r,[row],time);
 if(expiredWrites)row=await first(db,`${rankedCandidates} SELECT * FROM ranked WHERE id=?`,...rankedArgs(key,time),candidateId);
 if(expired(parse(row.body_json),time)){row.body_json=JSON.stringify({...scrub(parse(row.body_json)),expired:true});row.stage='expired';}
 return candidateView(row);
}
export async function readRun(db,key,{offset=0,limit=50,sort='position',sortVersion}={}){
  if(!['position','recommendation'].includes(sort)||sortVersion!==undefined&&(typeof sortVersion!=='string'||sortVersion.length>160))fail('INVALID_INPUT','Invalid result ordering',422);
  const r=await getRun(db,key);
  offset=Math.max(0,Math.floor(Number(offset)||0));limit=Math.max(1,Math.min(50,Math.floor(Number(limit)||50)));
  const time=Date.now(),recommend=sort==='recommendation';let meta,listUpdated=false,rows;
  const fetchPage=async currentOffset=>{
    if(!recommend)return {rows:await all(db,'SELECT * FROM screening_candidates WHERE run_id=? ORDER BY position LIMIT ? OFFSET ?',key,limit,currentOffset),meta:undefined};
    return recommendationPage(db,key,time,limit,currentOffset);
  };
  ({rows,meta}=await fetchPage(offset));
  if(recommend){
    listUpdated=sortVersion!==undefined&&sortVersion!==meta.sortVersion;
    if(listUpdated&&offset>0){offset=0;({rows,meta}=await fetchPage(0));}
  }
  const expiredWrites=await expire(db,r,rows,time);
  // Refetch atomically only when cleanup persisted new CAS versions.
  let candidates=rows;
  if(expiredWrites){
    ({rows:candidates,meta}=await fetchPage(offset));
    if(recommend){
      listUpdated=sortVersion!==undefined&&sortVersion!==meta.sortVersion;
      if(listUpdated&&offset>0){offset=0;({rows:candidates,meta}=await fetchPage(0));}
    }
  }
  for(const c of candidates)if(expired(parse(c.body_json),time)){c.body_json=JSON.stringify({...scrub(parse(c.body_json)),expired:true});c.stage='expired';}
  const events=(await all(db,'SELECT * FROM screening_events WHERE run_id=? ORDER BY created_at DESC,id DESC LIMIT 100',key)).map(e=>{const {summary_json,...rest}=e;return {...rest,summary:parse(summary_json)};});
  const usage=await first(db,`SELECT SUM(json_extract(summary_json,'$.usage.prompt_tokens')) prompt_tokens,SUM(json_extract(summary_json,'$.usage.completion_tokens')) completion_tokens,SUM(json_extract(summary_json,'$.usage.total_tokens')) total_tokens,COUNT(*) model_events,COUNT(json_extract(summary_json,'$.usage.total_tokens')) known_model_events,COUNT(*)-COUNT(json_extract(summary_json,'$.usage.total_tokens')) unknown_model_events,COUNT(json_extract(summary_json,'$.usage.prompt_tokens')) prompt_tokens_known_events,COUNT(json_extract(summary_json,'$.usage.completion_tokens')) completion_tokens_known_events FROM screening_events WHERE run_id=? AND kind='model'`,key);
  return {...runView(r),candidates:candidates.map(candidateView),events,usage,total:r.input_count,offset,nextOffset:offset+candidates.length<r.input_count?offset+candidates.length:null,...(recommend?{sort, ...meta,listUpdated,dynamicOrder:true}:{})};
}
async function recoverLease(db,a,r,now){
  if(!r.lease_token||r.lease_until>now)return r;
  const [stage,candidateId]=r.lease_stage.split(':');let extra=[],recoveryCandidate=null;
  let settings=parse(r.settings_json), status=r.status, recoveryCode=r.lease_model_reserved?'MODEL_OUTCOME_UNKNOWN':'SAFE_RETRY';
  if(stage==='discover'&&settings.sourceType==='discover'){
    const d=settings.discovery;
    const active=d.attempts.find(row=>row.id===d.activeAttemptId);
    recoveryCode=active?'DISCOVERY_OUTCOME_UNKNOWN':'DISCOVERY_ACTION_REQUIRED';
    settings={...settings,discovery:{...d,resumePhase:d.phase,phase:'blocked',errorCode:recoveryCode,attempts:d.attempts.map(row=>row.id===d.activeAttemptId&&row.state==='reserved'?{...row,state:'unknown'}:row)}};
    status='paused';
  }else if(r.lease_model_reserved){
    if(stage==='plan'){settings={...settings,plan_error:'MODEL_OUTCOME_UNKNOWN'};status='paused';}
    else {const c=await first(db,'SELECT * FROM screening_candidates WHERE id=? AND run_id=?',candidateId,r.id);if(!c)fail('CONFLICT');recoveryCandidate=c;extra.push(s(db,"UPDATE screening_candidates SET stage='unknown_outcome',body_json=?,version=version+1,updated_at=? WHERE id=? AND version=?",JSON.stringify({...parse(c.body_json),failedStage:stage,errorCode:'MODEL_OUTCOME_UNKNOWN'}),stamp(),c.id,c.version));}
  }
  await atomic(db,[s(db,`UPDATE screening_runs SET lease_token=NULL,lease_until=0,lease_stage=NULL,lease_model_reserved=0,status=?,settings_json=?,version=version+1,updated_at=? WHERE id=? AND version=? AND lease_until<=? AND ${permission}${recoveryCandidate?' AND EXISTS(SELECT 1 FROM screening_candidates WHERE id=? AND run_id=screening_runs.id AND version=?)':''}`,status,JSON.stringify(settings),stamp(),r.id,r.version,now,a.id,...(recoveryCandidate?[recoveryCandidate.id,recoveryCandidate.version]:[])),eventStmt(db,a,r.id,candidateId,{kind:'lease_expired',code:recoveryCode}),...extra]);
  return getRun(db,r.id);
}
export async function claimStep(db,a,{runId,version,now=Date.now(),kind='advance',candidateId,candidateVersion}){
  let r=await getRun(db,runId);await authorized(db,a,r);
  if(r.version!==version)fail('CONFLICT');
  if(parse(r.settings_json).source_run_id&&!parse(r.settings_json).comparison_ready)fail('COMPARISON_NOT_READY');
  if(r.lease_until>now)fail('CONFLICT');
  const originalVersion=r.version,originalStage=r.lease_stage;r=await recoverLease(db,a,r,now);
  if(r.version!==originalVersion&&r.status==='paused')fail(originalStage==='discover'?(parse(r.settings_json).discovery?.errorCode??'DISCOVERY_ACTION_REQUIRED'):'MODEL_OUTCOME_UNKNOWN');
  const runSettings=parse(r.settings_json);
  if(['advance','attach'].includes(kind)&&runSettings.sourceType==='discover'&&runSettings.discovery?.phase!=='completed')fail('INVALID_STAGE');
  let candidate=null, stage, discoveryStep;
  if(kind==='plan'){if(r.status!=='needs_plan')fail('INVALID_STAGE');stage='plan';}
  else if(kind==='discover'){
    if(r.status!=='discovering'||runSettings.sourceType!=='discover')fail('INVALID_STAGE');
    const manifest=parse(r.manifest_json);
    discoveryStep=nextDiscoveryWork(runSettings,manifest,(await readScopedCreatorIdentitySnapshot(db,discoveryIdentityKeys(manifest))).rows);stage='discover';
  }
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
  return {leaseToken:token,leaseStage:encoding,run:runView(await getRun(db,runId)),candidate:candidate?candidateView(candidate):null,...(discoveryStep?{discoveryStep}:{})};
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
  if(!candidateId&&parse(r.settings_json).sourceType==='discover')fail('INVALID_CHANGE','Use the dedicated discovery checkpoint');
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
  const discoverySettings=parse(r.settings_json);
  if(discoverySettings.sourceType==='discover'&&(change.settings!==undefined||change.rubric!==undefined||change.status==='running'&&discoverySettings.discovery.phase!=='completed'||change.status==='discovering'))fail('INVALID_CHANGE','Use dedicated discovery actions');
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
 AND (COALESCE(json_extract(settings_json,'$.sourceType'),'manual')<>'discover' OR ${SCOPED_CREATOR_IDENTITY_SQL}=?)
 ${linkId?'AND EXISTS(SELECT 1 FROM crm_links WHERE id=? AND creator_id=? AND project_id=screening_runs.project_id AND archived_at IS NULL)':''}`,
 runId,leaseToken,Date.now(),a.id,'attach:'+candidateId,candidateId,candidateVersion,...(creatorId?[creatorId,creatorVersion]:[]),ctx.identityKeysJson??'[]',ctx.identitySnapshot??null,...(linkId?[linkId,creatorId]:[]));
}
export function guardedAttachmentDb(db,a,ctx) {
 // Not exposed to request input; the controller owns and advances this context.
 if(!ctx.leaseToken||!ctx.candidateId||!Number.isInteger(ctx.candidateVersion))fail('CONFLICT');
 return {prepare:sql=>db.prepare(sql),async batch(statements) {
  const results=await atomic(db,[attachmentGuard(db,a,ctx),eventStmt(db,a,ctx.runId,ctx.candidateId,{kind:'attach_write_guard'}),...statements]);
  if(ctx.identitySnapshot!==undefined){
    const snapshot=await readScopedCreatorIdentitySnapshot(db,ctx.identityKeys||[]);
    assertContactableMatches(snapshot,ctx.identityBody,ctx.creatorId);
    ctx.identitySnapshot=snapshot.json;
  }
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
export async function createComparison(db,a,{source_run_id,request_id,evaluation_variant,candidate_ids,model_name,credentialBindings}) {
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
 const comparisonSettings={evaluation_variant,model_name,requested_model:model_name,prompt_version:settings.prompt_version||'screening-v1',rubric_confirmed:false,comparison_ready:false,source_run_id:source.id,source_version:source.version,source_criteria_version:source.rubric_version,source_candidate_ids:copies.map(c=>c.id),snapshot_ids:copies.map(c=>c.snapshot.id),inherited_rubric:parse(source.rubric_json),...(credentialBindings?{credentialBindings}:{})};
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
