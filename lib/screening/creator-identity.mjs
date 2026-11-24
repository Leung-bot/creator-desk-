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
export function matchCreatorIdentities(rows,body) {
  const canonical=youtubeIdentity(`https://youtube.com/channel/${body.channel.id}`);
  const keys=new Set([canonical,handle(verifiedHandle(body)),...(body.inputAliases||[]).map(youtubeIdentity)].filter(Boolean));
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
export async function readCreatorIdentitySnapshot(db) {
  let json;
  try { json=(await db.prepare(`SELECT ${CREATOR_IDENTITY_SQL} snapshot`).first())?.snapshot; }
  catch { throw new ScreeningError('CRM_IDENTITY_UNAVAILABLE','暂时无法核对团队档案，请刷新后重试。',502); }
  if(typeof json!=='string')throw new ScreeningError('CRM_IDENTITY_UNAVAILABLE','团队档案核对未完成。',502);
  if(new TextEncoder().encode(json).length>POLICY.maxCrmIdentityBytes)throw new ScreeningError('CRM_IDENTITY_LIMIT','团队身份资料超出本次核对范围，请联系管理员处理。',413);
  try { const rows=JSON.parse(json);if(!Array.isArray(rows))throw Error();return {json,rows}; }
  catch { throw new ScreeningError('CRM_IDENTITY_UNAVAILABLE','团队档案核对未完成。',502); }
}
export function assertContactableMatches(snapshot,body,creatorId) {
  const found=matchCreatorIdentities(snapshot.rows,body);
  if(found.items.some(row=>row.do_not_contact))throw new ScreeningError('DO_NOT_CONTACT','此频道的团队档案已标记不再联系。',409);
  if(creatorId&&!found.items.some(row=>row.id===creatorId))throw new ScreeningError('IDENTITY_CONFLICT','频道身份已变化，请重新核对团队档案。',409);
  return found;
}
