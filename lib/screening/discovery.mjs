import { z } from 'zod';
import { POLICY, ScreeningError } from './contracts.mjs';
import { matchCreatorIdentities } from './creator-identity.mjs';
import { evaluateHardFilters } from './criteria.mjs';

export const canonicalJson=value=>JSON.stringify(value,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
export const channelId=z.string().regex(/^UC[A-Za-z0-9_-]{22}$/);
const recall=z.object({channelId,matchedVideoId:z.string().regex(/^[A-Za-z0-9_-]{11}$/),publishedAt:z.string().datetime({offset:true})});
const resultSchema=z.object({items:z.array(recall).max(POLICY.youtubeListLimit),returnedVideos:z.number().int().min(0).max(POLICY.youtubeListLimit)}).refine(value=>value.returnedVideos>=value.items.length);
const summarySchema=z.array(z.object({id:channelId,handle:z.string().max(161).default(''),declaredCountry:z.string().max(2).nullable().default(null),subscribers:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().default(null)})).max(POLICY.youtubeListLimit);
const invalid=()=>{throw new ScreeningError('DISCOVERY_INVALID_RESULT','召回资料结构无效，请核对后重试。',502);};
export function assertFreshDiscovery(manifest,now=Date.now()) {
  if(manifest.discovery.searches.some(row=>!Number.isFinite(Date.parse(row.fetchedAt))||Date.parse(row.fetchedAt)+POLICY.evidenceTtlMs<=now)) {
    throw new ScreeningError('EVIDENCE_EXPIRED','召回资料已过期，请新建任务重新获取资料。',409);
  }
}
export function safeSearchResult(value) {
  const parsed=resultSchema.safeParse(value);if(!parsed.success)invalid();
  const seen=new Set();return {...parsed.data,items:parsed.data.items.filter(row=>{if(seen.has(row.channelId))return false;seen.add(row.channelId);return true;})};
}
export function safeSummaries(value,requested) {
  const parsed=summarySchema.safeParse(value);if(!parsed.success)invalid();
  const ids=new Set(requested),seen=new Set();
  for(const row of parsed.data){if(!ids.has(row.id)||seen.has(row.id))invalid();seen.add(row.id);}
  return parsed.data;
}
export function mergeRecall(searches) {
  const groups=new Map();
  for(const search of searches){if(!groups.has(search.queryId))groups.set(search.queryId,[]);groups.get(search.queryId).push(...search.items.map(item=>({...item,queryId:search.queryId,attemptId:search.attemptId})));}
  const lists=[...groups.values()],merged=new Map();
  for(let rank=0;rank<Math.max(0,...lists.map(list=>list.length));rank++)for(const list of lists){
    const item=list[rank];if(!item)continue;
    if(!merged.has(item.channelId))merged.set(item.channelId,{channelId:item.channelId,origins:[]});
    const origins=merged.get(item.channelId).origins;
    if(!origins.some(origin=>origin.queryId===item.queryId))origins.push({queryId:item.queryId,attemptId:item.attemptId,matchedVideoId:item.matchedVideoId,publishedAt:item.publishedAt});
  }
  return [...merged.values()];
}
export function nextDiscoveryWork(settings,manifest,identityRows=[]) {
  const d=settings.discovery,m=manifest.discovery;
  if(!settings.rubric_confirmed||!d||d.activeAttemptId)throw new ScreeningError('INVALID_STAGE','请先确认方案或处理未完成请求。',409);
  if(d.phase==='search'){
    const query=d.queries.find(row=>row.status==='pending');
    if(!query)throw new ScreeningError('INVALID_STAGE','没有待执行搜索。',409);
    if(d.attempts.length>=POLICY.maxSearchCalls)throw new ScreeningError('SEARCH_BUDGET','本任务搜索预算已用尽。',409);
    return {type:'search',queryId:query.id,query:query.spec};
  }
  if(d.phase==='hydrate'){
    const done=new Set(m.hydratedIds),ids=mergeRecall(m.searches).map(row=>row.channelId).filter(id=>!done.has(id));
    if(ids.length)return {type:'hydrate',channelIds:ids.slice(0,POLICY.youtubeListLimit)};
    return nextPrecheck(settings,manifest,identityRows);
  }
  if(d.phase==='prefilter')return nextPrecheck(settings,manifest,identityRows);
  if(d.phase==='enqueue')return {type:'enqueue'};
  throw new ScreeningError('DISCOVERY_ACTION_REQUIRED','请先处理召回状态。',409);
}
function nextPrecheck(settings,manifest,identityRows) {
  if(settings.hardFilters?.min_average_views === undefined)return {type:'enqueue'};
  const prechecks = new Map((manifest.discovery.prechecks || []).map(row => [row.channelId,row.snapshot]));
  const rows = selectDiscoveryCandidates({...settings,hardFilters:{...settings.hardFilters,min_average_views:undefined}},manifest,identityRows).eligible;
  const passed = rows.filter(row => prechecks.has(row.channelId) && evaluateHardFilters(settings.hardFilters,prechecks.get(row.channelId).channel,prechecks.get(row.channelId).videos).status === 'pass');
  if(passed.length >= settings.targetCount)return {type:'enqueue'};
  const pending = rows.find(row => !prechecks.has(row.channelId));
  return pending ? {type:'precheck',channelId:pending.channelId} : {type:'enqueue'};
}
export function selectDiscoveryCandidates(settings,manifest,identityRows) {
  const recalled=mergeRecall(manifest.discovery.searches),summaries=new Map(manifest.discovery.summaries.map(row=>[row.id,row]));
  const prechecks=new Map((manifest.discovery.prechecks || []).map(row => [row.channelId,row.snapshot]));
  const eligible=[],skipped=[];
  for(const row of recalled){
    const summary=summaries.get(row.channelId);
    if(!summary){skipped.push({channelId:row.channelId,reason:'unverified_or_unavailable'});continue;}
    const body={channel:{id:row.channelId,handle:summary.handle},inputAliases:[`https://youtube.com/channel/${row.channelId}`]};
    const matched=matchCreatorIdentities(identityRows,body);
    if(matched.items.some(item=>item.do_not_contact)){skipped.push({channelId:row.channelId,reason:'do_not_contact'});continue;}
    const snapshot=prechecks.get(row.channelId),gate=evaluateHardFilters(settings.hardFilters,snapshot?.channel || summary,settings.hardFilters?.min_average_views !== undefined ? snapshot?.videos || [] : undefined);
    if(gate.status !== 'pass'){skipped.push({channelId:row.channelId,reason:gate.status === 'fail'?'hard_filter_failed':'hard_filter_unknown',checks:gate.checks});continue;}
    eligible.push({...row,handle:summary.handle,...(snapshot?{snapshot}:{}),crm:{alreadyInCrm:matched.items.length>0,creatorIds:matched.items.map(item=>item.id),conflictingIds:matched.conflictingIds,identityUnresolved:!matched.items.length||matched.conflictingIds.length>0}});
  }
  const selected=eligible.slice(0,Math.min(settings.targetCount,POLICY.maxDiscoverCandidates));
  const statistics={returnedVideos:manifest.discovery.searches.reduce((sum,row)=>sum+row.returnedVideos,0),uniqueChannels:recalled.length,eligibleChannels:eligible.length,admitted:selected.length,skippedDoNotContact:skipped.filter(row=>row.reason==='do_not_contact').length,unverified:skipped.filter(row=>row.reason==='unverified_or_unavailable').length,beyondTarget:eligible.length-selected.length,skippedHardFilters:skipped.filter(row=>row.reason==='hard_filter_failed').length,unknownHardFilters:skipped.filter(row=>row.reason==='hard_filter_unknown').length,viewChecks:prechecks.size};
  return {selected,eligible,skipped,statistics};
}

export function publicFilterResults(settings,manifest) {
  const filters=settings.hardFilters || {},m=manifest.discovery;
  if(!Object.keys(filters).length)return null;
  const summaries=new Map(m.summaries.map(row=>[row.id,row])),snapshots=new Map((m.prechecks || []).map(row=>[row.channelId,row.snapshot]));
  const decisions=mergeRecall(m.searches).map(row=>{
    const summary=summaries.get(row.channelId),snapshot=snapshots.get(row.channelId);
    if(!summary)return {channelId:row.channelId,status:'unknown',checks:[]};
    const metadata=evaluateHardFilters(filters,summary);
    const gate=snapshot?evaluateHardFilters(filters,snapshot.channel,snapshot.videos):metadata;
    const pending=metadata.status==='pass'&&filters.min_average_views!==undefined&&!snapshot;
    return {channelId:row.channelId,status:pending?'pending':gate.status,checks:gate.checks};
  });
  const count=status=>decisions.filter(row=>row.status===status).length;
  return {rules:filters,sampleSize:POLICY.initialVideos,checkedViews:snapshots.size,passed:count('pass'),failed:count('fail'),unknown:count('unknown'),pending:count('pending'),decisions};
}
