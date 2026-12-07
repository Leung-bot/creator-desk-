import { IntegrationError, VERIFICATION_COOLDOWN_MS } from './contracts.mjs';

export const readConnection = (db, ownerId, provider) => db.prepare('SELECT * FROM crm_provider_connections WHERE owner_id=? AND provider=?').bind(ownerId, provider).first();
export async function ensureConnection(db, ownerId, provider, timestamp) {
  await db.prepare('INSERT OR IGNORE INTO crm_provider_connections (id,owner_id,provider,created_at,updated_at) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(),ownerId,provider,timestamp,timestamp).run();
  return readConnection(db,ownerId,provider);
}
export function checkVersion(row, expectedVersion) { if ((row?.version ?? 0) !== expectedVersion) throw new IntegrationError('CONFLICT',409); }
export async function acquireVerification(db, ownerId, now) {
  const result=await db.prepare('UPDATE crm_members SET api_verification_after=? WHERE id=? AND active=1 AND api_verification_after<=?').bind(now+VERIFICATION_COOLDOWN_MS,ownerId,now).run();
  if(result.meta.changes!==1){const member=await db.prepare('SELECT api_verification_after FROM crm_members WHERE id=? AND active=1').bind(ownerId).first();if(!member)throw new IntegrationError('FORBIDDEN',403);throw new IntegrationError('RATE_LIMITED',429,{retryAfter:Math.max(1,Math.ceil((member.api_verification_after-now)/1000))});}
}
async function changeWithAudit(db, ownerId, row, action, write, timestamp) {
  const audit=db.prepare('INSERT INTO crm_audit (id,actor_id,action,entity_type,entity_id,summary,created_at) VALUES (?,CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?,?)').bind(crypto.randomUUID(),ownerId,action,'provider_connection',row.id,`${row.provider}: ${action}`,timestamp);
  try { const results=await db.batch([write,audit]);if(results[0].meta.changes!==1)throw new IntegrationError('CONFLICT',409); }
  catch(error){if(error instanceof IntegrationError)throw error;if(String(error?.message).includes('crm_audit.actor_id'))throw new IntegrationError('CONFLICT',409);throw error;}
  return readConnection(db,ownerId,row.provider);
}
export function saveVerified(db, ownerId, row, {cipher,cipherKeyId,model,keyHint,checks},timestamp) {
  const write=db.prepare("UPDATE crm_provider_connections SET credential_cipher=?,cipher_key_id=?,model_id=?,key_hint=?,status='verified',credential_revision=credential_revision+1,version=version+1,verified_at=?,verified_for_revision=credential_revision+1,last_error_code='',verification_json=?,updated_at=? WHERE id=? AND owner_id=? AND version=?").bind(cipher,cipherKeyId,model,keyHint,timestamp,JSON.stringify(checks),timestamp,row.id,ownerId,row.version);
  return changeWithAudit(db,ownerId,row,'connect',write,timestamp);
}
export function finishVerification(db,ownerId,row,{checks,errorCode=''},timestamp){
  const write=db.prepare('UPDATE crm_provider_connections SET status=?,version=version+1,verified_at=?,verified_for_revision=?,last_error_code=?,verification_json=?,updated_at=? WHERE id=? AND owner_id=? AND version=? AND credential_revision=? AND credential_cipher IS NOT NULL').bind(errorCode?'needs_attention':'verified',timestamp,row.credential_revision,errorCode,JSON.stringify(checks||{}),timestamp,row.id,ownerId,row.version,row.credential_revision);
  return changeWithAudit(db,ownerId,row,'verify',write,timestamp);
}
export async function disconnect(db,ownerId,provider,expectedVersion,timestamp){
  const row=await ensureConnection(db,ownerId,provider,timestamp);
  if(row.status==='disconnected'&&row.credential_revision>0)return row;
  checkVersion(row,expectedVersion);
  const write=db.prepare("UPDATE crm_provider_connections SET credential_cipher=NULL,cipher_key_id=NULL,model_id='',key_hint='',status='disconnected',credential_revision=credential_revision+1,version=version+1,verified_at=NULL,verified_for_revision=NULL,last_error_code='',verification_json='{}',updated_at=? WHERE id=? AND owner_id=? AND version=?").bind(timestamp,row.id,ownerId,row.version);
  return changeWithAudit(db,ownerId,row,'disconnect',write,timestamp);
}
export function publicConnection(provider,row){
  const checks=row?JSON.parse(row.verification_json):{};
  return {provider,id:row?.id??null,status:row?.status??'missing',version:row?.version??0,credentialRevision:row?.credential_revision??0,keyHint:row?.key_hint??'',model:row?.model_id??'',verifiedAt:row?.verified_at??null,errorCode:row?.last_error_code??'',checks,source:'personal'};
}
