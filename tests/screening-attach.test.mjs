import test from 'node:test';
import assert from 'node:assert/strict';
import { operate } from '../lib/crm.mjs';
import { operateScreening } from '../lib/screening/service.mjs';
import { readRun } from '../lib/screening/store.mjs';
import { withScreeningDb } from './helpers/d1.mjs';
import { seedReadyCandidate } from './helpers/screening-ready.mjs';
// The shared ready fixture includes an audience-geography gap; successful attachments acknowledge it.
const input=({run,candidate},extra={})=>({run_id:run.id,version:run.version,candidate_id:candidate.id,candidate_version:candidate.version,note:'Human approved saved evidence.',acknowledge_gaps:true,...extra});
const attach=(ctx,v,a=ctx.actor)=>operate(ctx.db,a,'screening.attach',v,{fetcher(){throw Error('No network');}});
const creator=(ctx,extra={},a=ctx.admin)=>operate(ctx.db,a,'creator.save',{name:'Existing',platform:'YouTube',handle:'demo',note:'Keep existing note',...extra});
const count=(ctx,table)=>ctx.sqlite.prepare(`SELECT count(*) n FROM ${table}`).get().n;
async function discoverReady(ctx){
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);
 ctx.sqlite.prepare("UPDATE screening_runs SET settings_json=json_set(settings_json,'$.sourceType','discover','$.targetCount',20,'$.discovery',json(?)) WHERE id=?").run(JSON.stringify({phase:'completed',attempts:[]}),ready.run.id);
 const run=await readRun(ctx.db,ready.run.id);return {run,candidate:run.candidates[0]};
}

