import test from 'node:test';
import assert from 'node:assert/strict';
import { operate } from '../lib/crm.mjs';
import { withScreeningDb } from './helpers/d1.mjs';
import { createRun } from '../lib/screening/store.mjs';
const row = (ctx,table,id) => ctx.sqlite.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
async function pair(ctx) {
  const c=await operate(ctx.db,ctx.actor,'creator.save',{name:'Shared creator',platform:'YouTube',handle:'shared',email:'shared@example.test'});
  const b=await operate(ctx.db,ctx.actor,'project.save',{name:'Project B',brief:'B brief'});
  const aLink=await operate(ctx.db,ctx.actor,'link.save',{creator_id:c.id,project_id:ctx.project.id,status:'洽谈中',quote:'800',note:'Only A',next_followup:'2026-12-01'});
  const bLink=await operate(ctx.db,ctx.actor,'link.save',{creator_id:c.id,project_id:b.id,status:'已合作',quote:'1200',note:'Only B',next_followup:'2026-12-02'});
  return {c,b,aLink,bLink};
}
const activity = (ctx,c,pid,body) => operate(ctx.db,ctx.actor,'activity.create',{creator_id:c.id,...(pid?{project_id:pid}:{}),kind:'note',body,occurred_at:new Date().toISOString()});
test('editing project A cooperation preserves project B and shared creator fields',()=>withScreeningDb(async ctx=>{
  const {c,bLink,aLink}=await pair(ctx),shared=row(ctx,'crm_creators',c.id),before=row(ctx,'crm_links',bLink.id);
  await operate(ctx.db,ctx.actor,'link.save',{...row(ctx,'crm_links',aLink.id),status:'未合作',quote:'900',note:'A revised',next_followup:''});
  assert.deepEqual(row(ctx,'crm_links',bLink.id),before);assert.deepEqual(row(ctx,'crm_creators',c.id),shared);
  assert.equal(row(ctx,'crm_links',aLink.id).quote,'900');
}));
test('remove and restore preserve both projects, historical communication and screening tasks',()=>withScreeningDb(async ctx=>{
  const {c,b,aLink,bLink}=await pair(ctx);await activity(ctx,c,ctx.project.id,'A history');await activity(ctx,c,b.id,'B history');
  const run=await createRun(ctx.db,ctx.actor,{project_id:ctx.project.id,request_id:crypto.randomUUID(),input_text:'@shared',mode:'demo'});
  const beforeB=row(ctx,'crm_links',bLink.id),shared=row(ctx,'crm_creators',c.id);
  await operate(ctx.db,ctx.actor,'link.archive',{id:aLink.id,project_id:ctx.project.id,version:1});
  let state=await operate(ctx.db,ctx.actor,'state');assert.deepEqual(state.links.map(l=>l.id),[bLink.id]);assert.equal(state.archivedLinks[0].id,aLink.id);
  assert.deepEqual(row(ctx,'crm_links',bLink.id),beforeB);assert.deepEqual(row(ctx,'crm_creators',c.id),shared);
  assert.ok(row(ctx,'screening_runs',run.id));assert.equal((await operate(ctx.db,ctx.actor,'project.activities',{project_id:ctx.project.id})).items[0].body,'A history');
  assert.equal((await operate(ctx.db,ctx.actor,'activities',{creator_id:c.id})).items.length,2);
  for(const kind of ['note','inbound','outbound'])await assert.rejects(operate(ctx.db,ctx.actor,'activity.create',{creator_id:c.id,project_id:ctx.project.id,kind,body:'After removal',occurred_at:new Date().toISOString()}));
  await assert.rejects(operate(ctx.db,ctx.actor,'link.save',{...row(ctx,'crm_links',aLink.id),quote:'0'}),e=>e.status===409);
  await assert.rejects(operate(ctx.db,ctx.actor,'link.save',{creator_id:c.id,project_id:ctx.project.id}),e=>e.status===409);
  await operate(ctx.db,ctx.actor,'link.restore',{id:aLink.id,project_id:ctx.project.id,version:2});
  const restored=row(ctx,'crm_links',aLink.id);assert.equal(restored.archived_at,null);assert.equal(restored.quote,'800');assert.equal(restored.note,'Only A');assert.equal(restored.status,'洽谈中');assert.equal(restored.next_followup,'');
  assert.deepEqual(row(ctx,'crm_links',bLink.id),beforeB);state=await operate(ctx.db,ctx.actor,'state');assert.equal(state.links.length,2);assert.equal(state.archivedLinks.length,0);
}));
test('remove validates project scope, role, ownership and optimistic version',()=>withScreeningDb(async ctx=>{
  const {aLink,b}=await pair(ctx),v={id:aLink.id,project_id:ctx.project.id,version:1};
  await assert.rejects(operate(ctx.db,ctx.actor,'link.archive',{...v,project_id:b.id}),e=>e.status===409);
  await assert.rejects(operate(ctx.db,ctx.viewer,'link.archive',v),e=>e.status===403);
  const stranger=await operate(ctx.db,ctx.admin,'creator.save',{name:'Stranger owned',platform:'YouTube',handle:'stranger'});
  const other=await operate(ctx.db,ctx.admin,'project.save',{name:'Other owner'});
  const otherLink=await operate(ctx.db,ctx.admin,'link.save',{creator_id:stranger.id,project_id:other.id});
  await assert.rejects(operate(ctx.db,ctx.actor,'link.archive',{id:otherLink.id,project_id:other.id,version:1}),e=>e.status===403);
  await assert.rejects(operate(ctx.db,ctx.actor,'link.archive',{...v,version:0}),e=>e.status===409);
  await operate(ctx.db,ctx.actor,'link.archive',v);
  await assert.rejects(operate(ctx.db,ctx.actor,'link.restore',v),e=>e.status===409);
  await assert.rejects(operate(ctx.db,ctx.actor,'link.archive',{...v,version:2}),e=>e.status===409);
  assert.ok(row(ctx,'crm_links',otherLink.id).archived_at===null);
}));
test('project owner can manage a teammate cooperation without taking its ownership or changing shared profile',()=>withScreeningDb(async ctx=>{
  const c=await operate(ctx.db,ctx.admin,'creator.save',{name:'Admin profile',platform:'YouTube',handle:'admin-profile'});
  const l=await operate(ctx.db,ctx.admin,'link.save',{creator_id:c.id,project_id:ctx.project.id});
  await operate(ctx.db,ctx.actor,'link.save',{...row(ctx,'crm_links',l.id),quote:'100'});
  assert.equal(row(ctx,'crm_links',l.id).owner_id,ctx.admin.id);
  await operate(ctx.db,ctx.actor,'link.archive',{id:l.id,project_id:ctx.project.id,version:2});
  await assert.rejects(operate(ctx.db,ctx.actor,'creator.save',{...row(ctx,'crm_creators',c.id),name:'Changed shared'}),e=>e.status===403);
}));
test('project timeline excludes other projects and general communication and paginates within its own scope',()=>withScreeningDb(async ctx=>{
  const {c,b}=await pair(ctx);await activity(ctx,c,b.id,'B must be absent');await activity(ctx,c,null,'General must be absent');
  for(let i=0;i<51;i++)await activity(ctx,c,ctx.project.id,'A '+i);
  const first=await operate(ctx.db,ctx.viewer,'project.activities',{project_id:ctx.project.id});
  assert.equal(first.items.length,50);assert.equal(first.nextOffset,50);assert.ok(first.items.every(a=>a.project_id===ctx.project.id));
  const next=await operate(ctx.db,ctx.viewer,'project.activities',{project_id:ctx.project.id,offset:first.nextOffset});assert.equal(next.items.length,1);assert.equal(next.nextOffset,null);
  assert.equal(new Set([...first.items,...next.items].map(a=>a.id)).size,51);
  await assert.rejects(operate(ctx.db,ctx.actor,'project.activities',{project_id:'missing'}),e=>e.status===404);
}));
test('a concurrent removal blocks a pending project communication insert atomically',()=>withScreeningDb(async ctx=>{
  const {c,aLink}=await pair(ctx),batch=ctx.db.batch;let once=true;
  ctx.db.batch=async statements=>{if(once){once=false;ctx.sqlite.prepare('UPDATE crm_links SET archived_at=?,version=version+1 WHERE id=?').run(new Date().toISOString(),aLink.id);}return batch(statements);};
  await assert.rejects(activity(ctx,c,ctx.project.id,'Must not be written'),e=>e.status===409);
  assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM crm_activities').get().n,0);
}));
test('new profile from project is atomically created and linked only to that project',()=>withScreeningDb(async ctx=>{
  const b=await operate(ctx.db,ctx.actor,'project.save',{name:'Project B'});
  const c=await operate(ctx.db,ctx.actor,'creator.save',{name:'Project-created',platform:'YouTube',handle:'project-new',project_id:ctx.project.id});
  const state=await operate(ctx.db,ctx.actor,'state');assert.equal(c.project_id,ctx.project.id);assert.equal(state.creators.length,1);assert.equal(state.links.length,1);assert.equal(state.links[0].project_id,ctx.project.id);assert.notEqual(state.links[0].project_id,b.id);
  await assert.rejects(operate(ctx.db,ctx.actor,'creator.save',{name:'No project',platform:'YouTube',handle:'invalid-project',project_id:'missing'}));
  assert.equal((await operate(ctx.db,ctx.actor,'state')).creators.length,1);
  ctx.sqlite.exec("CREATE TRIGGER fail_local_link BEFORE INSERT ON crm_links BEGIN SELECT RAISE(ABORT,'synthetic link failure'); END");
  await assert.rejects(operate(ctx.db,ctx.actor,'creator.save',{name:'Must roll back',platform:'YouTube',handle:'rollback',project_id:ctx.project.id}));
  assert.equal((await operate(ctx.db,ctx.actor,'state')).creators.length,1);
}));
