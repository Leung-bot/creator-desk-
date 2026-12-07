import { attachCandidate } from './attach.mjs';
import { logOperationalError } from '../error-log.mjs';
import { CONTRACT_LIMITS, ERROR_CODES, POLICY, SEARCH_LANGUAGE_CODES, SEARCH_REGION_CODES, ScreeningError, Rubric, DiscoveryPlan, DiscoveryTargetCount, SearchPlan, SearchQuery, ResearchResult, AnalystResult, ReviewResult } from './contracts.mjs';
import * as store from './store.mjs';
import { createYouTube } from './youtube.mjs';
import { createModel } from './model.mjs';
import { executeRole, recentUploadsTool, buildRoleInput } from './agents.mjs';
import { makeEvidence, assertCitations } from './facts.mjs';
import { nextStage, afterReview, afterFailure, clearFailureState } from './workflow.mjs';
import { createDemo, DEMO_MODEL, DEMO_BRIEF, DEMO_INPUT } from './demo.mjs';
import { IntegrationError } from '../integrations/contracts.mjs';
import { DISCOVERY_PROMPT_VERSION, PROMPT_VERSION } from './prompts.mjs';
import { assertFreshDiscovery, canonicalJson, mergeRecall, publicFilterResults } from './discovery.mjs';
import { assertAssessmentCriteria, evaluateHardFilters, roleCriteria } from './criteria.mjs';
const fail=(code,message,status=409)=>{throw new ScreeningError(code,message,status);};
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const all=async(db,sql,...args)=>(await db.prepare(sql).bind(...args).all()).results;
const messages={BATCH_BUDGET:'本批调用预算已用尽，请人工处理。',CANDIDATE_BUDGET:'当前频道调用预算已用尽，请人工处理。',INVALID_CHANGE:'当前状态不支持此修改。',FORBIDDEN:'当前账号没有操作权限。',NOT_FOUND:'筛选记录不存在。',CONFLICT:'记录已更新，请刷新后重试。',INVALID_STAGE:'当前状态不支持此操作。',IDEMPOTENCY_CONFLICT:'请求编号已用于其他内容。',RUBRIC_CONFIRMED:'标准已确认，请新建筛选以修改。',MODEL_OUTCOME_UNKNOWN:'上次模型结果未知，重试前请明确确认。',PLANNER_LIMIT:'规划调用已达上限，请手动填写标准。',EVIDENCE_EXPIRED:'资料已过期，请新建筛选。'};
Object.assign(messages,{SEARCH_BUDGET:'本任务搜索预算不足，请选择剩余搜索词或采用已核验结果。',DISCOVERY_ACTION_REQUIRED:'请先决定如何处理未完成的召回。',DISCOVERY_OUTCOME_UNKNOWN:'上次搜索结果未知，重试需要明确确认并占用新的搜索次数。',DISCOVERY_INVALID_RESULT:'召回资料未通过校验，请核对后重试。',CRM_IDENTITY_LIMIT:'团队身份资料超出本次核对范围，请联系管理员处理。',CRM_IDENTITY_UNAVAILABLE:'暂时无法核对团队档案，请刷新后重试。'});
function checkedRubric(value){const parsed=Rubric.safeParse(value);if(!parsed.success)fail('INVALID_INPUT','请填写完整的筛选标准。',422);const result={...parsed.data,product:parsed.data.product.trim(),content_goal:parsed.data.content_goal.trim()};if(!result.product||!result.content_goal)fail('INVALID_INPUT','产品和内容目标不能为空。',422);return result;}
const configured=value=>typeof value==='string'&&value.trim().length>0;
function config(runtime){if(!configured(runtime.youtubeKey)||!configured(runtime.modelKey)||!configured(runtime.modelName))fail('CONFIG_REQUIRED','请先配置 YouTube 和模型服务。',503);}
function modelProvenance(reported,run,runtime){
 if(run.mode==='demo')return {model:DEMO_MODEL};
 const safe=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value)&&![runtime.modelKey,runtime.youtubeKey].some(secret=>typeof secret==='string'&&secret.trim().length>0&&value.includes(secret.trim()));
 return safe(reported)?{model:reported}:{model:safe(run.settings.model_name)?run.settings.model_name:'unavailable',reason:'reported_model_unavailable'};
}
const roles={plan:'planner',research:'researcher',analyze:'analyst',review:'reviewer'};
const auditText=value=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/gu,' ').trim().slice(0,300):undefined;
const stable=canonicalJson;
const terminal=['human','attached','duplicate','failed','invalid','expired'];
const discoverySettings=['rubric_confirmed','evaluation_variant','model_name','requested_model','prompt_version','discovery_prompt_version','plan_error'];
const discoveryCodes=new Set(Object.values(ERROR_CODES));
const safeId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(value);
function publicCandidate(candidate){
 const d=candidate.body?.discovery;if(!d)return candidate;
 const origins=(Array.isArray(d.origins)?d.origins:[]).slice(0,POLICY.maxSearchCalls).filter(row=>row&&safeId(row.queryId)&&safeId(row.attemptId)&&/^[A-Za-z0-9_-]{11}$/.test(row.matchedVideoId)&&typeof row.publishedAt==='string'&&Number.isFinite(Date.parse(row.publishedAt))).map(row=>({queryId:row.queryId,matchedVideoId:row.matchedVideoId,publishedAt:row.publishedAt,videoUrl:`https://www.youtube.com/watch?v=${row.matchedVideoId}`}));
 const ids=value=>Array.isArray(value)?value.filter(safeId).slice(0,POLICY.maxDiscoverCandidates):[];
 return {...candidate,body:{...candidate.body,discovery:{origins,crm:{alreadyInCrm:d.crm?.alreadyInCrm===true,identityUnresolved:d.crm?.identityUnresolved!==false,creatorIds:ids(d.crm?.creatorIds),conflictingIds:ids(d.crm?.conflictingIds)}}}};
}
function publicDiscovery(run){
 const d=run.settings.discovery??{},m={searches:[],summaries:[],hydratedIds:[],...run.manifest.discovery},attempts=d.attempts??[];
 const completed=attempts.filter(row=>row.state==='completed').length,remaining=POLICY.maxSearchCalls-attempts.length;
 const active=attempts.find(row=>row.id===d.activeAttemptId),plan=SearchPlan.safeParse(run.settings.searchPlan);
 const queries=(d.queries??[]).map(row=>({row,spec:SearchQuery.safeParse(row.spec)})).filter(({spec})=>spec.success).map(({row,spec})=>({id:row.id,revision:row.revision,status:row.status,spec:spec.data}));
 const recalled=mergeRecall(m.searches),number=key=>Number.isFinite(m.statistics?.[key])?m.statistics[key]:null;
 const pendingQueries=queries.filter(row=>row.status==='pending').length;
 const dataExpired=d.phase!=='completed'&&m.searches.some(row=>!Number.isFinite(Date.parse(row.fetchedAt))||Date.parse(row.fetchedAt)+POLICY.evidenceTtlMs<=Date.now());
 const nextStep=dataExpired?'new_task':run.status==='needs_plan'?'plan':run.status==='needs_confirmation'?(d.phase==='empty'?(remaining?'revise_searches':'new_task'):'confirm_discovery'):run.status==='paused'?(d.phase==='completed'?'resolve_candidates':run.settings.rubric_confirmed?'resolve_discovery':'confirm_or_resume_plan'):run.status==='discovering'?(d.phase==='search'?'search':d.phase==='hydrate'?'hydrate':d.phase==='prefilter'?'prefilter':'enqueue'):run.status==='running'?'screen_candidates':run.status==='batch_complete'&&run.active_until<run.input_count?'next_batch':'review_results';
 const resolutions=[];
 if(!dataExpired&&run.status==='paused'&&run.settings.rubric_confirmed&&d.phase!=='completed'){
  if(active){if(remaining)resolutions.push('retry');resolutions.push('skip');}else resolutions.push('resume');
  resolutions.push('finish_searches','partial');
 }
 return {phase:d.phase,targetCount:run.settings.targetCount,planRevision:d.revision,searchPlan:plan.success?plan.data:null,queries,
  searchCalls:{limit:POLICY.maxSearchCalls,reserved:attempts.length,completed,failed:attempts.filter(row=>row.state==='failed').length,unknown:attempts.filter(row=>row.state==='unknown').length+(active?.state==='reserved'&&run.lease_until<=Date.now()?1:0),remaining},
  progress:{pendingQueries,hydratedChannels:m.summaries.length,checkedChannels:m.hydratedIds.length,unverifiedChannels:recalled.length-m.hydratedIds.length},
  statistics:{returnedVideos:m.searches.reduce((n,row)=>n+row.returnedVideos,0),uniqueChannels:recalled.length,eligibleChannels:number('eligibleChannels'),admitted:run.input_count,skippedDoNotContact:number('skippedDoNotContact'),unverified:number('unverified'),beyondTarget:number('beyondTarget'),notBackfilled:number('notBackfilled')},
  filtering:publicFilterResults(run.settings,run.manifest),
  errorCode:dataExpired?'EVIDENCE_EXPIRED':discoveryCodes.has(d.errorCode)?d.errorCode:null,nextStep,dataExpired,
  recovery:{resolutions,requiresUnknownConfirmation:active?.state==='unknown'||active?.state==='reserved',requiresQuerySelection:pendingQueries>remaining},
  partial:queries.some(row=>row.status==='skipped')||m.hydratedIds.length<recalled.length,
  limits:{maxCandidates:POLICY.maxDiscoverCandidates,batchSize:POLICY.batchSize},
  searchContext:'检索地区和语言是搜索提示，不代表达人国籍、口播语言或受众分布。'};
}
async function counts(db,id,active){const rows=await all(db,"SELECT stage,count(*) count FROM screening_candidates WHERE run_id=? AND position<? GROUP BY stage",id,active);return Object.fromEntries(rows.map(r=>[r.stage,r.count]));}
async function publicRun(db,id,input={}){
 const run=await store.readRun(db,id,{offset:input.offset,limit:input.limit,sort:input.sort,sortVersion:input.sort_version});
 const {manifest,lease_token,lease_model_reserved,lease_stage,...safe}=run;
 safe.sourceType=run.settings.sourceType??'manual';
 safe.candidates=run.candidates.map(publicCandidate);
 if(safe.sourceType==='discover'){
  safe.settings=Object.fromEntries(discoverySettings.filter(key=>Object.hasOwn(run.settings,key)).map(key=>[key,run.settings[key]]));
  safe.discovery=publicDiscovery(run);
 }
 const [totals,active]=await Promise.all([counts(db,id,run.input_count),counts(db,id,run.active_until)]);
 const verdicts=await all(db,"SELECT json_extract(body_json,'$.assessment.verdict') verdict,count(*) count FROM screening_candidates WHERE run_id=? AND json_extract(body_json,'$.assessment.verdict') IS NOT NULL GROUP BY verdict",id);
 const missing=Math.max(0,run.reserved_calls-run.usage.model_events);
 safe.usage={...run.usage,unknown_model_events:run.usage.unknown_model_events+missing,unreturned_calls:missing,complete:run.usage.unknown_model_events+missing===0};
 safe.counts={...totals,unprocessed:Math.max(0,run.input_count-run.active_until),verdicts:Object.fromEntries(verdicts.map(v=>[v.verdict,v.count]))};safe.activeCounts=active;
 safe.hasActiveStep=run.lease_until>Date.now();safe.simulatedCalls=run.mode==='demo';
 if(input.candidate_id){safe.candidate=publicCandidate(await store.readCandidate(db,id,input.candidate_id));safe.candidateEvents=(await all(db,'SELECT * FROM screening_events WHERE run_id=? AND candidate_id=? ORDER BY created_at DESC,id DESC LIMIT 100',id,input.candidate_id)).map(({summary_json,...e})=>({...e,summary:JSON.parse(summary_json)}));}
 return safe;
}
export async function operateScreening({db,actor,action,input={},runtime={},crm}){
 const normalizedAction=typeof action==='string'?action.replace(/^screening\./,''):'';
 const trace={stage:undefined,runId:undefined};
 try{return await perform({db,actor,action:normalizedAction,input,runtime,crm,trace});}
 catch(e){
  if(e instanceof IntegrationError)throw e;
  if(e instanceof ScreeningError){if(messages[e.code])e.message=messages[e.code];throw e;}
  logOperationalError({scope:'screening',action:normalizedAction||undefined,stage:trace.stage,requestId:trace.runId,status:500,errorCode:ERROR_CODES.SCREENING_FAILED},e);
  throw new ScreeningError(ERROR_CODES.SCREENING_FAILED,'暂时无法完成筛选，请稍后重试。',500);
 }
}
async function perform({db,actor,action,input:v,runtime,crm,trace}){
 if(!v||typeof v!=='object'||Array.isArray(v))fail('INVALID_INPUT','请求数据格式不正确。',422);
 const member=await first(db,'SELECT * FROM crm_members WHERE id=? AND active=1',actor?.id||'');if(!member)fail('FORBIDDEN',messages.FORBIDDEN,403);
 const read=['status','list','get'].includes(action);
 let run;
 if(!read&&member.role==='viewer')fail('FORBIDDEN',messages.FORBIDDEN,403);
 if(action==='status'){
  const connectionStatus=runtime.getConnectionStatus?await runtime.getConnectionStatus():{youtubeConfigured:configured(runtime.youtubeKey),modelConfigured:configured(runtime.modelKey)&&configured(runtime.modelName),modelName:runtime.modelName||''};
  return {...connectionStatus,batchSize:POLICY.batchSize,discovery:{promptVersion:DISCOVERY_PROMPT_VERSION,maxSearchCalls:POLICY.maxSearchCalls,maxCandidates:POLICY.maxDiscoverCandidates,defaultTargetCount:POLICY.defaultDiscoverTarget,queryLimits:{maxChars:CONTRACT_LIMITS.searchQueryChars,minDays:CONTRACT_LIMITS.searchMinDays,maxDays:CONTRACT_LIMITS.searchMaxDays,defaultDays:CONTRACT_LIMITS.searchDefaultDays},languageCodes:SEARCH_LANGUAGE_CODES,regionCodes:SEARCH_REGION_CODES}};
 }
 if(action==='list'){
  if(!await first(db,'SELECT id FROM crm_projects WHERE id=?',v.project_id||''))fail('NOT_FOUND',messages.NOT_FOUND,404);
  return {items:await all(db,'SELECT id,project_id,owner_id,mode,status,brief,input_count,active_until,version,reserved_calls,planner_calls,created_at,updated_at FROM screening_runs WHERE project_id=? ORDER BY created_at DESC LIMIT 50',v.project_id)};
 }
 if(action==='compare'){
  if(member.role!=='admin')fail('FORBIDDEN',messages.FORBIDDEN,403);
  const replay=await first(db,'SELECT manifest_json FROM screening_runs WHERE owner_id=? AND request_id=?',member.id,v.request_id||'');
  const original=replay?JSON.parse(replay.manifest_json).request.settings:null;
  if(runtime.resolveActorCredentials&&!original)runtime={...runtime,...await runtime.resolveActorCredentials(['youtube','deepseek'])};
  if(!original||!runtime.resolveActorCredentials)config(runtime);
  const source=await first(db,'SELECT settings_json FROM screening_runs WHERE id=?',v.source_run_id||'');
  if(source&&JSON.parse(source.settings_json).rubric_confirmed&&JSON.parse(source.settings_json).prompt_version!==PROMPT_VERSION)fail('EVALUATION_PROMPT_MISMATCH','提示词版本已更新，请使用当前版本的新任务进行对照。');
  const bindingSettings=original??{model_name:runtime.modelName,credentialBindings:runtime.credentialBindings};
  const created=await store.createComparison(db,member,{source_run_id:v.source_run_id,request_id:v.request_id,evaluation_variant:v.evaluation_variant,candidate_ids:v.candidate_ids,model_name:bindingSettings.model_name,...(bindingSettings.credentialBindings?{credentialBindings:bindingSettings.credentialBindings}:{})});
  return publicRun(db,created.id,v);
 }
 if(action==='create'){
  const sourceType=v.sourceType===undefined?'manual':v.sourceType;
  if(!['manual','discover'].includes(sourceType))fail('INVALID_INPUT','找人来源无效。',422);
  if(sourceType==='discover'&&(Object.keys(v).some(key=>!['project_id','request_id','mode','sourceType','brief_override','targetCount','input_text','evaluation_variant'].includes(key))||v.input_text!==undefined&&(typeof v.input_text!=='string'||v.input_text.trim())||!DiscoveryTargetCount.safeParse(v.targetCount).success))fail('INVALID_INPUT','主动找人只需项目、Brief 和深筛人数上限。',422);
  const project=await first(db,'SELECT * FROM crm_projects WHERE id=?',v.project_id||'');if(!project||(member.role!=='admin'&&project.owner_id!==member.id))fail('FORBIDDEN',messages.FORBIDDEN,403);
  const variant=v.evaluation_variant??'multi';if(!['single','multi'].includes(variant))fail('INVALID_INPUT','筛选变体无效。',422);if(variant==='single'&&member.role!=='admin')fail('FORBIDDEN',messages.FORBIDDEN,403);
  const mode=v.mode??'live';if(mode==='demo'&&variant==='single')fail('INVALID_INPUT','演示仅支持固定多角色脚本。',422);if(!['live','demo'].includes(mode))fail('INVALID_INPUT','筛选模式无效。',422);
  if(sourceType==='discover'&&(mode!=='live'||variant!=='multi'))fail('INVALID_INPUT','主动找人只支持真实模式的多角色流程。',422);
  const old=await first(db,'SELECT manifest_json,brief FROM screening_runs WHERE owner_id=? AND request_id=?',member.id,v.request_id||'');
  const brief=mode==='demo'?DEMO_BRIEF:v.brief_override===undefined?(old?.brief??project.brief):v.brief_override;if(typeof brief!=='string'||!brief.trim()||brief.trim().length>5000)fail('INVALID_INPUT','请先填写产品和希望获得的内容',422);
  if(mode==='live'){
   if(runtime.resolveActorCredentials&&!old)runtime={...runtime,...await runtime.resolveActorCredentials(['youtube','deepseek'])};
   if(!old||!runtime.resolveActorCredentials)config(runtime);
  }
  // Stable server settings across credential/model rotations for repeated request IDs.
  const settings=old?JSON.parse(old.manifest_json).request.settings:{rubric_confirmed:false,evaluation_variant:variant,snapshot_ids:[],requested_model:mode==='demo'?DEMO_MODEL:runtime.modelName,model_name:mode==='demo'?DEMO_MODEL:runtime.modelName,prompt_version:PROMPT_VERSION,...(mode==='live'&&runtime.credentialBindings?{credentialBindings:runtime.credentialBindings}:{}),...(sourceType==='discover'?{discovery_prompt_version:DISCOVERY_PROMPT_VERSION}:{})};
  if(old&&(settings.evaluation_variant??'multi')!==variant)fail('IDEMPOTENCY_CONFLICT',messages.IDEMPOTENCY_CONFLICT);
  const created=await store.createRun(db,member,{project_id:v.project_id,request_id:v.request_id,input_text:mode==='demo'?DEMO_INPUT:v.input_text,brief_override:mode==='demo'?DEMO_BRIEF:v.brief_override,mode,settings,sourceType,...(sourceType==='discover'?{targetCount:v.targetCount}:{})});
  return publicRun(db,created.id,v);
 }
 const raw=await first(db,'SELECT * FROM screening_runs WHERE id=?',v.run_id||'');if(!raw)fail('NOT_FOUND',messages.NOT_FOUND,404);
 trace.runId=raw.id;
 if(!read){const project=await first(db,'SELECT owner_id FROM crm_projects WHERE id=?',raw.project_id);if(member.role!=='admin'&&(raw.owner_id!==member.id||project?.owner_id!==member.id))fail('FORBIDDEN',messages.FORBIDDEN,403);}
 if(action==='get')return publicRun(db,raw.id,v);
 run={...raw,settings:JSON.parse(raw.settings_json),rubric:raw.rubric_json?JSON.parse(raw.rubric_json):null};
 if(!read&&(run.settings.evaluation_variant==='single'||run.settings.source_run_id)&&member.role!=='admin')fail('FORBIDDEN',messages.FORBIDDEN,403);
 if(action==='attach'){trace.stage='attach';return attachCandidate({db,actor:member,run,input:v,crm});}
 const params={runId:run.id,version:v.version};
 const mutate=change=>store.mutateRun(db,member,{...params,change});
 const result=()=>publicRun(db,run.id,v);
 const discover=run.settings.sourceType==='discover';
 if(discover&&run.settings.discovery.phase!=='completed'&&['confirm_discovery','resolve_discovery','resume'].includes(action))assertFreshDiscovery(JSON.parse(run.manifest_json));
 if(action==='confirm_discovery'){
  if(!discover)fail('INVALID_STAGE',messages.INVALID_STAGE);
  if(Object.keys(v).some(key=>!['run_id','version','rubric','searchPlan'].includes(key)))fail('INVALID_INPUT','请只提交筛选标准和搜索方案。',422);
  const plan=DiscoveryPlan.safeParse({rubric:v.rubric,searchPlan:v.searchPlan});if(!plan.success)fail('INVALID_INPUT','请填写完整的筛选标准和有效搜索方案。',422);
  await store.confirmDiscovery(db,member,{...params,...plan.data});return result();
 }
 if(action==='resolve_discovery'){
  if(!discover)fail('INVALID_STAGE',messages.INVALID_STAGE);
  if(Object.keys(v).some(key=>!['run_id','version','resolution','query_ids','confirm_unknown'].includes(key)))fail('INVALID_INPUT','恢复选项无效。',422);
  await store.resolveDiscovery(db,member,{...params,action:v.resolution,queryIds:v.query_ids,confirmUnknown:v.confirm_unknown});return result();
 }
 if(action==='confirm_brief'){
  if(discover)fail('INVALID_STAGE','请同时确认筛选标准与搜索方案。');
  // Preserve exact confirmed snapshots, including legacy whitespace, without rewriting them.
  if(run.settings.rubric_confirmed&&stable(v.rubric)===stable(run.rubric)){
   if(run.settings.source_run_id){
    if(!run.settings.comparison_ready)fail('COMPARISON_NOT_READY','对比初始化尚未完成。');
    if(stable(run.rubric)!==stable(run.settings.inherited_rubric))fail('COMPARISON_CRITERIA_MISMATCH','对比必须使用来源任务的相同标准。');
   }
   return result();
  }
  const rubric=checkedRubric(v.rubric);
  if(run.settings.source_run_id){
   if(!run.settings.comparison_ready)fail('COMPARISON_NOT_READY','对比初始化尚未完成。');
   if(stable(rubric)!==stable(run.settings.inherited_rubric))fail('COMPARISON_CRITERIA_MISMATCH','对比必须使用来源任务的相同标准。');
  }
  if(run.settings.rubric_confirmed){if(stable(run.rubric)===stable(rubric))return result();fail('RUBRIC_CONFIRMED',messages.RUBRIC_CONFIRMED);}
  await mutate({rubric,settings:{...run.settings,rubric_confirmed:true},status:'running'});return result();
 }
 if(action==='pause'){await mutate({status:'paused'});return result();}
 if(action==='resume'){if(run.status!=='paused')fail('INVALID_STAGE',messages.INVALID_STAGE);if(run.settings.source_run_id&&!run.settings.comparison_ready)fail('COMPARISON_NOT_READY','对比初始化尚未完成，请使用相同来源、选择、变体和 request_id 重试 screening.compare。');if(discover&&run.settings.rubric_confirmed&&run.settings.discovery.phase!=='completed')await store.resolveDiscovery(db,member,{...params,action:'resume'});else await mutate({status:run.settings.rubric_confirmed?'running':run.rubric?'needs_confirmation':'needs_plan'});return result();}
 if(action==='next_batch'){
  const active=await counts(db,run.id,run.active_until);
  if(run.status!=='batch_complete'||Object.keys(active).some(k=>!terminal.includes(k))||run.active_until>=run.input_count)fail('INVALID_STAGE',messages.INVALID_STAGE);
  await mutate({active_until:Math.min(run.active_until+POLICY.batchSize,run.input_count),batch_calls:0,status:'running'});return result();
 }
 if(action==='retry'||action==='decide'){
  const c=await first(db,'SELECT * FROM screening_candidates WHERE id=? AND run_id=?',v.candidate_id||'',run.id);if(!c)fail('NOT_FOUND',messages.NOT_FOUND,404);const body=JSON.parse(c.body_json);
  let stage=c.stage;
  if(action==='retry'){
   if(!['failed','unknown_outcome'].includes(stage)||body.retryable===false||!['collect','research','analyze','review'].includes(body.failedStage))fail('INVALID_STAGE',messages.INVALID_STAGE);
   if(stage==='unknown_outcome'&&v.confirm_unknown!==true)fail('MODEL_OUTCOME_UNKNOWN',messages.MODEL_OUTCOME_UNKNOWN);
   stage=body.failedStage;delete body.error;delete body.errorCode;delete body.requiresConfirmation;
  }else{
   if(!['human','unknown_outcome'].includes(stage)||!['hold','reject'].includes(v.decision)||typeof v.note!=='string'||!v.note.trim()||v.note.length>2000)fail('INVALID_INPUT','请填写人工决定和说明。',422);
   body.humanDecision={action:v.decision,note:v.note.trim(),actor_id:member.id,at:new Date().toISOString()};if(stage==='unknown_outcome')body.stopReason='人工处理未知结果；未恢复模型输出。';stage='human';
  }
  await store.mutateCandidate(db,member,{...params,candidateId:c.id,candidateVersion:v.candidate_version,change:{body,stage},event:{kind:action,action:v.decision||action}});
  if(action==='retry'&&['complete','batch_complete'].includes(run.status))await mutate({status:'running'});
  return result();
 }
 if(['plan','advance'].includes(action)&&run.settings.source_run_id&&run.settings.prompt_version!==PROMPT_VERSION)fail('EVALUATION_PROMPT_MISMATCH','提示词版本已更新，请重新创建对照任务。');
 if(!['plan','advance'].includes(action))fail('NOT_IMPLEMENTED','接口尚未实现。',404);
 if(action==='plan'&&run.rubric)return result();
 if(action==='plan'&&run.settings.plan_error==='MODEL_OUTCOME_UNKNOWN'&&v.confirm_unknown!==true)fail('MODEL_OUTCOME_UNKNOWN',messages.MODEL_OUTCOME_UNKNOWN);
 if(action==='plan'&&run.planner_calls>=2)fail('PLANNER_LIMIT',messages.PLANNER_LIMIT);
 if(run.mode==='live'){
  if(runtime.resolveRunCredentials){
   try{runtime={...runtime,...await runtime.resolveRunCredentials(run,['youtube','deepseek'])};}
   catch(error){if(error instanceof IntegrationError&&run.status!=='paused'){try{await mutate({status:'paused'});}catch(pauseError){if(pauseError.code!=='CONFLICT')throw pauseError;}}throw error;}
   if(runtime.needsBinding){await mutate({settings:{...run.settings,credentialBindings:runtime.credentialBindings}});return result();}
  }
  config(runtime);
 }
 let lease;
 const recalling=discover&&action==='advance'&&run.settings.discovery.phase!=='completed';
 if(recalling)assertFreshDiscovery(JSON.parse(run.manifest_json));
 try{lease=await store.claimStep(db,member,{...params,kind:recalling?'discover':action});}
 catch(e){
  if(action==='advance'&&e.code==='NO_WORK'){
   const active=await counts(db,run.id,run.active_until);if(Object.keys(active).some(k=>!terminal.includes(k)))await mutate({status:'paused'});else await mutate({status:run.active_until<run.input_count?'batch_complete':'complete'});return result();
  }
  if(e.code==='EVIDENCE_EXPIRED')return result();throw e;
 }
 const bindings={runId:run.id,candidateId:lease.candidate?.id,leaseToken:lease.leaseToken};
 const started=Date.now();
 const event=e=>store.recordEvent(db,member,{...bindings,event:{...e,...(e.kind==='model'?{...modelProvenance(e.model,run,runtime),prompt_version:discover&&action==='plan'?DISCOVERY_PROMPT_VERSION:PROMPT_VERSION}:{}),...(run.mode==='demo'?{summary:'脚本演示：模拟预留调用；未调用模型。'}:{})}});
 const reserve=()=>store.reserveCall(db,member,bindings);
 const {youtube,model}=run.mode==='demo'?createDemo():{youtube:createYouTube({apiKey:runtime.youtubeKey,fetcher:runtime.fetcher}),model:createModel({apiKey:runtime.modelKey,model:run.settings.model_name,fetcher:runtime.fetcher,diagnose:runtime.diagnose})};
 if(recalling){
  const work=lease.discoveryStep;
  trace.stage=`discover:${work.type}`;
  if(work.type==='enqueue'){
   await store.freezeDiscoveryCandidates(db,member,bindings);
   await store.materializeDiscovery(db,member,bindings);
  }else{
   const reserved=work.type==='search'?await store.reserveSearch(db,member,{...bindings,queryId:work.queryId}):null;
   let output;
   // Provider failures and checkpoint failures differ: a failed checkpoint keeps
   // its reservation/lease for conservative recovery, never an automatic replay.
   const precheckChannel=async()=>{
    const summary=(lease.run?.manifest?.discovery?.summaries||[]).find(row=>row.id===work.channelId);
    if(summary&&summary.uploadsId!==undefined){
     const videos=await youtube.uploads({id:work.channelId,uploadsId:summary.uploadsId},POLICY.initialVideos);
     const gate=evaluateHardFilters(run.settings.hardFilters,summary,videos);
     if(gate.status!=='pass')return {channel:{id:work.channelId,title:'',handle:summary.handle||'',description:'',descriptionTruncated:false,declaredCountry:summary.declaredCountry??null,subscribers:summary.subscribers??null,uploadsId:summary.uploadsId},videos,fetchedAt:new Date().toISOString()};
     const channel=await youtube.resolve({kind:'channel',value:work.channelId});
     return {channel,videos,fetchedAt:new Date().toISOString()};
    }
    return youtube.read({kind:'channel',value:work.channelId},POLICY.initialVideos);
   };
   try{output=work.type==='search'?await youtube.searchChannels(reserved.query):work.type==='precheck'?await precheckChannel():await youtube.getChannelsSummary(work.channelIds);}
   catch(error){
    if(error instanceof IntegrationError){await store.failDiscovery(db,member,{...bindings,errorCode:ERROR_CODES.CONNECTION_CHANGED});throw error;}
    if(work.type==='precheck'&&error?.code===ERROR_CODES.CHANNEL_NOT_FOUND){await store.finishPrecheck(db,member,{...bindings,channelId:work.channelId,snapshot:{channel:{id:work.channelId},videos:[],fetchedAt:new Date().toISOString()}});return result();}
    if(!(error instanceof ScreeningError))logOperationalError({scope:'screening',action,stage:trace.stage,requestId:run.id,status:502,errorCode:ERROR_CODES.YOUTUBE_UNAVAILABLE},error);
    await store.failDiscovery(db,member,{...bindings,errorCode:error instanceof ScreeningError?error.code:ERROR_CODES.YOUTUBE_UNAVAILABLE});return result();
   }
   if(reserved)await store.finishSearch(db,member,{...bindings,attemptId:reserved.attemptId,result:output});
   else if(work.type==='precheck')await store.finishPrecheck(db,member,{...bindings,channelId:work.channelId,snapshot:output});
   else await store.finishChannelSummaries(db,member,{...bindings,channelIds:work.channelIds,summaries:output});
  }
  return result();
 }
 trace.stage=action==='plan'?'plan':lease.candidate?.stage;
 const working=lease.candidate?{...lease.candidate,body:{...lease.candidate.body}}:null;
 const finish=(next,e)=>store.finishStep(db,member,{...bindings,next,event:{...e,...(run.mode==='demo'?{summary:'Scripted demo; no model called. '+(e.summary||'')}:{}),duration_ms:Date.now()-started}});
 try{
  if(action==='plan'){
   const planned=await executeRole({role:'planner',input:{brief:run.brief},schema:discover?DiscoveryPlan:Rubric,plannerVariant:discover?'discover':'manual',model,reserve,event});
   if(discover)await store.finishDiscoveryPlan(db,member,{...bindings,plan:planned});
   else await finish({rubric:checkedRubric(planned),settings:{...run.settings,plan_error:null},status:'needs_confirmation'},{kind:'step',stage:'plan',role:'planner',action:'needs_confirmation',summary:'Suggested criteria await human confirmation.'});
  }else{
   const c=lease.candidate;let next=working;const body=next.body,stepEvent={kind:'step',stage:c.stage,role:roles[c.stage],action:c.stage};
   if(c.stage==='collect'){
    const snapshot=run.settings.source_run_id||body.prefiltered?body.initialSnapshot:await youtube.read(body.ref,POLICY.initialVideos);Object.assign(body,snapshot,{id:body.initialSnapshot?.id??body.id??crypto.randomUUID(),evidence:makeEvidence(snapshot.channel,snapshot.videos),expiresAt:run.settings.source_run_id||body.prefiltered?snapshot.expiresAt:new Date(Date.now()+POLICY.evidenceTtlMs).toISOString(),rubricVersion:run.rubric_version});
    body.initialSnapshot??={id:body.id,channel:body.channel,videos:body.videos,evidence:body.evidence,fetchedAt:body.fetchedAt,expiresAt:body.expiresAt};next.channel_id=body.channel.id;next.stage=run.settings.evaluation_variant==='single'?'analyze':nextStage(c.stage);
   }else{
    const schemas={research:ResearchResult,analyze:AnalystResult,review:ReviewResult};
    const tools=c.stage==='research'?{recent_uploads:recentUploadsTool({youtube,channel:body.channel,onEvidence:async videos=>{body.videos=videos;body.evidence=makeEvidence(body.channel,videos,body.initialSnapshot?.videos || videos);}})}:{};
    const output=await executeRole({role:roles[c.stage],input:buildRoleInput(run,next),schema:schemas[c.stage],model,reserve,event,tools});
    if(c.stage==='analyze')assertAssessmentCriteria(output,roleCriteria(run,next.body));
    if(c.stage!=='research')assertCitations(output.evidence,body.evidence.docs);
    Object.assign(stepEvent,{action:output.action??output.verdict??'research',reason:auditText(output.reason),summary:output.requests?auditText(output.requests.join('; ')):undefined});
    if(c.stage==='review')next=afterReview(next,output);else{body[c.stage==='research'?'research':'assessment']=output;next.stage=run.settings.evaluation_variant==='single'&&c.stage==='analyze'?'human':nextStage(c.stage);}
   }
   next.body=clearFailureState(next.body);
   await finish(next,{...stepEvent,count:next.body.videos?.length??0});
  }
 }catch(error){
  if(error instanceof IntegrationError){
   if(action==='plan'&&discover)await store.finishDiscoveryPlan(db,member,{...bindings,errorCode:ERROR_CODES.CONNECTION_CHANGED});
   else if(action==='plan')await finish({settings:{...run.settings,plan_error:ERROR_CODES.CONNECTION_CHANGED},status:'paused'},{kind:'step_error',stage:'plan',code:ERROR_CODES.CONNECTION_CHANGED});
   else await finish({...working,status:'paused'},{kind:'step_error',stage:lease.candidate.stage,code:ERROR_CODES.CONNECTION_CHANGED});
   throw error;
  }
  if(!(error instanceof ScreeningError))logOperationalError({scope:'screening',action,stage:trace.stage,requestId:run.id,status:502,errorCode:ERROR_CODES.SCREENING_FAILED},error);
  const safe=error instanceof ScreeningError?error:new ScreeningError(ERROR_CODES.SCREENING_FAILED,'本步骤未完成，请稍后重试。',502);
  if(messages[safe.code])safe.message=messages[safe.code];
  if(action==='plan'&&discover)await store.finishDiscoveryPlan(db,member,{...bindings,errorCode:safe.code});
  else if(action==='plan')await finish({settings:{...run.settings,plan_error:safe.code},status:safe.code==='MODEL_OUTCOME_UNKNOWN'||safe.code==='MODEL_RATE_LIMIT'?'paused':'needs_plan'},{kind:'step_error',stage:'plan',role:'planner',action:'failed',code:safe.code});
  else{const failure=afterFailure({...working,stage:lease.candidate.stage},safe);failure.candidate.body.retryable=failure.retryable;failure.candidate.body.requiresConfirmation=failure.requiresConfirmation;await finish({...failure.candidate,...(failure.pause?{status:'paused'}:{})},{kind:'step_error',stage:lease.candidate.stage,role:roles[lease.candidate.stage],action:failure.candidate.stage,code:safe.code});}
 }
 return result();
}
