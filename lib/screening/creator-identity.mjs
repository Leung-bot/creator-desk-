import { POLICY, ScreeningError } from './contracts.mjs';
import { parseYouTubeInput } from '../../public/screening-input.mjs';

export function youtubeIdentity(value) {
  try { const parsed=parseYouTubeInput(value);return parsed.kind==='video'?null:parsed.key; }
  catch { return null; }
}
const handle=value=>youtubeIdentity(typeof value==='string'&&value?(value.startsWith('@')?value:'@'+value):'');
export function verifiedHandle(body) {
  const values=[typeof body.channel?.handle==='string'&&body.channel.handle.startsWith('@')?body.channel.handle:'',...(body.inputAliases||[])];
  for(const value of values){const key=youtubeIdentity(value);if(key?.startsWith('handle:'))return key.slice(7);}
  return '';
}
export function creatorIdentityKeys(row) {
  const keys=new Set();
  const profile=youtubeIdentity(row?.profile_url);
  if(profile?.startsWith('channel:'))keys.add(profile);
  if(row?.platform==='YouTube'){
    if(profile)keys.add(profile);
    const h=handle(row.handle);
    if(h)keys.add(h);
  }
  return [...keys].sort();
}
export function candidateIdentityKeys(body) {
  const canonical=body?.channel?.id?youtubeIdentity(`https://youtube.com/channel/${body.channel.id}`):null;
  const keys=new Set([canonical,handle(verifiedHandle(body||{})),...(body?.inputAliases||[]).map(youtubeIdentity)].filter(Boolean));
  return [...keys].sort();
}
export function discoveryIdentityKeys(manifest) {
  const d=manifest?.discovery||{};
  const keys=new Set();
  for(const search of d.searches||[])for(const item of search.items||[]){
    const canonical=youtubeIdentity(`https://youtube.com/channel/${item.channelId}`);
    if(canonical)keys.add(canonical);
  }
  for(const summary of d.summaries||[]){
    const canonical=youtubeIdentity(`https://youtube.com/channel/${summary.id}`);
    if(canonical)keys.add(canonical);
    const h=handle(summary.handle);
    if(h)keys.add(h);
  }
  for(const row of d.frozen||[]){
    const canonical=youtubeIdentity(`https://youtube.com/channel/${row.channelId}`);
    if(canonical)keys.add(canonical);
    const h=handle(row.handle);
    if(h)keys.add(h);
  }
  return [...keys].sort();
}
export function matchCreatorIdentities(rows,body) {
  const canonical=youtubeIdentity(`https://youtube.com/channel/${body.channel.id}`);
  const keys=new Set(candidateIdentityKeys(body));
  const conflictingIds=[];
  const items=rows.filter(row=>{
    const profile=youtubeIdentity(row.profile_url);
    const handleMatch=row.platform==='YouTube'&&(keys.has(profile)||keys.has(handle(row.handle)));
    if(profile?.startsWith('channel:')){
      if(profile===canonical)return true;
      if(handleMatch)conflictingIds.push(row.id);
      return false;
    }
    return handleMatch;
  });
  return {items,conflictingIds};
}

