import test from 'node:test';
import assert from 'node:assert/strict';
import { HardFilters } from '../lib/screening/contracts.mjs';
import { evaluateHardFilters, roleCriteria, assertAssessmentCriteria } from '../lib/screening/criteria.mjs';
import { makeEvidence, assertCitations } from '../lib/screening/facts.mjs';
import { nextDiscoveryWork, selectDiscoveryCandidates, publicFilterResults } from '../lib/screening/discovery.mjs';
import { buildRoleInput } from '../lib/screening/agents.mjs';
import { ROLE_PROMPTS } from '../lib/screening/prompts.mjs';
import { hardFilterFields, readHardFilters, hardFiltersError, discoveryMetrics } from '../public/screening-criteria.mjs';

const filters={min_subscribers:100000,max_subscribers:500000,min_average_views:10000,declared_countries:['US']};
const id=n=>'UC'+String(n).padStart(22,'0');
const videos=(value=10000,n=10)=>Array.from({length:n},(_,i)=>({id:String(i).padStart(11,'0'),title:'Makeup review',description:'Testing makeup.',views:value}));
const channel=(subscribers=380000,declaredCountry='US')=>({id:id(1),title:'Synthetic beauty creator',subscribers,declaredCountry});

test('hard filters are optional, strict, inclusive and never infer country from market',()=>{
  assert.deepEqual(HardFilters.parse({declared_countries:[' us ']}),{declared_countries:['US']});
  for(const value of [{min_subscribers:-1},{min_subscribers:1.5},{min_subscribers:'100000'},{min_average_views:NaN},{max_subscribers:Number.MAX_SAFE_INTEGER+1},{min_subscribers:500,max_subscribers:100},{declared_countries:[]},{declared_countries:['USA']},{declared_countries:['ZZ']},{audience_country:'US'}])assert.equal(HardFilters.safeParse(value).success,false);
  for(const subs of [100000,500000])assert.equal(evaluateHardFilters(filters,channel(subs),videos()).status,'pass');
  for(const subs of [99999,500001])assert.equal(evaluateHardFilters(filters,channel(subs),videos()).status,'fail');
  assert.equal(evaluateHardFilters(filters,channel(null),videos()).status,'unknown');
  assert.equal(evaluateHardFilters(filters,channel(380000,null),videos()).status,'unknown');
  assert.equal(evaluateHardFilters(filters,channel(380000,'HK'),videos()).status,'fail');
  assert.equal(evaluateHardFilters(filters,channel(),videos(9999)).status,'fail');
  assert.equal(evaluateHardFilters(filters,channel(),videos(100000,9)).status,'unknown');
  const partial=videos();partial[0].views=null;
  assert.equal(evaluateHardFilters(filters,channel(),partial).status,'unknown');
  assert.equal(evaluateHardFilters({min_average_views:0},channel(),videos(0)).status,'pass');
});

test('bad or unverified channels never consume target slots; precheck continues until enough pass',()=>{
  const settings={rubric_confirmed:true,targetCount:2,hardFilters:filters,discovery:{phase:'prefilter',activeAttemptId:null}};
  const manifest={discovery:{hydratedIds:[1,2,3,4,5].map(id),searches:[{queryId:'q1',attemptId:'a1',returnedVideos:5,items:[1,2,3,4,5].map(n=>({channelId:id(n),matchedVideoId:'00000000001',publishedAt:'2026-11-01T00:00:00Z'}))}],summaries:[{id:id(1),handle:'',subscribers:4790,declaredCountry:'US'},{id:id(2),handle:'',subscribers:102000,declaredCountry:'HK'},...[3,4,5].map(n=>({id:id(n),handle:'',subscribers:380000,declaredCountry:'US'}))],prechecks:[]}};
  assert.deepEqual(nextDiscoveryWork(settings,manifest),{type:'precheck',channelId:id(3)});
  const save=(n,mean)=>manifest.discovery.prechecks.push({channelId:id(n),snapshot:{channel:{...channel(),id:id(n)},videos:videos(mean)}});
  save(3,9999);assert.deepEqual(nextDiscoveryWork(settings,manifest),{type:'precheck',channelId:id(4)});
  save(4,10000);assert.deepEqual(nextDiscoveryWork(settings,manifest),{type:'precheck',channelId:id(5)});
  save(5,23931);assert.deepEqual(nextDiscoveryWork(settings,manifest),{type:'enqueue'});
  const selected=selectDiscoveryCandidates(settings,manifest,[]);
  assert.deepEqual(selected.selected.map(row=>row.channelId),[id(4),id(5)]);
  assert.equal(selected.statistics.skippedHardFilters,3);assert.equal(selected.statistics.viewChecks,3);
  assert.equal(publicFilterResults(settings,manifest).passed,2);
  assert.equal(publicFilterResults(settings,manifest).failed,3);
});

