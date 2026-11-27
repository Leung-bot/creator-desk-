import { CrmError } from './crm.mjs';
import { unseal } from './gmail.mjs';

export const BACKUP_TABLES = ['crm_members','crm_projects','crm_creators','crm_creator_identities','crm_links','crm_activities','crm_audit','crm_mailboxes','crm_mail_messages','crm_mail_drafts','screening_runs','screening_candidates','screening_events'];
const LIMIT = 10000;
const responseHeaders = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};

export async function exportFullBackup(db,actor,{encryptionKey='',siteId=''}={}) {
  if(!actor?.id)throw new CrmError('请先登录工作台。',401);
  if(actor.role!=='admin')throw new CrmError('完整备份需要管理员权限。',403);
  const member=await db.prepare('SELECT id,role,active FROM crm_members WHERE id=?').bind(actor.id).first();
  if(!member?.active||member.role!=='admin')throw new CrmError('管理员权限已变化，请重新登录。',403);
  const started=new Date().toISOString();
  // Static table allowlist; one read-only D1 batch, without model/UI projections.
  // Access/refresh tokens and OAuth verifiers are deliberately never selected.
  const batch=await db.batch(BACKUP_TABLES.map(table=>db.prepare(`SELECT ${table==='crm_mailboxes'?'id,owner_id,provider,email,scopes,status,last_sync,last_error,created_at,updated_at':'*'} FROM ${table} ORDER BY ${table==='crm_creator_identities'?'identity_key,creator_id':'id'} LIMIT ${LIMIT+1}`)));
  const tables={};
  BACKUP_TABLES.forEach((table,i)=>{
    if(!Array.isArray(batch[i]?.results))throw new CrmError('数据库备份读取未完成，请重试。',503);
    if(batch[i].results.length>LIMIT)throw new CrmError('数据量超出网页备份范围，请使用数据库快照导出；本次未生成截断备份。',413);
    tables[table]=batch[i].results;
  });
  if(!tables.crm_members.some(m=>m.id===actor.id&&m.active&&m.role==='admin'))throw new CrmError('管理员权限已变化，请重新登录。',403);
  const mine=new Set(tables.crm_mailboxes.filter(m=>m.owner_id===actor.id).map(m=>m.id));
  const portable={owner_member_id:actor.id,messages:[],drafts:[],errors:[]};
  for(const [table,kind] of [['crm_mail_messages','messages'],['crm_mail_drafts','drafts']]){
    for(const row of tables[table].filter(row=>mine.has(row.mailbox_id))){
      if(!encryptionKey){portable.errors.push({table,id:row.id,code:'missing_encryption_key'});continue;}
      try{const context=kind==='messages'?`message:${row.mailbox_id}:${row.provider_id}`:`draft:${row.id}`;portable[kind].push({id:row.id,mailbox_id:row.mailbox_id,payload:await unseal(row.payload_cipher,encryptionKey,context)});}
      catch{portable.errors.push({table,id:row.id,code:'decryption_failed'});}
    }
  }
  tables.crm_mailboxes=tables.crm_mailboxes.map(m=>({...m,token_cipher:'',status:'reauthorize',sync_cursor:null,sync_lock:null,sync_lock_until:0}));
  return {
    format:'creatordesk-full-backup-v1',site_id:siteId,captured_started_at:started,captured_at:new Date().toISOString(),schema_migration:'0004_identity_and_indexes',
    consistency:'single_read_only_d1_batch',tables,portable_mail:portable,
    coverage:{complete_persistent_rows:true,untruncated:true,portable_mail_complete_for_exporter:portable.errors.length===0,row_counts:Object.fromEntries(BACKUP_TABLES.map(t=>[t,tables[t].length]))},
    exclusions:['API keys and runtime secret values','Gmail access/refresh tokens','Transient OAuth states','Provider-hosted attachment bytes','Readable mail owned by other members'],
    restore_notes:['Reconnect Gmail after restore.','Reconfigure provider API keys.','Restore your own readable mail from portable_mail using a new encryption key.','Review member identity mappings before use in another ChatGPT workspace.','Clear stale workflow leases and mailbox sync locks before resuming.']
  };
}

export async function handleBackupRequest(request,context){
  try{
    if(request.method!=='GET')return Response.json({message:'请求方法不支持。'},{status:405,headers:{...responseHeaders,Allow:'GET'}});
    const data=await exportFullBackup(context.db,context.actor,context);
    const json=JSON.stringify(data,null,2);
    if(new TextEncoder().encode(json).length>32*1024*1024)throw new CrmError('备份超过网页下载范围，请使用数据库快照导出；本次未生成截断备份。',413);
    const filename='CreatorDesk-full-backup-'+data.captured_at.replace(/[:.]/g,'-')+'.json';
    return new Response(json,{headers:{...responseHeaders,'Content-Type':'application/json; charset=utf-8','Content-Disposition':`attachment; filename="${filename}"`}});
  }catch(e){return Response.json({message:e instanceof CrmError?e.message:'完整备份暂时无法生成，请重试。'},{status:e instanceof CrmError?e.status:500,headers:responseHeaders});}
}
