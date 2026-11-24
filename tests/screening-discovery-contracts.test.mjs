import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTRACT_LIMITS, DiscoveryPlan, POLICY, Rubric, SEARCH_LANGUAGE_CODES, SEARCH_REGION_CODES, SearchPlan, SearchQuery } from '../lib/screening/contracts.mjs';

const rubric = {product:'便携音箱',content_goal:'户外评测',target_markets:[],target_languages:[],explicit_requirements:[],unknowns:['预算未提供']};
const plan = (queries=[{q:'portable speaker review'}]) => ({queries,rationale:'按产品评测寻找待核实的候选。'});

test('search normalization omits unspecified locales and preserves query text and caller input', () => {
  const input = {q:'  Speaker Review | Camping -ad  ',relevanceLanguage:' ',regionCode:'',publishedDays:180};
  const copy = structuredClone(input);
  assert.deepEqual(SearchQuery.parse(input),{q:'Speaker Review | Camping -ad',publishedDays:180});
  assert.deepEqual(input,copy);
  assert.deepEqual(SearchQuery.parse({q:' 搜索词 '}),{q:'搜索词',publishedDays:180});
  assert.deepEqual(SearchQuery.parse({q:'x',relevanceLanguage:undefined,regionCode:undefined}),{q:'x',publishedDays:180});
});

test('locale validation recognizes assigned codes and Chinese scripts without inferring a second locale', () => {
  for(const [input,expected] of [[' EN ','en'],['es','es'],['id','id'],['PT','pt'],['zh-hans','zh-Hans'],['ZH-HANT','zh-Hant']]) {
    assert.deepEqual(SearchQuery.parse({q:'x',relevanceLanguage:input}),{q:'x',relevanceLanguage:expected,publishedDays:180});
  }
  for(const code of ['us','GB','VN','BR','TW'])assert.deepEqual(SearchQuery.parse({q:'x',regionCode:code}),{q:'x',regionCode:code.toUpperCase(),publishedDays:180});
  for(const value of ['zz','xx','en-US','zh',null,1])assert.equal(SearchQuery.safeParse({q:'x',relevanceLanguage:value}).success,false);
  for(const value of ['ZZ','XX','UK','USA','EU',null,1])assert.equal(SearchQuery.safeParse({q:'x',regionCode:value}).success,false);
  assert.ok(Object.isFrozen(SEARCH_LANGUAGE_CODES));assert.ok(Object.isFrozen(SEARCH_REGION_CODES));
  assert.equal(new Set(SEARCH_LANGUAGE_CODES).size,SEARCH_LANGUAGE_CODES.length);
  assert.equal(new Set(SEARCH_REGION_CODES).size,SEARCH_REGION_CODES.length);
});

test('query fields are strict and window/length boundaries reject before provider use', () => {
  for(const value of [null,[],{},'words',{q:''},{q:' \n '},{q:1},{q:'x'.repeat(121)},{q:'x',publishedDays:29},{q:'x',publishedDays:366},{q:'x',publishedDays:30.5},{q:'x',publishedDays:'180'},{q:'x',publishedDays:null}])assert.equal(SearchQuery.safeParse(value).success,false);
  for(const field of ['key','url','pageToken','maxResults','channelId','type','publishedAfter'])assert.equal(SearchQuery.safeParse({q:'x',[field]:'forged'}).success,false,field);
  for(const publishedDays of [30,365])assert.equal(SearchQuery.parse({q:'x'.repeat(120),publishedDays}).publishedDays,publishedDays);
  assert.equal(CONTRACT_LIMITS.searchDefaultDays,180);
});

test('search plans have one to five distinct normalized queries and bounded nonempty rationale', () => {
  for(const count of [1,POLICY.maxSearchCalls])assert.equal(SearchPlan.parse(plan(Array.from({length:count},(_,i)=>({q:'review '+i})))).queries.length,count);
  for(const queries of [[],Array.from({length:6},(_,i)=>({q:String(i)})),[{q:'same'},{q:' same ',relevanceLanguage:'',regionCode:'',publishedDays:180}],[{q:'x',regionCode:'us'},{q:'x',regionCode:'US'}]])assert.equal(SearchPlan.safeParse(plan(queries)).success,false);
  assert.equal(SearchPlan.parse(plan([{q:'x',publishedDays:30},{q:'x',publishedDays:365}])).queries.length,2);
  for(const rationale of ['', ' ', 3, 'x'.repeat(601)])assert.equal(SearchPlan.safeParse({...plan(),rationale}).success,false);
  assert.equal(SearchPlan.parse({...plan(),rationale:' '+ 'x'.repeat(600)+' '}).rationale.length,600);
  assert.equal(SearchPlan.safeParse({...plan(),confirmed:true}).success,false);
  assert.equal(POLICY.maxSearchCalls,5);assert.equal(POLICY.maxDiscoverCandidates,50);assert.equal(POLICY.batchSize,20);
});

test('discovery envelope keeps the original strict Rubric separate from retrieval settings', () => {
  const value = {rubric,searchPlan:plan()};
  assert.equal(DiscoveryPlan.safeParse(value).success,true);
  assert.equal(Rubric.safeParse(rubric).success,true);
  assert.equal(Rubric.safeParse({...rubric,searchPlan:plan()}).success,false);
  for(const changed of [rubric,{searchPlan:plan()},{rubric},{...value,approved:true},{...value,rubric:{...rubric,queries:[]}},{...value,searchPlan:{...plan(),reservedCalls:0}}])assert.equal(DiscoveryPlan.safeParse(changed).success,false);
});