test('US API metadata is citable; optional unknowns and expanded samples cannot replace confirmed gates',()=>{
  const initial={channel:channel(),videos:videos(23931)};
  const body={...initial,evidence:makeEvidence(initial.channel,initial.videos),initialSnapshot:initial};
  const input=buildRoleInput({brief:'Beauty',rubric:{hard_filters:filters,unknowns:['预算','受众分布']},rubric_version:1},{body});
  assert.equal(input.execution_contract.hard_filter_result.status,'pass');
  const source=input.sources.find(row=>row.kind==='youtube_api');
  assert.equal(JSON.parse(source.text).declaredCountry,'US');assert.equal(JSON.parse(source.text).views.mean,23931);
  assert.doesNotThrow(()=>assertCitations([{source_id:source.id,quote:'"declaredCountry":"US"'}],body.evidence.docs));
  body.videos=[...videos(23931),...videos(0)];body.evidence=makeEvidence(body.channel,body.videos,body.initialSnapshot.videos);
  const expandedMetrics=JSON.parse(body.evidence.docs.find(row=>row.kind==='youtube_api').text);
  assert.equal(expandedMetrics.initial_views.mean,23931);assert.equal(expandedMetrics.views.mean,11965.5);
  assert.equal(roleCriteria({rubric:{hard_filters:filters}},body).hard_filter_result.checks.find(row=>row.key==='min_average_views').actual,23931);
  assert.doesNotThrow(()=>assertAssessmentCriteria({verdict:'priority'},input.execution_contract));
  const failed=roleCriteria({rubric:{hard_filters:filters}},{channel:channel(1),videos:videos()});
  assert.throws(()=>assertAssessmentCriteria({verdict:'consider'},failed),error=>error.code==='MODEL_SCHEMA');
  for(const role of ['researcher','analyst','reviewer']){
    assert.match(ROLE_PROMPTS[role],/Do not turn rubric.unknowns/);
    assert.match(ROLE_PROMPTS[role],/Do not demand About-page/);
    assert.match(ROLE_PROMPTS[role],/priority and consider both mean/);
  }
});

test('confirmation form preserves zero, explicit country semantics and filtering evidence safely',()=>{
  const fields={hard_filter_min_subscribers:'0',hard_filter_max_subscribers:'500000',hard_filter_min_average_views:'10000',hard_filter_declared_countries:'us, US'};
  assert.deepEqual(readHardFilters(name=>fields[name]),{hard_filters:{min_subscribers:0,max_subscribers:500000,min_average_views:10000,declared_countries:['US']}});
  assert.deepEqual(readHardFilters(()=>''),{});
  assert.match(hardFilterFields(filters),/name="hard_filter_min_average_views"/);
  assert.match(hardFilterFields(filters),/最近 10 条公开上传/);
  assert.ok(hardFiltersError({min_subscribers:500,max_subscribers:100}));
  assert.match(discoveryMetrics({filtering:{rules:filters,passed:2,failed:3,unknown:0,pending:0}}),/<dt>不达标排除<\/dt><dd>3<\/dd>/);
  assert.doesNotMatch(hardFilterFields({declared_countries:['<script>']}),/<script>/);
});
