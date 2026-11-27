import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {authenticate,operate,CrmError} from '../lib/crm.mjs';
import {parseCSV,csvText} from '../public/crm-csv.mjs';
let db,sqlite,admin,alice,bob;
function adapter(sqlite){return {prepare(sql){let values=[];return {bind(...args){values=args;return this;},async first(){return sqlite.prepare(sql).get(...values)||null;},async all(){return {results:sqlite.prepare(sql).all(...values)};},async run(){const r=sqlite.prepare(sql).run(...values);return {meta:{changes:Number(r.changes)}};}};},async batch(statements){sqlite.exec('BEGIN');try{const r=[];for(const s of statements)r.push(await s.run());sqlite.exec('COMMIT');return r;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};}
beforeEach(async()=>{sqlite=new DatabaseSync(':memory:');sqlite.exec('PRAGMA foreign_keys=ON');for(const f of readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())sqlite.exec(readFileSync('drizzle/'+f,'utf8').replaceAll('--> statement-breakpoint',''));db=adapter(sqlite);admin=await authenticate(db,{userId:'admin',email:'boss@example.com',displayName:'Boss'},'boss@example.com');await operate(db,admin,'member.save',{email:'alice@example.com',name:'Alice',role:'member'});await operate(db,admin,'member.save',{email:'bob@example.com',name:'Bob',role:'viewer'});alice=await authenticate(db,{userId:'alice',email:'alice@example.com'},'boss@example.com');bob=await authenticate(db,{userId:'bob',email:'bob@example.com'},'boss@example.com');});
const create=()=>operate(db,alice,'creator.save',{name:'Alex',platform:'YouTube',handle:'@Alex',email:'alex@example.com'});
const rejection=(fn,status)=>assert.rejects(fn,e=>e instanceof CrmError&&e.status===status);
test('membership rejects anonymous and uninvited users; viewers cannot write; admins cannot remove own access',async()=>{await rejection(()=>authenticate(db,null,'boss@example.com'),401);await rejection(()=>authenticate(db,{userId:'x',email:'x@example.com'},'boss@example.com'),403);await rejection(()=>operate(db,bob,'creator.save',{}),403);await rejection(()=>operate(db,admin,'member.save',{email:'boss@example.com',name:'Boss',role:'viewer'}),400);});
test('creator duplicate checks span team, normalize accounts and return existing owner',async()=>{const c=await create();await assert.rejects(()=>operate(db,admin,'creator.save',{name:'Other',platform:'YouTube',handle:'ALEX'}),e=>e.status===409&&e.details.duplicates[0].id===c.id);assert.equal((await operate(db,admin,'state')).creators.length,1);});
test('members edit only own records and stale versions cannot overwrite newer data',async()=>{const c=await operate(db,admin,'creator.save',{name:'Boss creator',handle:'boss',platform:'TikTok'});await rejection(()=>operate(db,alice,'creator.save',{id:c.id,version:1,name:'Changed',handle:'boss',platform:'TikTok'}),403);const mine=await create();await operate(db,alice,'creator.save',{id:mine.id,version:1,name:'New name',platform:'YouTube',handle:'alex'});await rejection(()=>operate(db,alice,'creator.save',{id:mine.id,version:1,name:'Old name',platform:'YouTube',handle:'alex'}),409);assert.equal((await operate(db,admin,'state')).creators.find(x=>x.id===mine.id).name,'New name');});
test('one creator participates in multiple projects without overwriting project states',async()=>{const c=await create();const p1=await operate(db,alice,'project.save',{name:'Project one'});const p2=await operate(db,alice,'project.save',{name:'Project two'});await operate(db,alice,'link.save',{creator_id:c.id,project_id:p1.id,status:'洽谈中',quote:'800'});await operate(db,alice,'link.save',{creator_id:c.id,project_id:p2.id,status:'待联系'});const s=await operate(db,alice,'state');assert.equal(s.creators.length,1);assert.deepEqual(s.links.map(l=>l.status).sort(),['待联系','洽谈中']);});
test('manual replies mark pending review, do-not-contact clears followups and blocks outbound',async()=>{const c=await create();const p=await operate(db,alice,'project.save',{name:'Project'});await operate(db,alice,'link.save',{creator_id:c.id,project_id:p.id,next_followup:'2026-12-01'});const record={creator_id:c.id,project_id:p.id,body:'Actual reply summary',occurred_at:new Date().toISOString()};await operate(db,alice,'activity.create',{...record,kind:'inbound'});assert.equal((await operate(db,alice,'state')).links[0].status,'待处理');await operate(db,alice,'creator.block',{id:c.id,version:1,reason:'Asked to stop'});let s=await operate(db,alice,'state');assert.equal(s.links[0].next_followup,'');await rejection(()=>operate(db,alice,'activity.create',{...record,kind:'outbound'}),400);await rejection(()=>operate(db,alice,'link.save',{...s.links[0],next_followup:'2026-12-01'}),400);await operate(db,alice,'activity.create',{...record,kind:'note'});await rejection(()=>operate(db,alice,'creator.block',{id:c.id,version:2,block:false,reason:'resume'}),403);});
test('export requires admin, includes activities, and delete removes content but retains audit event',async()=>{const c=await create();await operate(db,alice,'activity.create',{creator_id:c.id,kind:'note',body:'Private business note',occurred_at:new Date().toISOString()});await rejection(()=>operate(db,alice,'export'),403);const backup=await operate(db,admin,'export');assert.equal(backup.activities.length,1);await operate(db,admin,'creator.delete',{id:c.id,confirm:'Alex'});assert.equal((await operate(db,admin,'state')).creators.length,0);assert.equal((await operate(db,admin,'activities',{creator_id:c.id}).catch(e=>({status:e.status}))).status,404);assert.ok((await operate(db,admin,'audit')).items.some(x=>x.action==='delete'));});
test('CSV supports quoted newlines and multilingual headers; exports neutralize formulas',()=>{const rows=parseCSV('\uFEFF达人名称,平台账号,备注\r\n"Alex, Jr",alex,"line1\nline2"');assert.equal(rows[0].name,'Alex, Jr');assert.equal(rows[0].note,'line1\nline2');assert.ok(csvText([['=WEBSERVICE("x")','@alex']]).includes("'=WEBSERVICE"));assert.throws(()=>parseCSV('name\n"unfinished'));});
test('import skips duplicates and reports invalid rows without replacing existing data',async()=>{await create();const r=await operate(db,alice,'import',{rows:[{name:'Again',platform:'YouTube',handle:'alex'},{name:'New',platform:'TikTok',handle:'new'},{name:'No identity'}]});assert.deepEqual(r.items.map(x=>x.status),['duplicate','created','error']);assert.equal((await operate(db,admin,'state')).creators.length,2);});
test('a concurrent update cannot clear followups or append a false audit entry on stale write',async()=>{const c=await create(),p=await operate(db,alice,'project.save',{name:'Project'});await operate(db,alice,'link.save',{creator_id:c.id,project_id:p.id,next_followup:'2026-12-01'});const realBatch=db.batch;let intercept=true;db.batch=async statements=>{if(intercept){intercept=false;sqlite.prepare('UPDATE crm_creators SET version=version+1 WHERE id=?').run(c.id);}return realBatch(statements);};await rejection(()=>operate(db,alice,'creator.block',{id:c.id,version:1,reason:'Stop'}),409);const state=await operate(db,alice,'state');assert.equal(state.links[0].next_followup,'2026-12-01');assert.equal(state.creators[0].do_not_contact,0);});
test('a no-contact flag set between read and insert blocks outbound atomically',async()=>{const c=await create(),realBatch=db.batch;let intercept=true;db.batch=async statements=>{if(intercept){intercept=false;sqlite.prepare('UPDATE crm_creators SET do_not_contact=1,version=version+1 WHERE id=?').run(c.id);}return realBatch(statements);};await rejection(()=>operate(db,alice,'activity.create',{creator_id:c.id,kind:'outbound',body:'Attempted outbound',occurred_at:new Date().toISOString()}),409);assert.equal((await operate(db,alice,'activities',{creator_id:c.id})).items.length,0);});
test('export.csv_audit requires admin, logs audit entry, and does not query workspace tables',async()=>{
  await create();
  await rejection(()=>operate(db,alice,'export.csv_audit'),403);
  await rejection(()=>operate(db,bob,'export.csv_audit'),403);
  const queries=[];
  const realPrepare=db.prepare.bind(db);
  const trackedDb={...db,prepare(sql){queries.push(sql);return realPrepare(sql);}};
  const res=await operate(trackedDb,admin,'export.csv_audit');
  assert.equal(res.audited,true);
  assert.equal(typeof res.exportedAt,'string');
  assert.equal(queries.length,1);
  assert.match(queries[0],/^INSERT INTO crm_audit\b/);
  assert.ok((await operate(db,admin,'audit')).items.some(x=>x.action==='export'&&x.entity_id==='csv'));
});
test('authenticate handles missing/changed INITIAL_ADMIN_EMAIL safely for empty and initialized databases',async()=>{
  // Empty DB without INITIAL_ADMIN_EMAIL returns 503 initialization guidance.
  const freshSqlite=new DatabaseSync(':memory:');
  freshSqlite.exec('PRAGMA foreign_keys=ON');
  for(const f of readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())freshSqlite.exec(readFileSync('drizzle/'+f,'utf8').replaceAll('--> statement-breakpoint',''));
  const freshDb=adapter(freshSqlite);
  await rejection(()=>authenticate(freshDb,{userId:'u1',email:'first@example.com'},''),503);
  await rejection(()=>authenticate(freshDb,{userId:'u1',email:'first@example.com'},'not-an-email'),503);
  // Setting INITIAL_ADMIN_EMAIL bootstraps the first admin.
  const firstAdmin=await authenticate(freshDb,{userId:'u1',email:'first@example.com',displayName:'First Admin'},'FIRST@example.com');
  assert.equal(firstAdmin.role,'admin');
  // Once an active admin exists, missing or changed INITIAL_ADMIN_EMAIL keeps existing members working
  // and rejects uninvited accounts with 403 rather than 503.
  const again=await authenticate(freshDb,{userId:'u1',email:'first@example.com'},'');
  assert.equal(again.id,firstAdmin.id);
  await rejection(()=>authenticate(freshDb,{userId:'u2',email:'stranger@example.com'},''),403);
  freshSqlite.close();
});
test('import handles in-batch duplicates and falls back safely on concurrent UNIQUE conflicts without losing valid rows',async()=>{
  const realBatch=db.batch;let raced=false;
  db.batch=async statements=>{
    if(!raced&&statements.length>4){
      raced=true;
      // Simulate a colleague inserting row 2 concurrently right before the batch commits.
      sqlite.prepare("INSERT INTO crm_creators (id,name,platform,handle,profile_url,email,owner_id,created_at,updated_at) VALUES ('race-c','Raced','TikTok','race_handle','','',?,?,?)").run(admin.id,new Date().toISOString(),new Date().toISOString());
    }
    return realBatch(statements);
  };
  const r=await operate(db,alice,'import',{rows:[
    {name:'First',platform:'YouTube',handle:'first_one'},
    {name:'Raced Row',platform:'TikTok',handle:'race_handle'},
    {name:'In-Batch Dup',platform:'YouTube',handle:'first_one'},
    {name:'Missing Identity'},
    {name:'Last Valid',platform:'Instagram',handle:'last_valid'}
  ]});
  assert.equal(raced,true);
  assert.deepEqual(r.items.map(x=>x.status),['created','duplicate','duplicate','error','created']);
  assert.equal((await operate(db,admin,'state')).creators.length,3);
  // Regression: in-batch duplicate after rollback must reference the real committed ID, not a rolled-back pre-allocated ID.
  assert.equal(r.items[2].duplicates[0].id,r.items[0].id);
  assert.ok(sqlite.prepare('SELECT id FROM crm_creators WHERE id=?').get(r.items[2].duplicates[0].id));
});
