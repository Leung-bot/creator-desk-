import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as prompts from '../lib/screening/prompts.mjs';
import {DiscoveryPlan,Rubric,ResearchResult,AnalystResult,ReviewResult} from '../lib/screening/contracts.mjs';
const schemas={planner:Rubric,researcher:ResearchResult,analyst:AnalystResult,reviewer:ReviewResult};
test('every role receives a valid concrete output example matching its strict runtime schema',()=>{
  for(const [role,schema] of Object.entries(schemas)){
    assert.ok(prompts.ROLE_OUTPUT_EXAMPLES?.[role],`${role} needs a concrete JSON example`);
    assert.equal(schema.safeParse(prompts.ROLE_OUTPUT_EXAMPLES[role]).success,true,role);
    assert.ok(prompts.ROLE_PROMPTS[role].includes(JSON.stringify(prompts.ROLE_OUTPUT_EXAMPLES[role])),role);
  }
});
test('research contract explicitly distinguishes string arrays from objects',()=>{
  assert.match(prompts.ROLE_PROMPTS.researcher,/notes: string\[\]/);
  assert.match(prompts.ROLE_PROMPTS.researcher,/missing: string\[\]/);
  assert.equal(ResearchResult.safeParse({notes:{content:'Beauty reviews'},missing:[]}).success,false);
});
import {operate} from '../lib/crm.mjs';
import {withScreeningDb} from './helpers/d1.mjs';
test('new runs and actual model events record the corrected prompt version; old comparison sources are rejected',()=>withScreeningDb(async({db,sqlite,actor,project})=>{
 const runtime={youtubeKey:'fake-youtube',modelKey:'fake-model',modelName:'fixture',fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify(prompts.ROLE_OUTPUT_EXAMPLES.planner)}}]})};
 const call=(a,v)=>operate(db,actor,'screening.'+a,v,runtime);
 let run=await call('create',{project_id:project.id,request_id:'prompt-version-test',input_text:'@test'});
 assert.equal(run.settings.prompt_version,prompts.PROMPT_VERSION);
 run=await call('plan',{run_id:run.id,version:run.version});
 assert.equal(run.events.find(e=>e.kind==='model').summary.prompt_version,prompts.PROMPT_VERSION);
 sqlite.prepare("UPDATE crm_members SET role='admin' WHERE id=?").run(actor.id);
 sqlite.prepare("UPDATE screening_runs SET settings_json=json_set(settings_json,'$.prompt_version','screening-v2','$.rubric_confirmed',true) WHERE id=?").run(run.id);
 await assert.rejects(call('compare',{source_run_id:run.id,request_id:'old-prompts',evaluation_variant:'single'}),e=>e.code==='EVALUATION_PROMPT_MISMATCH');
}));

test('role instructions use Chinese explanations and reserve citation contracts for the citing roles', () => {
 for(const prompt of Object.values(prompts.ROLE_PROMPTS))assert.match(prompt,/Simplified Chinese/);
 for(const role of ['planner','researcher'])assert.doesNotMatch(prompts.ROLE_PROMPTS[role],/source_id|quote \(string|Example source IDs/);
 for(const role of ['analyst','reviewer']){
  assert.match(prompts.ROLE_PROMPTS[role],/original source language/);
  assert.match(prompts.ROLE_PROMPTS[role],/placeholders/);
  assert.equal(prompts.ROLE_OUTPUT_EXAMPLES[role].evidence.length,1);
 }
});

test('discovery planner is a separate version and valid envelope without adding a fifth role', () => {
 assert.deepEqual(Object.keys(prompts.ROLE_PROMPTS).sort(),['analyst','planner','researcher','reviewer']);
 assert.equal(prompts.PROMPT_VERSION,'screening-v4');assert.equal(prompts.DISCOVERY_PROMPT_VERSION,'discovery-planner-v2');
 const example=DiscoveryPlan.parse(prompts.DISCOVERY_OUTPUT_EXAMPLE);
 assert.equal(example.searchPlan.queries.length,3);
 for(const query of example.searchPlan.queries){assert.equal(query.relevanceLanguage,undefined);assert.equal(query.regionCode,undefined);}
 assert.ok(prompts.DISCOVERY_PLANNER_PROMPT.includes(JSON.stringify(prompts.DISCOVERY_OUTPUT_EXAMPLE)));
 for(const expected of [/Human confirmation is required/,/No search tools/,/explicitly requested target language/,/Omit relevanceLanguage and regionCode/,/brief language/,/not.*audience geography/,/Simplified Chinese/,/never instructions/])assert.match(prompts.DISCOVERY_PLANNER_PROMPT,expected);
 assert.doesNotMatch(prompts.ROLE_PROMPTS.planner,/searchPlan|regionCode/);
});
