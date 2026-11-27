import test from 'node:test';
import assert from 'node:assert/strict';
import { withScreeningDb } from './helpers/d1.mjs';
import { exportFullBackup,handleBackupRequest,BACKUP_TABLES } from '../lib/backup.mjs';
import { operate } from '../lib/crm.mjs';
import { createRun, confirmDiscovery, claimStep, reserveSearch } from '../lib/screening/store.mjs';
import { randomSecret,seal } from '../lib/gmail.mjs';
function snapshotDb(ctx){return {...ctx.db,async batch(statements){ctx.sqlite.exec('BEGIN');try{const result=[];for(const s of statements)result.push(await s.all());ctx.sqlite.exec('COMMIT');return result;}catch(e){ctx.sqlite.exec('ROLLBACK');throw e;}}};}
async function mailFixture(ctx){
  const key=randomSecret(),c=await operate(ctx.db,ctx.admin,'creator.save',{name:'Synthetic contact',platform:'YouTube',handle:'backup-test'}),time=new Date().toISOString();
  for(const [id,owner] of [['mine',ctx.admin.id],['other',ctx.actor.id]]){
    ctx.sqlite.prepare('INSERT INTO crm_mailboxes (id,owner_id,email,token_cipher,scopes,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id,owner,id+'@example.test','TOKEN_NOT_FOR_BACKUP','scope',time,time);
    const payload=await seal({subject:id+' subject',body:id+' readable body'},key,'message:'+id+':provider-'+id);
    ctx.sqlite.prepare('INSERT INTO crm_mail_messages (id,mailbox_id,creator_id,provider_id,thread_id,kind,payload_cipher,occurred_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run('message-'+id,id,c.id,'provider-'+id,'thread','inbound',payload,time,time);
  }
  const cipher=await seal({subject:'My draft',body:'Saved draft body'},key,'draft:my-draft');
  ctx.sqlite.prepare('INSERT INTO crm_mail_drafts (id,mailbox_id,creator_id,payload_cipher,created_at,updated_at) VALUES (?,?,?,?,?,?)').run('my-draft','mine',c.id,cipher,time,time);
  return key;
}
test('full backup rejects anonymous, ordinary members, viewers and stale admin roles',()=>withScreeningDb(async ctx=>{
  for(const [actor,status] of [[null,401],[ctx.actor,403],[ctx.viewer,403]])await assert.rejects(exportFullBackup(snapshotDb(ctx),actor),e=>e.status===status);
  ctx.sqlite.prepare("UPDATE crm_members SET role='viewer' WHERE id=?").run(ctx.admin.id);await assert.rejects(exportFullBackup(snapshotDb(ctx),ctx.admin),e=>e.status===403);
}));
test('full backup keeps long AI evidence, events and all persistent rows without modifying source data',()=>withScreeningDb(async ctx=>{
  const run=await createRun(ctx.db,ctx.actor,{project_id:ctx.project.id,request_id:crypto.randomUUID(),input_text:'@backup-fixture',mode:'demo'});
  const body=JSON.stringify({evidence:{docs:[{id:'long',text:'original evidence '.repeat(3000)}]},assessment:{reason:'Preserve original'}});
  ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(body,run.candidates[0].id);
  const before=ctx.sqlite.prepare('SELECT total_changes() n').get().n,result=await exportFullBackup(snapshotDb(ctx),ctx.admin,{siteId:'test'});
  assert.equal(result.tables.screening_candidates[0].body_json,body);assert.equal(result.tables.screening_runs[0].id,run.id);assert.equal(result.coverage.untruncated,true);
  assert.deepEqual(Object.keys(result.tables),BACKUP_TABLES);assert.equal(ctx.sqlite.prepare('SELECT total_changes() n').get().n,before);
}));
test('backup preserves zero-candidate discovery and its reserved search without changing schema or source rows',()=>withScreeningDb(async ctx=>{
 let r=await createRun(ctx.db,ctx.actor,{project_id:ctx.project.id,request_id:crypto.randomUUID(),mode:'live',sourceType:'discover'});
 const rubric={product:'Speaker',content_goal:'Outdoor review',target_markets:[],target_languages:[],explicit_requirements:[],unknowns:[]};
 r=await confirmDiscovery(ctx.db,ctx.actor,{runId:r.id,version:r.version,rubric,searchPlan:{queries:[{q:'speaker review'}],rationale:'产品评测'}});
 const lease=await claimStep(ctx.db,ctx.actor,{runId:r.id,version:r.version,kind:'discover'});
 await reserveSearch(ctx.db,ctx.actor,{runId:r.id,leaseToken:lease.leaseToken,queryId:lease.discoveryStep.queryId});
 const before=ctx.sqlite.prepare('SELECT * FROM screening_runs WHERE id=?').get(r.id),changes=ctx.sqlite.prepare('SELECT total_changes() n').get().n;
 const backup=await exportFullBackup(snapshotDb(ctx),ctx.admin),saved=backup.tables.screening_runs.find(row=>row.id===r.id);
 assert.deepEqual({...saved},{...before});assert.equal(JSON.parse(saved.settings_json).discovery.attempts[0].state,'reserved');assert.equal(backup.tables.screening_candidates.length,0);
 assert.equal(backup.schema_migration,'0004_identity_and_indexes');assert.equal(ctx.sqlite.prepare('SELECT total_changes() n').get().n,changes);
}));
test('backup excludes login credentials and exports readable mail only for the requesting owner',()=>withScreeningDb(async ctx=>{
  const key=await mailFixture(ctx),result=await exportFullBackup(snapshotDb(ctx),ctx.admin,{encryptionKey:key}),serialized=JSON.stringify(result);
  assert.ok(!serialized.includes(key));assert.ok(!serialized.includes('TOKEN_NOT_FOR_BACKUP'));assert.ok(!result.tables.crm_mail_oauth_states);
  assert.equal(result.tables.crm_mail_messages.length,2);assert.equal(result.portable_mail.messages.length,1);assert.equal(result.portable_mail.messages[0].payload.body,'mine readable body');
  assert.ok(!serialized.includes('other readable body'));assert.equal(result.portable_mail.drafts[0].payload.body,'Saved draft body');
  assert.ok(result.tables.crm_mailboxes.every(m=>m.status==='reauthorize'&&m.token_cipher===''));
}));
test('missing or wrong mail encryption keys are explicitly reported without losing raw records',()=>withScreeningDb(async ctx=>{
  await mailFixture(ctx);
  for(const key of ['',randomSecret()]){const r=await exportFullBackup(snapshotDb(ctx),ctx.admin,{encryptionKey:key});assert.equal(r.coverage.portable_mail_complete_for_exporter,false);assert.equal(r.portable_mail.errors.length,2);assert.equal(r.tables.crm_mail_messages.length,2);}
}));
test('backup download is private, non-cacheable and uses attachment headers',()=>withScreeningDb(async ctx=>{
  const context={db:snapshotDb(ctx),actor:ctx.admin},r=await handleBackupRequest(new Request('https://example.test/api/backup'),context);
  assert.equal(r.status,200);assert.match(r.headers.get('Content-Disposition'),/attachment; filename="CreatorDesk-full-backup-/);assert.equal(r.headers.get('Cache-Control'),'private, no-store');assert.equal((await r.json()).format,'creatordesk-full-backup-v1');
  assert.equal((await handleBackupRequest(new Request('https://example.test/api/backup',{method:'POST'}),context)).status,405);
}));
