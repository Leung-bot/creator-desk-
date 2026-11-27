import test from 'node:test';
import assert from 'node:assert/strict';
import { operate } from '../lib/crm.mjs';
import { POLICY } from '../lib/screening/contracts.mjs';
import { CREATOR_IDENTITY_SQL, SCOPED_CREATOR_IDENTITY_SQL, backfillCreatorIdentities, candidateIdentityKeys, matchCreatorIdentities, readCreatorIdentitySnapshot, readScopedCreatorIdentitySnapshot, assertContactableMatches, verifyCreatorIdentities } from '../lib/screening/creator-identity.mjs';
import { mergeRecall, safeSearchResult } from '../lib/screening/discovery.mjs';
import { withScreeningDb } from './helpers/d1.mjs';

const id='UC'+'Ab'.repeat(11),other='UC'+'Cd'.repeat(11);
const body={channel:{id,handle:'@Creator'},inputAliases:['https://youtube.com/channel/'+id]};
test('shared identity rules preserve canonical precedence, aliases and contradictory handles',()=>{
 const rows=[{id:'canonical',platform:'其他',handle:'other',profile_url:'https://youtube.com/channel/'+id},{id:'handle',platform:'YouTube',handle:'CREATOR',profile_url:''},{id:'conflict',platform:'YouTube',handle:'creator',profile_url:'https://youtube.com/channel/'+other},{id:'foreign',platform:'Instagram',handle:'creator',profile_url:''}];
 const before=structuredClone(rows),found=matchCreatorIdentities(rows,body);
 assert.deepEqual(found.items.map(row=>row.id),['canonical','handle']);assert.deepEqual(found.conflictingIds,['conflict']);assert.deepEqual(rows,before);
 assert.throws(()=>assertContactableMatches({rows:[{...rows[0],do_not_contact:1},rows[1]]},body,'handle'),e=>e.code==='DO_NOT_CONTACT');
 assert.throws(()=>assertContactableMatches({rows},body,'foreign'),e=>e.code==='IDENTITY_CONFLICT');
});
test('complete identity snapshots are deterministic SQL bytes and detect additions, identity edits and deletions',()=>withScreeningDb(async ctx=>{
 const empty=await readCreatorIdentitySnapshot(ctx.db);assert.equal(empty.json,'[]');assert.deepEqual(empty.rows,[]);
 const c=await operate(ctx.db,ctx.admin,'creator.save',{name:'One',platform:'YouTube',handle:'Creator'});
 const before=await readCreatorIdentitySnapshot(ctx.db);assert.equal((await readCreatorIdentitySnapshot(ctx.db)).json,before.json);
 const count=ctx.sqlite.prepare(`SELECT ${CREATOR_IDENTITY_SQL}=? ok`).get(before.json).ok;assert.equal(count,1);
 await operate(ctx.db,ctx.admin,'creator.save',{name:'Two',platform:'其他',profile_url:'https://youtube.com/channel/'+id});
 assert.equal(ctx.sqlite.prepare(`SELECT ${CREATOR_IDENTITY_SQL}=? ok`).get(before.json).ok,0);
 const added=await readCreatorIdentitySnapshot(ctx.db);ctx.sqlite.prepare('UPDATE crm_creators SET do_not_contact=1 WHERE id=?').run(c.id);
 assert.notEqual((await readCreatorIdentitySnapshot(ctx.db)).json,added.json);
 ctx.sqlite.prepare('DELETE FROM crm_creators WHERE id=?').run(c.id);assert.notEqual((await readCreatorIdentitySnapshot(ctx.db)).json,added.json);
}));
test('snapshot UTF-8 limit and database errors are safe and never truncate identity data',async()=>{
 const json=JSON.stringify([{profile_url:'汉'.repeat(Math.ceil(POLICY.maxCrmIdentityBytes/3))}]);
 const db={prepare:()=>({first:async()=>({snapshot:json})})};
 await assert.rejects(readCreatorIdentitySnapshot(db),e=>e.code==='CRM_IDENTITY_LIMIT'&&!e.message.includes('汉'));
 await assert.rejects(readCreatorIdentitySnapshot({prepare(){throw Error('PRIVATE database too big');}}),e=>e.code==='CRM_IDENTITY_UNAVAILABLE'&&!e.message.includes('PRIVATE'));
});
test('recall interleaves queries, merges provenance and drops provider prose before persistence',()=>{
 const a={channelId:id,matchedVideoId:'Video000001',publishedAt:'2026-11-01T00:00:00Z'};
 const result=safeSearchResult({items:[{...a,matchedTitle:'PRIVATE TITLE',query:{key:'SECRET'}},{...a,channelId:other,matchedVideoId:'Video000002'}],returnedVideos:3,raw:'PRIVATE'});
 assert.ok(!JSON.stringify(result).includes('PRIVATE'));assert.ok(!JSON.stringify(result).includes('SECRET'));
 const third='UC'+'Ef'.repeat(11);
 const merged=mergeRecall([{queryId:'q1',attemptId:'a1',...result},{queryId:'q2',attemptId:'a2',items:[{...a,channelId:third},a],returnedVideos:2}]);
 assert.deepEqual(merged.map(row=>row.channelId),[id,third,other]);assert.equal(merged[0].origins.length,2);
});
test('scoped identity snapshots detect matching additions/edits/deletions while ignoring unrelated creators',()=>withScreeningDb(async ctx=>{
 const keys=candidateIdentityKeys(body);
 const empty=await readScopedCreatorIdentitySnapshot(ctx.db,keys);
 assert.equal(empty.json,'[]');assert.deepEqual(empty.rows,[]);
 // Unrelated creator does not perturb scoped snapshot.
 await operate(ctx.db,ctx.admin,'creator.save',{name:'Unrelated',platform:'YouTube',handle:'someone_else',profile_url:'https://youtube.com/channel/'+other});
 assert.equal(ctx.sqlite.prepare(`SELECT ${SCOPED_CREATOR_IDENTITY_SQL}=? ok`).get(empty.keysJson,empty.json).ok,1);
 // Matching creator addition immediately invalidates the empty scoped snapshot.
 const matched=await operate(ctx.db,ctx.admin,'creator.save',{name:'Matched',platform:'YouTube',handle:'Creator'});
 assert.equal(ctx.sqlite.prepare(`SELECT ${SCOPED_CREATOR_IDENTITY_SQL}=? ok`).get(empty.keysJson,empty.json).ok,0);
 const afterAdd=await readScopedCreatorIdentitySnapshot(ctx.db,keys);
 assert.deepEqual(afterAdd.rows.map(r=>r.id),[matched.id]);
 // DNC change and deletion both invalidate the scoped snapshot.
 ctx.sqlite.prepare('UPDATE crm_creators SET do_not_contact=1 WHERE id=?').run(matched.id);
 assert.equal(ctx.sqlite.prepare(`SELECT ${SCOPED_CREATOR_IDENTITY_SQL}=? ok`).get(afterAdd.keysJson,afterAdd.json).ok,0);
 const afterBlock=await readScopedCreatorIdentitySnapshot(ctx.db,keys);
 ctx.sqlite.prepare('DELETE FROM crm_creators WHERE id=?').run(matched.id);
 assert.equal(ctx.sqlite.prepare(`SELECT ${SCOPED_CREATOR_IDENTITY_SQL}=? ok`).get(afterBlock.keysJson,afterBlock.json).ok,0);
}));
test('migration 0004 backfills legacy m.youtube.com, /videos and percent-encoded DNC records without dropping matches',async()=>{
 const { DatabaseSync } = await import('node:sqlite');
 const { readFileSync, readdirSync } = await import('node:fs');
 const sqlite = new DatabaseSync(':memory:');
 sqlite.exec('PRAGMA foreign_keys=ON');
 const files = readdirSync(new URL('../drizzle/', import.meta.url)).filter(f=>f.endsWith('.sql')).sort();
 // Apply only 0000..0003 first to simulate an existing production database before 0004.
 for (const f of files.filter(name => !name.startsWith('0004_'))) {
  sqlite.exec(readFileSync(new URL('../drizzle/' + f, import.meta.url), 'utf8').replaceAll('--> statement-breakpoint', ''));
 }
 const now = new Date().toISOString();
 sqlite.prepare("INSERT INTO crm_members (id,email,user_id,name,role,active,created_at) VALUES ('m1','boss@example.com','u1','Boss','admin',1,?)").run(now);
 const chMobile = 'UC' + 'Mm'.repeat(11);
 const chVideos = 'UC' + 'Vv'.repeat(11);
 const chEncoded = 'UC' + 'Ee'.repeat(11);
 // Legacy creators using m.youtube.com/channel/..., /videos suffix, and percent-encoded handle.
 sqlite.prepare("INSERT INTO crm_creators (id,name,platform,handle,profile_url,owner_id,do_not_contact,refusal_reason,created_at,updated_at) VALUES (?,?,?,?,?,?,1,'DNC',?,?)").run('c-mobile','Mobile DNC','YouTube','',`https://m.youtube.com/channel/${chMobile}`,'m1',now,now);
 sqlite.prepare("INSERT INTO crm_creators (id,name,platform,handle,profile_url,owner_id,do_not_contact,refusal_reason,created_at,updated_at) VALUES (?,?,?,?,?,?,1,'DNC',?,?)").run('c-videos','Videos DNC','其他','',`https://www.youtube.com/channel/${chVideos}/videos`,'m1',now,now);
 sqlite.prepare("INSERT INTO crm_creators (id,name,platform,handle,profile_url,owner_id,do_not_contact,refusal_reason,created_at,updated_at) VALUES (?,?,?,?,?,?,1,'DNC',?,?)").run('c-mhandle','Mobile Handle DNC','YouTube','',`https://m.youtube.com/@LegacyHandle/videos`,'m1',now,now);
 sqlite.prepare("INSERT INTO crm_creators (id,name,platform,handle,profile_url,owner_id,do_not_contact,refusal_reason,created_at,updated_at) VALUES (?,?,?,?,?,?,1,'DNC',?,?)").run('c-encoded','Encoded DNC','YouTube','',`https://youtube.com/@%E4%B8%AD%E6%96%87`,'m1',now,now);

 // Apply migration 0004 now.
 sqlite.exec(readFileSync(new URL('../drizzle/0004_identity_and_indexes.sql', import.meta.url), 'utf8').replaceAll('--> statement-breakpoint', ''));
 const db = {
  prepare(sql){let v=[];return {bind(...a){v=a;return this;},async first(){return sqlite.prepare(sql).get(...v)||null;},async all(){return {results:sqlite.prepare(sql).all(...v)};},async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...v).changes)}};}};},
  async batch(stmts){sqlite.exec('BEGIN');try{const r=[];for(const s of stmts)r.push(await s.run());sqlite.exec('COMMIT');return r;}catch(e){sqlite.exec('ROLLBACK');throw e;}}
 };

 // Immediately after SQL migration 0004 (even before JS backfill), ALL 4 legacy DNC records match!
 for (const [label, candBody, expectedId] of [
  ['m.youtube.com channel', { channel: { id: chMobile, handle: '' }, inputAliases: [] }, 'c-mobile'],
  ['www /videos channel', { channel: { id: chVideos, handle: '' }, inputAliases: [] }, 'c-videos'],
  ['m.youtube.com @handle/videos', { channel: { id: 'UC' + 'Zz'.repeat(11), handle: '@legacyhandle' }, inputAliases: [] }, 'c-mhandle'],
  ['percent-encoded @handle', { channel: { id: chEncoded, handle: '@中文' }, inputAliases: [] }, 'c-encoded'],
 ]) {
  const snap = await readScopedCreatorIdentitySnapshot(db, candidateIdentityKeys(candBody));
  const found = matchCreatorIdentities(snap.rows, candBody);
  assert.deepEqual(found.items.map(r => r.id), [expectedId], `${label} must remain matched after 0004`);
  assert.throws(() => assertContactableMatches(snap, candBody), e => e.code === 'DO_NOT_CONTACT');
 }

 // Explicit JS backfill indexes even the percent-encoded URL and passes verification cleanly.
 const verified = await backfillCreatorIdentities(db);
 assert.equal(verified.complete, true);
 assert.equal(verified.missing.length, 0);
 assert.equal(verified.extra.length, 0);
 assert.equal((await verifyCreatorIdentities(db)).complete, true);
 sqlite.close();
});
