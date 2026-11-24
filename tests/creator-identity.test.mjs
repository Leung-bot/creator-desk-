import test from 'node:test';
import assert from 'node:assert/strict';
import { operate } from '../lib/crm.mjs';
import { POLICY } from '../lib/screening/contracts.mjs';
import { CREATOR_IDENTITY_SQL, matchCreatorIdentities, readCreatorIdentitySnapshot, assertContactableMatches } from '../lib/screening/creator-identity.mjs';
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
