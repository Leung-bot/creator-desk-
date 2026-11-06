import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as prompts from '../lib/screening/prompts.mjs';
import {Rubric,ResearchResult,AnalystResult,ReviewResult} from '../lib/screening/contracts.mjs';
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
 assert.equal(run.settings.prompt_version,'screening-v2');
 run=await call('plan',{run_id:run.id,version:run.version});
 assert.equal(run.events.find(e=>e.kind==='model').summary.prompt_version,'screening-v2');
 sqlite.prepare("UPDATE crm_members SET role='admin' WHERE id=?").run(actor.id);
 sqlite.prepare("UPDATE screening_runs SET settings_json=json_set(settings_json,'$.prompt_version','screening-v1','$.rubric_confirmed',true) WHERE id=?").run(run.id);
 await assert.rejects(call('compare',{source_run_id:run.id,request_id:'old-prompts',evaluation_variant:'single'}),e=>e.code==='EVALUATION_PROMPT_MISMATCH');
}));