// Compare this exact SQL string, not a JavaScript reserialization. Detects added
// matches as well as changes/deletions; it is never stored in a run or an event.
export const CREATOR_IDENTITY_SQL = `(SELECT json_group_array(json_object('id',id,'platform',platform,'handle',handle,'profile_url',profile_url,'do_not_contact',do_not_contact,'version',version)) FROM (SELECT id,platform,handle,profile_url,do_not_contact,version FROM crm_creators ORDER BY id))`;
// Scoped identity snapshot over the indexed crm_creator_identities table. Preserves
// phantom-insert DNC / alias-change / deletion protection for the exact candidate key
// set without scanning or serializing unrelated creators in crm_creators. Any legacy
// row containing percent-encoding is also included so URL-encoded handles cannot be missed
// before an explicit JS backfill finishes.
export const SCOPED_CREATOR_IDENTITY_SQL = `(SELECT json_group_array(json_object('id',id,'platform',platform,'handle',handle,'profile_url',profile_url,'do_not_contact',do_not_contact,'version',version)) FROM (SELECT DISTINCT c.id,c.platform,c.handle,c.profile_url,c.do_not_contact,c.version FROM crm_creators c WHERE c.id IN (SELECT i.creator_id FROM crm_creator_identities i WHERE i.identity_key IN (SELECT value FROM json_each(?)) UNION SELECT u.id FROM crm_creators u WHERE instr(u.profile_url,'%')>0 OR (u.platform='YouTube' AND instr(u.handle,'%')>0)) ORDER BY c.id))`;
function parseIdentitySnapshot(json) {
  if(typeof json!=='string')throw new ScreeningError('CRM_IDENTITY_UNAVAILABLE','团队档案核对未完成。',502);
  if(new TextEncoder().encode(json).length>POLICY.maxCrmIdentityBytes)throw new ScreeningError('CRM_IDENTITY_LIMIT','团队身份资料超出本次核对范围，请联系管理员处理。',413);
  try { const rows=JSON.parse(json);if(!Array.isArray(rows))throw Error();return {json,rows}; }
  catch { throw new ScreeningError('CRM_IDENTITY_UNAVAILABLE','团队档案核对未完成。',502); }
}
export async function readCreatorIdentitySnapshot(db) {
  let json;
  try { json=(await db.prepare(`SELECT ${CREATOR_IDENTITY_SQL} snapshot`).first())?.snapshot; }
  catch { throw new ScreeningError('CRM_IDENTITY_UNAVAILABLE','暂时无法核对团队档案，请刷新后重试。',502); }
  return parseIdentitySnapshot(json);
}
export async function readScopedCreatorIdentitySnapshot(db,rawKeys=[]) {
  const keys=[...new Set((rawKeys||[]).filter(k=>typeof k==='string'&&k))].sort();
  const keysJson=JSON.stringify(keys);
  if(!keys.length)return {keys,keysJson,json:'[]',rows:[]};
  let json;
  try { json=(await db.prepare(`SELECT ${SCOPED_CREATOR_IDENTITY_SQL} snapshot`).bind(keysJson).first())?.snapshot; }
  catch { throw new ScreeningError('CRM_IDENTITY_UNAVAILABLE','暂时无法核对团队档案，请刷新后重试。',502); }
  return {keys,keysJson,...parseIdentitySnapshot(json)};
}
// Backfill and verify crm_creator_identities using the exact JS parseYouTubeInput rules.
export async function verifyCreatorIdentities(db) {
  const creators=(await db.prepare('SELECT id,platform,handle,profile_url FROM crm_creators ORDER BY id').all()).results;
  const indexed=(await db.prepare('SELECT identity_key,creator_id FROM crm_creator_identities ORDER BY identity_key,creator_id').all()).results;
  const expected=new Set(),actual=new Set(indexed.map(r=>r.identity_key+'\0'+r.creator_id));
  for(const row of creators)for(const key of creatorIdentityKeys(row))expected.add(key+'\0'+row.id);
  const missing=[...expected].filter(k=>!actual.has(k)).map(k=>{const [identityKey,creatorId]=k.split('\0');return {identityKey,creatorId};});
  const extra=[...actual].filter(k=>!expected.has(k)).map(k=>{const [identityKey,creatorId]=k.split('\0');return {identityKey,creatorId};});
  return {complete:missing.length===0&&extra.length===0,creators:creators.length,expected:expected.size,indexed:actual.size,missing,extra};
}
export async function backfillCreatorIdentities(db) {
  const diff=await verifyCreatorIdentities(db);
  const statements=[];
  for(const row of diff.missing)statements.push(db.prepare('INSERT OR IGNORE INTO crm_creator_identities (identity_key,creator_id) VALUES (?,?)').bind(row.identityKey,row.creatorId));
  for(const row of diff.extra)statements.push(db.prepare('DELETE FROM crm_creator_identities WHERE identity_key=? AND creator_id=?').bind(row.identityKey,row.creatorId));
  for(let start=0;start<statements.length;start+=100)await db.batch(statements.slice(start,start+100));
  return verifyCreatorIdentities(db);
}
export function assertContactableMatches(snapshot,body,creatorId) {
  const found=matchCreatorIdentities(snapshot.rows,body);
  if(found.items.some(row=>row.do_not_contact))throw new ScreeningError('DO_NOT_CONTACT','此频道的团队档案已标记不再联系。',409);
  if(creatorId&&!found.items.some(row=>row.id===creatorId))throw new ScreeningError('IDENTITY_CONFLICT','频道身份已变化，请重新核对团队档案。',409);
  return found;
}