test('discover attachment creates a creator, advances its identity snapshot, and replays without duplicates',()=>withScreeningDb(async ctx=>{
 const ready=await discoverReady(ctx),v=input(ready),saved=await attach(ctx,v);
 assert.equal(count(ctx,'crm_creators'),1);assert.equal(count(ctx,'crm_links'),1);
 assert.deepEqual(await attach(ctx,v),saved);
 const r=await readRun(ctx.db,ready.run.id);assert.equal(r.candidates[0].stage,'attached');
 assert.ok(!JSON.stringify(r).includes('identitySnapshot'));assert.ok(!JSON.stringify(r).includes('identityBody'));
}));
test('discover cannot select a contactable alias when another credible match is do-not-contact',()=>withScreeningDb(async ctx=>{
 const ready=await discoverReady(ctx),one=await creator(ctx),two=await creator(ctx,{handle:'canonical',profile_url:'https://youtube.com/channel/'+ready.candidate.body.channel.id});
 await operate(ctx.db,ctx.admin,'creator.block',{id:two.id,version:1,reason:'Declined'});
 await assert.rejects(attach(ctx,input(ready,{existing_creator_id:one.id})),e=>e.code==='DO_NOT_CONTACT');
 assert.equal(count(ctx,'crm_links'),0);
}));
test('a new DNC alias added between discover identity read and write rolls back the CRM mutation',()=>withScreeningDb(async ctx=>{
 const ready=await discoverReady(ctx),existing=await creator(ctx),batch=ctx.db.batch;let once=true;
 ctx.db.batch=async statements=>{
  if(once&&statements.length===4){
   once=false;const duplicate=await creator(ctx,{handle:'late-canonical',profile_url:'https://youtube.com/channel/'+ready.candidate.body.channel.id});
   await operate(ctx.db,ctx.admin,'creator.block',{id:duplicate.id,version:1,reason:'Do not contact'});
  }
  return batch(statements);
 };
 await assert.rejects(attach(ctx,input(ready)),e=>e.code==='CONFLICT');
 assert.equal(count(ctx,'crm_links'),0);assert.equal((await readRun(ctx.db,ready.run.id)).candidates[0].stage,'human');
 assert.equal(ctx.sqlite.prepare('SELECT do_not_contact FROM crm_creators WHERE id=?').get(existing.id).do_not_contact,0);
}));
test('discover rechecks all matches before adopting the snapshot after its own creator insert',()=>withScreeningDb(async ctx=>{
 const ready=await discoverReady(ctx),batch=ctx.db.batch;let once=true;
 ctx.db.batch=async statements=>{
  const result=await batch(statements);
  if(once&&count(ctx,'crm_creators')===1){
   once=false;const duplicate=await creator(ctx,{handle:'alias-after-insert',profile_url:'https://youtube.com/channel/'+ready.candidate.body.channel.id+'/videos'});
   await operate(ctx.db,ctx.admin,'creator.block',{id:duplicate.id,version:1,reason:'Do not contact'});
  }
  return result;
 };
 await assert.rejects(attach(ctx,input(ready)),e=>e.code==='DO_NOT_CONTACT');
 assert.equal(count(ctx,'crm_links'),0);assert.equal(count(ctx,'crm_creators'),2);
 const r=await readRun(ctx.db,ready.run.id);assert.equal(r.candidates[0].stage,'human');assert.equal(r.lease_token,null);
}));
test('AI attachment cannot silently restore a creator removed from the project',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),c=await creator(ctx);
 const link=await operate(ctx.db,ctx.admin,'link.save',{creator_id:c.id,project_id:ctx.project.id,quote:'950',note:'Preserve history'});
 await operate(ctx.db,ctx.actor,'link.archive',{id:link.id,project_id:ctx.project.id,version:1});
 await assert.rejects(attach(ctx,input(ready)),e=>e.code==='PROJECT_LINK_ARCHIVED');
 const state=await operate(ctx.db,ctx.actor,'state');assert.equal(state.links.length,0);assert.equal(state.archivedLinks[0].quote,'950');
}));
test('replaying an old successful attachment after removal reports the missing active relation',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),v=input(ready),result=await attach(ctx,v);
 const link=ctx.sqlite.prepare('SELECT * FROM crm_links WHERE id=?').get(result.link_id);
 await operate(ctx.db,ctx.actor,'link.archive',{id:link.id,project_id:ctx.project.id,version:link.version});
 await assert.rejects(attach(ctx,v),e=>e.code==='ATTACH_RECORD_MISSING');
 assert.equal((await operate(ctx.db,ctx.actor,'state')).links.length,0);
}));
test('attach reuses cross-owner creator and existing link without overwriting and replays old versions',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),c=await creator(ctx);
 const link=await operate(ctx.db,ctx.admin,'link.save',{creator_id:c.id,project_id:ctx.project.id,status:'洽谈中',note:'Keep relation'});
 const before=ctx.sqlite.prepare('SELECT * FROM crm_creators WHERE id=?').get(c.id), beforeLink=ctx.sqlite.prepare('SELECT * FROM crm_links WHERE id=?').get(link.id);
 const v=input(ready),result=await attach(ctx,v);
 assert.equal(result.creator_id,c.id);assert.equal(result.link_id,link.id);assert.equal(result.project_id,ctx.project.id);
 assert.deepEqual(await attach(ctx,v),result);
 assert.deepEqual(ctx.sqlite.prepare('SELECT * FROM crm_creators WHERE id=?').get(c.id),before);
 assert.deepEqual(ctx.sqlite.prepare('SELECT * FROM crm_links WHERE id=?').get(link.id),beforeLink);
 const updated=await readRun(ctx.db,ready.run.id);assert.equal(updated.candidates[0].stage,'attached');assert.equal(updated.candidates[0].body.humanDecision.actor_id,ctx.actor.id);
 assert.equal(count(ctx,'crm_activities'),0);
}));
test('new creator uses saved public facts only and association starts pending contact',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);
 const result=await attach(ctx,input(ready,{country:'US',email:'fake@example.com',owner_id:ctx.admin.id,status:'已合作',channel:{title:'Forged'}}));
 const c=ctx.sqlite.prepare('SELECT * FROM crm_creators WHERE id=?').get(result.creator_id),l=ctx.sqlite.prepare('SELECT * FROM crm_links WHERE id=?').get(result.link_id);
 assert.equal(c.name,ready.candidate.body.channel.title);assert.equal(c.email,'');assert.equal(c.country,'');assert.equal(c.owner_id,ctx.actor.id);assert.equal(c.profile_url,`https://youtube.com/channel/${ready.candidate.body.channel.id}`);assert.equal(l.status,'待联系');assert.equal(l.next_followup,'');assert.equal(count(ctx,'crm_activities'),0);
}));
test('ambiguous identities require selection from current matching set',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),one=await creator(ctx),two=await creator(ctx,{handle:'different',profile_url:`https://youtube.com/channel/${ready.candidate.body.channel.id}`});
 const result=await attach(ctx,input(ready));assert.equal(result.needs_selection,true);assert.deepEqual(new Set(result.matches.map(x=>x.id)),new Set([one.id,two.id]));assert.equal(count(ctx,'crm_links'),0);
 await assert.rejects(attach(ctx,input(ready,{existing_creator_id:'arbitrary'})));
 assert.equal((await attach(ctx,input(ready,{existing_creator_id:two.id}))).creator_id,two.id);
}));
for(const scenario of ['viewer','demo','expired','stale_run','stale_candidate','unconfirmed','rubric_version','insufficient','not_fit','unfinished'])test(`attach rejects ${scenario} without CRM writes`,()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),v=input(ready);let a=ctx.actor;
 const b=ready.candidate.body;
 if(scenario==='viewer')a=ctx.viewer;
 if(scenario==='demo')ctx.sqlite.prepare("UPDATE screening_runs SET mode='demo' WHERE id=?").run(ready.run.id);
 if(scenario==='expired')b.expiresAt=new Date(0).toISOString();
 if(scenario==='stale_run')v.version--;
 if(scenario==='stale_candidate')v.candidate_version--;
 if(scenario==='unconfirmed')ctx.sqlite.prepare("UPDATE screening_runs SET settings_json='{}' WHERE id=?").run(ready.run.id);
 if(scenario==='rubric_version')b.rubricVersion=0;
 if(['insufficient','not_fit'].includes(scenario))b.assessment.verdict=scenario;
 if(scenario==='unfinished')b.review.action='request_evidence';
 if(['insufficient','not_fit','unfinished'].includes(scenario))v.acknowledge_gaps=false;
 ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(b),ready.candidate.id);
 await assert.rejects(attach(ctx,v,a));assert.equal(count(ctx,'crm_creators'),0);assert.equal(count(ctx,'crm_links'),0);
}));
test('partial link failure retains creator checkpoint and explicit retry reuses it',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);let once=true;
 await assert.rejects(operateScreening({db:ctx.db,actor:ctx.actor,action:'attach',input:input(ready),crm:async(name,value,guarded)=>{if(name==='link.save'&&once){once=false;throw Error('synthetic failure');}return operate(guarded,ctx.actor,name,value);}}));
 const current=await readRun(ctx.db,ready.run.id);assert.ok(current.candidates[0].body.attach.creator_id);assert.equal(current.lease_token,null);assert.equal(current.candidates[0].stage,'human');
 const result=await attach(ctx,input({run:current,candidate:current.candidates[0]}));assert.equal(count(ctx,'crm_creators'),1);assert.equal(result.creator_id,current.candidates[0].body.attach.creator_id);
}));
for(const phase of ['initial','link_insert','final'])test(`DNC blocks attachment at ${phase}`,()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),c=await creator(ctx);
 if(phase==='initial')ctx.sqlite.prepare('UPDATE crm_creators SET do_not_contact=1 WHERE id=?').run(c.id);
 if(phase==='final')await operate(ctx.db,ctx.admin,'link.save',{creator_id:c.id,project_id:ctx.project.id});
 const original=ctx.db.batch;let batches=0;ctx.db.batch=statements=>{batches++;if((phase==='link_insert'&&batches===2)||(phase==='final'&&batches===3))ctx.sqlite.prepare('UPDATE crm_creators SET do_not_contact=1 WHERE id=?').run(c.id);return original(statements);};
 await assert.rejects(attach(ctx,input(ready)));assert.equal(ctx.sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='attached'").get().n,0);
 assert.notEqual((await readRun(ctx.db,ready.run.id)).candidates[0].stage,'attached');
}));
test('strict CRM DNC flag blocks blank-followup link while default remains compatible',()=>withScreeningDb(async ctx=>{
 const c=await creator(ctx);ctx.sqlite.prepare('UPDATE crm_creators SET do_not_contact=1 WHERE id=?').run(c.id);
 await assert.rejects(operate(ctx.db,ctx.actor,'link.save',{creator_id:c.id,project_id:ctx.project.id,require_contactable:true}));
 await operate(ctx.db,ctx.actor,'link.save',{creator_id:c.id,project_id:ctx.project.id});
}));
for(const change of ['project_transfer','deactivation'])test(`fresh ${change} inside CRM batch rolls back business writes`,()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);const original=ctx.db.batch;
 ctx.db.batch=statements=>{if(change==='project_transfer')ctx.sqlite.prepare('UPDATE crm_projects SET owner_id=? WHERE id=?').run(ctx.admin.id,ctx.project.id);else ctx.sqlite.prepare('UPDATE crm_members SET active=0 WHERE id=?').run(ctx.actor.id);return original(statements);};
 await assert.rejects(attach(ctx,input(ready)));assert.equal(count(ctx,'crm_creators'),0);assert.equal(count(ctx,'crm_links'),0);assert.equal(count(ctx,'screening_events'),0);
}));
test('candidate edit after initial read but before claim rejects stale approval',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);const original=ctx.db.prepare;let fired=false;
 ctx.db.prepare=sql=>{if(!fired&&sql.includes('FROM crm_creator_identities i')){fired=true;ctx.sqlite.prepare('UPDATE screening_candidates SET version=version+1 WHERE id=?').run(ready.candidate.id);}return original(sql);};
 await assert.rejects(attach(ctx,input(ready)),e=>e.code==='CONFLICT');assert.equal(fired,true);assert.equal(count(ctx,'crm_creators'),0);assert.equal(count(ctx,'screening_events'),0);
}));
test('candidate CAS at final checkpoint rolls back approval and false attached event',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);const original=ctx.db.batch;let batches=0;
 ctx.db.batch=statements=>{batches++;if(batches===5)ctx.sqlite.prepare('UPDATE screening_candidates SET version=version+1 WHERE id=?').run(ready.candidate.id);return original(statements);};
 await assert.rejects(attach(ctx,input(ready)));const r=await readRun(ctx.db,ready.run.id);assert.equal(r.candidates[0].stage,'human');assert.equal(r.candidates[0].body.humanDecision,undefined);assert.equal(ctx.sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='attached'").get().n,0);
}));
for(const value of ['insufficient','not_fit','unfinished','stopReason'])test(`explicit gaps acknowledgement allows ${value}`,()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),b=ready.candidate.body;
 if(value==='unfinished')b.review.action='request_evidence';else if(value==='stopReason')b.stopReason='Model budget ended';else b.assessment.verdict=value;
 ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(b),ready.candidate.id);
 const result=await attach(ctx,input(ready,{acknowledge_gaps:true}));assert.ok(result.link_id);
}));
for(const value of ['canonical_other','profile_alias','handle_youtube','watch','id_case','handle_other','name','custom_url'])test(`identity matching ${value}`,()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),b=ready.candidate.body;
 const canonical=`https://youtube.com/channel/${b.channel.id}`;
 let fields={handle:'unrelated',profile_url:''};let shouldMatch=false;
 if(value==='canonical_other'){fields={platform:'其他',handle:'unrelated',profile_url:canonical};shouldMatch=true;}
 if(value==='profile_alias'){b.inputAliases.push('https://youtube.com/@original');fields={handle:'unrelated',profile_url:'http://www.youtube.com/@Original/videos?x=1'};shouldMatch=true;}
 if(value==='handle_youtube'){fields={handle:'@DEMO'};shouldMatch=true;}
 if(value==='watch'){b.inputAliases=['https://youtube.com/watch?v=aaaaaaaaaaa'];fields.profile_url='https://youtube.com/watch';}
 if(value==='id_case')fields.profile_url=canonical.replace('Ab','ab');
 if(value==='handle_other')fields={platform:'其他',handle:'demo',profile_url:'https://youtube.com/@demo'};
 if(value==='name')fields.name=b.channel.title;
 if(value==='custom_url'){b.channel={...b.channel,handle:'legacy-custom'};fields.handle='legacy-custom';}
 ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(b),ready.candidate.id);
 const old=await creator(ctx,fields),result=await attach(ctx,input(ready));assert.equal(result.creator_id===old.id,shouldMatch);
}));
test('completed replay requires current write permission and does not replace approval',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),v=input(ready);await attach(ctx,v);
 ctx.sqlite.prepare('UPDATE crm_projects SET owner_id=? WHERE id=?').run(ctx.admin.id,ctx.project.id);
 await assert.rejects(attach(ctx,{...v,note:'Overwrite note'}),e=>e.code==='FORBIDDEN');
 const r=await readRun(ctx.db,ready.run.id);assert.equal(r.candidates[0].body.humanDecision.note,v.note);
}));
test('missing checkpointed creator requests manual resolution without new writes',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);ready.candidate.body.attach={creator_id:'deleted',project_id:ctx.project.id};
 ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(ready.candidate.body),ready.candidate.id);
 await assert.rejects(attach(ctx,input(ready)),e=>e.code==='ATTACH_RECORD_MISSING');assert.equal(count(ctx,'crm_creators'),0);
}));
test('ready priority verdict without gaps attaches with ordinary human note and no gap acknowledgement',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);ready.candidate.body.assessment.verdict='priority';ready.candidate.body.assessment.missing=[];
 ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(ready.candidate.body),ready.candidate.id);
 const result=await attach(ctx,input(ready,{acknowledge_gaps:false}));assert.ok(result.link_id);
 assert.equal((await readRun(ctx.db,ready.run.id)).candidates[0].body.humanDecision.acknowledge_gaps,false);
}));
for(const selectConflict of [false,true])test(`contradictory canonical ID blocks shared-handle reuse${selectConflict?' even with explicit selection':''}`,()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);
 const wrong=await creator(ctx,{profile_url:`https://youtube.com/channel/UC${'Cd'.repeat(11)}`});
 if(selectConflict)await creator(ctx,{handle:'changed',profile_url:`https://youtube.com/channel/${ready.candidate.body.channel.id}`});
 const before={creators:count(ctx,'crm_creators'),audit:count(ctx,'crm_audit')};
 await assert.rejects(attach(ctx,input(ready,selectConflict?{existing_creator_id:wrong.id}:{})),e=>e.code==='IDENTITY_CONFLICT');
 assert.equal(count(ctx,'crm_creators'),before.creators);assert.equal(count(ctx,'crm_audit'),before.audit);assert.equal(count(ctx,'crm_links'),0);assert.equal(count(ctx,'screening_events'),0);
 const current=await readRun(ctx.db,ready.run.id);assert.equal(current.lease_token,null);assert.equal(current.candidates[0].stage,'human');assert.equal(current.candidates[0].body.humanDecision,undefined);
}));
for(const savedHandle of ['demo','changed'])test(`same canonical ID reuses creator with ${savedHandle} handle`,()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);
 const old=await creator(ctx,{handle:savedHandle,profile_url:`https://youtube.com/channel/${ready.candidate.body.channel.id}`});
 assert.equal((await attach(ctx,input(ready))).creator_id,old.id);assert.equal(count(ctx,'crm_creators'),1);
}));
test('correct canonical match remains authoritative alongside another stale shared-handle record',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);
 await creator(ctx,{profile_url:`https://youtube.com/channel/UC${'Cd'.repeat(11)}`});
 const correct=await creator(ctx,{handle:'changed',profile_url:`https://youtube.com/channel/${ready.candidate.body.channel.id}`});
 assert.equal((await attach(ctx,input(ready))).creator_id,correct.id);assert.equal(count(ctx,'crm_links'),1);assert.equal(count(ctx,'crm_creators'),2);
}));
test('partial retry rejects a checkpoint creator edited into a different channel through CRM',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project);
 await assert.rejects(operateScreening({db:ctx.db,actor:ctx.actor,action:'attach',input:input(ready),crm:async(name,value,guarded)=>{if(name==='link.save')throw Error('synthetic link failure');return operate(guarded,ctx.actor,name,value);}}));
 const current=await readRun(ctx.db,ready.run.id),saved=ctx.sqlite.prepare('SELECT * FROM crm_creators WHERE id=?').get(current.candidates[0].body.attach.creator_id);
 await operate(ctx.db,ctx.actor,'creator.save',{...saved,profile_url:`https://youtube.com/channel/UC${'Cd'.repeat(11)}`,handle:'unrelated'});
 const auditBefore=count(ctx,'crm_audit'),eventsBefore=count(ctx,'screening_events');
 await assert.rejects(attach(ctx,input({run:current,candidate:current.candidates[0]})),e=>e.code==='IDENTITY_CONFLICT');
 assert.equal(count(ctx,'crm_links'),0);assert.equal(count(ctx,'crm_creators'),1);assert.equal(count(ctx,'crm_audit'),auditBefore);assert.equal(count(ctx,'screening_events'),eventsBefore);
 const after=await readRun(ctx.db,ready.run.id);assert.equal(after.candidates[0].stage,'human');assert.equal(after.candidates[0].body.humanDecision,undefined);
}));
for(const batchNumber of [2,4])test(`creator identity edit immediately before attachment batch ${batchNumber} cannot approve or write`,()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),old=await creator(ctx,{profile_url:`https://youtube.com/channel/${ready.candidate.body.channel.id}`});
 const original=ctx.db.batch;let batches=0;
 ctx.db.batch=statements=>{batches++;if(batches===batchNumber)ctx.sqlite.prepare('UPDATE crm_creators SET profile_url=?,handle=?,version=version+1 WHERE id=?').run(`https://youtube.com/channel/UC${'Cd'.repeat(11)}`,'unrelated',old.id);return original(statements);};
 await assert.rejects(attach(ctx,input(ready)),e=>e.code==='CONFLICT');
 const after=await readRun(ctx.db,ready.run.id);assert.equal(after.candidates[0].stage,'human');assert.equal(after.candidates[0].body.humanDecision,undefined);assert.equal(ctx.sqlite.prepare("SELECT count(*) n FROM screening_events WHERE kind='attached'").get().n,0);
 if(batchNumber===2)assert.equal(count(ctx,'crm_links'),0);
}));
test('new creator identity is pinned before its first attachment checkpoint',()=>withScreeningDb(async ctx=>{
 const ready=await seedReadyCandidate(ctx.db,ctx.actor,ctx.project),original=ctx.db.batch;let batches=0;
 ctx.db.batch=statements=>{batches++;if(batches===2)ctx.sqlite.prepare('UPDATE crm_creators SET profile_url=?,handle=?,version=version+1').run(`https://youtube.com/channel/UC${'Cd'.repeat(11)}`,'unrelated');return original(statements);};
 await assert.rejects(attach(ctx,input(ready)),e=>e.code==='CONFLICT');
 const after=await readRun(ctx.db,ready.run.id);assert.equal(count(ctx,'crm_creators'),1);assert.equal(count(ctx,'crm_links'),0);assert.equal(after.candidates[0].stage,'human');assert.equal(after.candidates[0].body.attach,undefined);assert.equal(after.candidates[0].body.humanDecision,undefined);
}));
