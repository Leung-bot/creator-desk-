import { operateScreening } from './screening/service.mjs';
import { creatorIdentityKeys } from './screening/creator-identity.mjs';
import { EvaluatorError } from './evaluator/input.mjs';
import { saveEvaluatorResult } from './evaluator/service.mjs';
export class CrmError extends Error { constructor(message,status=400,details={}) { super(message);this.status=status;this.details=details; } }
const fail=(message,status=400,details={})=>{throw new CrmError(message,status,details)};
const now=()=>new Date().toISOString(),id=()=>crypto.randomUUID();
const text=(v,max=300,required=false)=>{if(typeof v!=='string')v='';v=v.trim();if((required&&!v)||v.length>max)fail(required&&!v?'请填写必填项。':`内容不能超过 ${max} 个字符。`);return v;};
const email=v=>{const s=text(v,254).toLowerCase();if(s&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))fail('邮箱格式不正确。');return s;};
const choose=(v,allowed,def)=>{const s=v||def;if(!allowed.includes(s))fail('选择的状态或类型无效。');return s;};
export const statuses=['待联系','待回复','待处理','洽谈中','已合作','未合作'];
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const first=(db,sql,...args)=>stmt(db,sql,...args).first();
const all=async(db,sql,...args)=>(await stmt(db,sql,...args).all()).results;
const log=(db,a,action,type,entityId,summary)=>stmt(db,'INSERT INTO crm_audit (id,actor_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,?,?,?,?)',id(),a.id,action,type,entityId,summary,now());
const writable=a=>{if(a.role==='viewer')fail('你的账号只有查看权限。',403);};
const admin=a=>{if(a.role!=='admin')fail('此操作需要管理员权限。',403);};
const own=(a,row)=>{writable(a);if(a.role!=='admin'&&row.owner_id!==a.id)fail('只有负责人或管理员可以修改这条记录。',403);};
async function ownLink(db,a,row){const p=await get(db,'crm_projects',row.project_id);writable(a);if(a.role!=='admin'&&row.owner_id!==a.id&&p.owner_id!==a.id)fail('只有合作负责人、项目负责人或管理员可以修改这条记录。',403);}
async function get(db,table,key){const row=await first(db,`SELECT * FROM ${table} WHERE id=?`,text(key,80,true));if(!row)fail('记录不存在。',404);return row;}
async function owner(db,key,a){const m=await get(db,'crm_members',key||a.id);if(!m.active||m.role==='viewer')fail('请选择有效的团队负责人。');if(a.role!=='admin'&&m.id!==a.id)fail('只有管理员可以分配给其他负责人。',403);return m.id;}
function version(v){if(!Number.isInteger(v)||v<1)fail('缺少记录版本，请刷新。',409);return v;}
async function update(db,a,table,key,v,fields,type,label,extra=[],requireContactable=false){
  const row=await get(db,table,key);if(table==='crm_links')await ownLink(db,a,row);else own(a,row);const ver=version(v);if(row.version!==ver)fail('同事已修改这条记录，请刷新后重试。',409);
  const keys=Object.keys(fields);const t=now();
  // An optimistic update and its audit row share one atomic D1 batch.
  const contactGuard=table==='crm_links'&&(fields.next_followup||requireContactable)?" AND EXISTS (SELECT 1 FROM crm_creators WHERE crm_creators.id=crm_links.creator_id AND do_not_contact=0)":'';
  const activeGuard=table==='crm_links'&&!Object.hasOwn(fields,'archived_at')?' AND archived_at IS NULL':'';
  const guard=stmt(db,`UPDATE ${table} SET ${keys.map(k=>k+'=?').join(',')},updated_at=?,version=version+1 WHERE id=? AND version=?${contactGuard}${activeGuard}`,...Object.values(fields),t,key,ver);
  const auditStmt=stmt(db,'INSERT INTO crm_audit (id,actor_id,action,entity_type,entity_id,summary,created_at) VALUES (?,CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?,?)',id(),a.id,'update',type,key,label,t);
  try { const result=await db.batch([guard,auditStmt,...extra]);if(result[0].meta.changes!==1)fail('记录已更新，请刷新后重试。',409); } catch(e) { if(String(e.message).includes('crm_audit.actor_id'))fail('记录或联系限制已变化，请刷新后重试。',409);throw e; }
  return {id:key};
}
const validBootstrapEmail=v=>{if(typeof v!=='string')return '';const s=v.trim().toLowerCase();return s.length>0&&s.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)?s:'';};
export async function authenticate(db,user,initialAdminEmail=''){
  if(!user?.userId||!user.email)fail('请先登录工作台。',401);
  const e=email(user.email);
  const bootstrap=validBootstrapEmail(initialAdminEmail);
  if(bootstrap&&e===bootstrap)await stmt(db,'INSERT OR IGNORE INTO crm_members (id,email,user_id,name,role,active,created_at) VALUES (?,?,?,?,?,?,?)',id(),e,user.userId,text(user.displayName||e,160),'admin',1,now()).run();
  let m=await first(db,'SELECT * FROM crm_members WHERE email=?',e);
  if(!m){
    const hasAdmin=await first(db,"SELECT id FROM crm_members WHERE role='admin' AND active=1 LIMIT 1");
    if(!hasAdmin&&!bootstrap)fail('系统尚未配置初始管理员（INITIAL_ADMIN_EMAIL），请联系部署管理员完成初始化。',503);
    fail('你的账号尚未加入团队，请联系管理员。',403);
  }
  if(!m.active)fail('你的账号尚未加入团队，请联系管理员。',403);
  if(m.user_id&&m.user_id!==user.userId)fail('账号身份不匹配，请联系管理员。',403);
  if(!m.user_id){await stmt(db,'UPDATE crm_members SET user_id=? WHERE id=? AND user_id IS NULL',user.userId,m.id).run();m=await get(db,'crm_members',m.id);if(m.user_id!==user.userId)fail('账号身份不匹配。',403);}
  return m;
}
export function normalizeProfile(raw){
  const s=text(raw,500);if(!s)return '';
  let u;try{u=new URL(s);}catch{fail('请输入完整的达人主页链接，例如 https://…');}
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password)fail('主页链接格式无效。');
  u.hash='';u.search='';u.hostname=u.hostname.toLowerCase().replace(/^www\./,'');u.protocol='https:';return u.href.replace(/\/$/,'');
}
function creatorInput(v){
  const profile_url=normalizeProfile(v.profile_url), handle=text(v.handle,160).replace(/^@/,'').toLowerCase();
  if(!profile_url&&!handle)fail('请至少填写平台账号或主页链接。');
  return {name:text(v.name,160,true),platform:choose(v.platform,['YouTube','Instagram','TikTok','小红书','B站','其他'],'其他'),handle,profile_url,email:email(v.email),country:text(v.country,100),niche:text(v.niche,160),followers:text(v.followers,50),source:text(v.source,300),note:text(v.note,5000)};
}
async function duplicates(db,c,except=''){
  return all(db,`SELECT id,name,owner_id,email,platform,handle,do_not_contact FROM crm_creators WHERE id<>? AND ((?<>'' AND email=?) OR (?<>'' AND platform=? AND handle=?) OR (?<>'' AND profile_url=?))`,except,c.email,c.email,c.handle,c.platform,c.handle,c.profile_url,c.profile_url);
}
function followup(v){const s=text(v,10);if(s&&(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s))fail('跟进日期无效。');return s;}
export async function operate(db,a,action,v={},runtime={}){
  if(typeof action==='string'&&action.startsWith('screening.'))return operateScreening({db,actor:a,action,input:v,runtime,crm:(name,value,guardedDb=db)=>operate(guardedDb,a,name,value,runtime)});
  if(action==='state'){
    const [members,projects,creators,links]=await Promise.all([all(db,'SELECT id,email,name,role,active FROM crm_members ORDER BY created_at'),all(db,'SELECT * FROM crm_projects ORDER BY created_at DESC'),all(db,'SELECT * FROM crm_creators ORDER BY updated_at DESC'),all(db,'SELECT * FROM crm_links ORDER BY updated_at DESC')]);
    return {me:{id:a.id,name:a.name,email:a.email,role:a.role},members,projects,creators,links:links.filter(l=>!l.archived_at),archivedLinks:links.filter(l=>l.archived_at),mail:{providers:['gmail','feishu'],statusEndpoint:'/api/mail/status'},serverTime:now()};
  }
  if(action==='project.activities'){
    await get(db,'crm_projects',v.project_id);const offset=Math.max(0,Math.min(100000,Number(v.offset)||0));
    const rows=await all(db,'SELECT * FROM crm_activities WHERE project_id=? ORDER BY occurred_at DESC,created_at DESC,id DESC LIMIT 51 OFFSET ?',v.project_id,offset);
    return {project_id:v.project_id,items:rows.slice(0,50),nextOffset:rows.length>50?offset+50:null};
  }
  if(action==='activities'){await get(db,'crm_creators',v.creator_id);const offset=Math.max(0,Math.min(100000,Number(v.offset)||0));const rows=await all(db,'SELECT * FROM crm_activities WHERE creator_id=? ORDER BY occurred_at DESC,created_at DESC LIMIT 51 OFFSET ?',v.creator_id,offset);return {items:rows.slice(0,50),nextOffset:rows.length>50?offset+50:null};}
  if(action==='audit'){admin(a);return {items:await all(db,'SELECT * FROM crm_audit ORDER BY created_at DESC LIMIT 100')};}
  if(action==='export'){
    admin(a);const data=await operate(db,a,'state');const activities=await all(db,'SELECT * FROM crm_activities ORDER BY occurred_at');await log(db,a,'export','workspace','all','导出团队数据备份').run();return {...data,activities,exportedAt:now()};
  }
  if(action==='export.csv_audit'){
    admin(a);await log(db,a,'export','workspace','csv','导出当前筛选的达人 CSV 名单').run();return {audited:true,exportedAt:now()};
  }
  writable(a);
  if(action==='evaluator.save'){
    try{return await saveEvaluatorResult({db,actor:a,rawInput:v,runtime,crm:(name,value)=>operate(db,a,name,value,runtime)});}
    catch(error){if(error instanceof EvaluatorError)fail(error.message,error.status,{code:error.code});throw error;}
  }
  if(action==='member.save'){
    admin(a);const e=email(v.email);if(!e)fail('请填写成员登录邮箱。');const role=choose(v.role,['admin','member','viewer'],'member');const active=v.active===false?0:1;
    const existing=await first(db,'SELECT * FROM crm_members WHERE email=?',e);
    if(existing?.id===a.id&&(role!=='admin'||!active))fail('不能移除自己的管理员权限。');
    const key=existing?.id||id(),name=text(v.name,160,true);
    await db.batch([stmt(db,'INSERT INTO crm_members (id,email,user_id,name,role,active,created_at) VALUES (?,?,NULL,?,?,?,?) ON CONFLICT(email) DO UPDATE SET name=excluded.name,role=excluded.role,active=excluded.active',key,e,name,role,active,now()),log(db,a,'member','member',key,`设置成员：${name} · ${role} · ${active?'启用':'停用'}`)]);return {id:key};
  }
  if(action==='project.save'){
    const fields={name:text(v.name,160,true),client:text(v.client,160),brief:text(v.brief,5000),owner_id:await owner(db,v.owner_id,a),status:choose(v.status,['进行中','已结束'],'进行中')};
    if(v.id)return update(db,a,'crm_projects',v.id,v.version,fields,'project',`修改项目：${fields.name}`);
    const key=id(),t=now();await db.batch([stmt(db,'INSERT INTO crm_projects (id,name,client,brief,owner_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',key,...Object.values(fields),t,t),log(db,a,'create','project',key,`新建项目：${fields.name}`)]);return {id:key};
  }
  if(action==='creator.save'){
    const fields={...creatorInput(v),owner_id:await owner(db,v.owner_id,a)};const dup=await duplicates(db,fields,v.id||'');if(dup.length)fail('发现已有达人，请打开现有档案。',409,{duplicates:dup});
    const identityKeys=creatorIdentityKeys(fields);
    const identityStatements=(creatorId,clear=false)=>[...(clear?[stmt(db,'DELETE FROM crm_creator_identities WHERE creator_id=?',creatorId)]:[]),...(identityKeys.length?[stmt(db,'INSERT OR IGNORE INTO crm_creator_identities (identity_key,creator_id) SELECT value,? FROM json_each(?)',creatorId,JSON.stringify(identityKeys))]:[])];
    if(v.id)return update(db,a,'crm_creators',v.id,v.version,fields,'creator',`修改达人：${fields.name}`,identityStatements(v.id,true));
    const p=v.project_id?await get(db,'crm_projects',v.project_id):null;
    const key=id(),t=now(),commands=[stmt(db,`INSERT INTO crm_creators (id,${Object.keys(fields).join(',')},created_at,updated_at) VALUES (${Array(Object.keys(fields).length+3).fill('?').join(',')})`,key,...Object.values(fields),t,t),...identityStatements(key),log(db,a,'create','creator',key,`新建达人：${fields.name}`)];
    if(p){const linkId=id();commands.push(stmt(db,'INSERT INTO crm_links (id,creator_id,project_id,owner_id,created_at,updated_at) VALUES (?,?,?,?,?,?)',linkId,key,p.id,fields.owner_id,t,t),log(db,a,'create','link',linkId,`关联项目：${p.name}`));}
    await db.batch(commands);return {id:key,project_id:p?.id};
  }
  if(action==='creator.block'){
    const c=await get(db,'crm_creators',v.id);own(a,c);const block=v.block!==false,reason=text(v.reason,1000,block);
    if(!block)admin(a);
    return update(db,a,'crm_creators',c.id,v.version,{do_not_contact:block?1:0,refusal_reason:reason},'creator',`${block?'标记不再联系':'解除不再联系'}：${reason}`,block?[stmt(db,"UPDATE crm_links SET next_followup='',updated_at=?,version=version+1 WHERE creator_id=?",now(),c.id)]:[]);
  }
  if(action==='creator.delete'){
    admin(a);const c=await get(db,'crm_creators',v.id);if(v.confirm!==c.name)fail('请输入达人名称确认删除。');
    await db.batch([stmt(db,'DELETE FROM crm_activities WHERE creator_id=?',c.id),stmt(db,'DELETE FROM crm_links WHERE creator_id=?',c.id),stmt(db,'DELETE FROM crm_creator_identities WHERE creator_id=?',c.id),stmt(db,'DELETE FROM crm_creators WHERE id=?',c.id),log(db,a,'delete','creator',c.id,'删除达人及沟通记录')]);return {id:c.id};
  }
  if(action==='link.save'){
    const requireContactable=v.require_contactable===true;
    const c=await get(db,'crm_creators',v.creator_id);const p=await get(db,'crm_projects',v.project_id);const current=v.id?await get(db,'crm_links',v.id):null;
    if(current&&(current.creator_id!==c.id||current.project_id!==p.id))fail('不能改变合作记录所属达人和项目。');
    if(current?.archived_at)fail('合作记录已移出，请先在项目的“已移出”名单中恢复。',409);
    if(!current&&a.role!=='admin'&&c.owner_id!==a.id&&p.owner_id!==a.id)fail('只有达人负责人、项目负责人或管理员可以关联项目。',403);
    const fields={owner_id:current&&v.owner_id===current.owner_id?current.owner_id:await owner(db,v.owner_id,a),status:choose(v.status,statuses,'待联系'),quote:text(v.quote,40),currency:choose(v.currency,['USD','CNY','EUR','GBP','CAD','AUD','JPY'],'USD'),next_followup:followup(v.next_followup),note:text(v.note,5000)};
    if(fields.quote&&(!/^\d+(\.\d{1,2})?$/.test(fields.quote)||Number(fields.quote)>1e10))fail('报价应为有效金额。');
    if(c.do_not_contact&&(fields.next_followup||requireContactable))fail('此达人已标记不再联系，不能安排跟进。');
    if(current)return update(db,a,'crm_links',v.id,v.version,fields,'link','更新项目合作及跟进安排',[],requireContactable);
    const existing=await first(db,'SELECT id,archived_at FROM crm_links WHERE creator_id=? AND project_id=?',c.id,p.id);if(existing)fail(existing.archived_at?'达人曾被移出，请从项目的“已移出”名单恢复。':'达人已关联这个项目。',409);
    const key=id(),t=now();try{await db.batch([stmt(db,`INSERT INTO crm_links (id,creator_id,project_id,${Object.keys(fields).join(',')},created_at,updated_at) SELECT ${Array(Object.keys(fields).length+5).fill('?').join(',')} FROM crm_creators WHERE id=? AND (do_not_contact=0 OR (?='' AND ?=0))`,key,c.id,p.id,...Object.values(fields),t,t,c.id,fields.next_followup,requireContactable?1:0),stmt(db,"INSERT INTO crm_audit (id,actor_id,action,entity_type,entity_id,summary,created_at) VALUES (?,CASE WHEN changes()=1 THEN ? ELSE NULL END,'create','link',?,?,?)",id(),a.id,key,`关联项目：${p.name}`,t)]);}catch(e){if(String(e.message).includes('crm_audit.actor_id'))fail('联系限制已变化，请刷新后重试。',409);throw e;}return {id:key};
  }
  if(action==='link.archive'||action==='link.restore'){
    const link=await get(db,'crm_links',v.id);if(link.project_id!==v.project_id)fail('合作记录不属于当前项目。',409);await ownLink(db,a,link);
    const restore=action==='link.restore';if(restore?!link.archived_at:!!link.archived_at)fail('名单状态已变化，请刷新。',409);
    const p=await get(db,'crm_projects',link.project_id);
    return update(db,a,'crm_links',link.id,v.version,restore?{archived_at:null,next_followup:''}:{archived_at:now()},'link',`${restore?'恢复至':'移出'}项目「${p.name}」；保留合作与沟通历史`);
  }
  if(action==='activity.create'){
    const c=await get(db,'crm_creators',v.creator_id);const link=v.project_id?await first(db,'SELECT * FROM crm_links WHERE creator_id=? AND project_id=? AND archived_at IS NULL',c.id,v.project_id):null;
    if(v.project_id&&!link)fail('请先把达人关联到该项目。');
    if(a.role!=='admin'&&c.owner_id!==a.id){if(link)await ownLink(db,a,link);else fail('只有对应负责人或管理员可以添加沟通记录。',403);}
    const kind=choose(v.kind,['outbound','inbound','note'],'note');if(c.do_not_contact&&kind==='outbound')fail('此达人已标记不再联系，禁止新增外联记录。');
    const body=text(v.body,10000,true),subject=text(v.subject,300),occurred_at=text(v.occurred_at,40,true);if(!Number.isFinite(Date.parse(occurred_at))||new Date(occurred_at).getTime()>Date.now()+300000)fail('联系时间无效，不能记录未来发生的沟通。');
    const key=id(),t=now();const commands=[stmt(db,`INSERT INTO crm_activities (id,creator_id,project_id,actor_id,kind,subject,body,occurred_at,created_at) SELECT ?,?,?,?,?,?,?,?,? FROM crm_creators WHERE id=? AND (do_not_contact=0 OR ?<>'outbound')${link?' AND EXISTS (SELECT 1 FROM crm_links WHERE id=? AND archived_at IS NULL AND version=?)':''}`,key,c.id,link?.project_id||null,a.id,kind,subject,body,new Date(occurred_at).toISOString(),t,c.id,kind,...(link?[link.id,link.version]:[])),stmt(db,"INSERT INTO crm_audit (id,actor_id,action,entity_type,entity_id,summary,created_at) VALUES (?,CASE WHEN changes()=1 THEN ? ELSE NULL END,'create','activity',?,?,?)",id(),a.id,key,`新增${{outbound:'发出邮件',inbound:'收到回复',note:'沟通备注'}[kind]}记录（手工）`,t)];
    if(link&&kind!=='note')commands.push(stmt(db,"UPDATE crm_links SET status=CASE WHEN status IN ('待联系','待回复','待处理') THEN ? ELSE status END,updated_at=?,version=version+1 WHERE id=? AND archived_at IS NULL",kind==='inbound'?'待处理':'待回复',t,link.id));
    try{await db.batch(commands);}catch(e){if(String(e.message).includes('crm_audit.actor_id'))fail('联系限制已变化，请刷新后重试。',409);throw e;}return {id:key};
  }
  if(action==='import'){
    if(!Array.isArray(v.rows)||!v.rows.length||v.rows.length>100)fail('每批导入 1—100 行。');
    const ownerId=await owner(db,a.id,a);
    const results=Array(v.rows.length),parsed=[];
    for(let i=0;i<v.rows.length;i++){
      try{parsed.push({index:i,fields:{...creatorInput(v.rows[i]||{}),owner_id:ownerId}});}
      catch(e){if(!(e instanceof CrmError))throw e;results[i]={row:i+1,status:'error',message:e.message};}
    }
    if(!parsed.length)return {items:results};
    const emails=[...new Set(parsed.map(p=>p.fields.email).filter(Boolean))];
    const profiles=[...new Set(parsed.map(p=>p.fields.profile_url).filter(Boolean))];
    const handles=[...new Set(parsed.map(p=>p.fields.handle).filter(Boolean))];
    const existing=await all(db,`SELECT id,name,owner_id,email,platform,handle,profile_url,do_not_contact FROM crm_creators WHERE (email<>'' AND email IN (SELECT value FROM json_each(?))) OR (profile_url<>'' AND profile_url IN (SELECT value FROM json_each(?))) OR (handle<>'' AND handle IN (SELECT value FROM json_each(?)))`,JSON.stringify(emails),JSON.stringify(profiles),JSON.stringify(handles));
    const byEmail=new Map(),byProfile=new Map(),byAccount=new Map();
    const indexDup=row=>{
      const summary={id:row.id,name:row.name,owner_id:row.owner_id,email:row.email,platform:row.platform,handle:row.handle,do_not_contact:row.do_not_contact||0};
      if(row.email){if(!byEmail.has(row.email))byEmail.set(row.email,[]);byEmail.get(row.email).push(summary);}
      if(row.profile_url){if(!byProfile.has(row.profile_url))byProfile.set(row.profile_url,[]);byProfile.get(row.profile_url).push(summary);}
      if(row.handle){const k=row.platform+'\0'+row.handle;if(!byAccount.has(k))byAccount.set(k,[]);byAccount.get(k).push(summary);}
    };
    for(const row of existing)indexDup(row);
    const toInsert=[];
    for(const entry of parsed){
      const f=entry.fields,dupMap=new Map();
      for(const list of [f.email?byEmail.get(f.email):null,f.profile_url?byProfile.get(f.profile_url):null,f.handle?byAccount.get(f.platform+'\0'+f.handle):null])for(const d of list||[])dupMap.set(d.id,d);
      if(dupMap.size){results[entry.index]={row:entry.index+1,status:'duplicate',message:'发现已有达人，请打开现有档案。',duplicates:[...dupMap.values()]};continue;}
      const key=id();
      toInsert.push({...entry,id:key});
      indexDup({id:key,...f,do_not_contact:0});
    }
    if(toInsert.length){
      const t=now(),commands=[];
      for(const entry of toInsert){
        const f=entry.fields,keys=creatorIdentityKeys(f);
        commands.push(stmt(db,`INSERT INTO crm_creators (id,${Object.keys(f).join(',')},created_at,updated_at) VALUES (${Array(Object.keys(f).length+3).fill('?').join(',')})`,entry.id,...Object.values(f),t,t));
        if(keys.length)commands.push(stmt(db,'INSERT OR IGNORE INTO crm_creator_identities (identity_key,creator_id) SELECT value,? FROM json_each(?)',entry.id,JSON.stringify(keys)));
        commands.push(log(db,a,'create','creator',entry.id,`新建达人：${f.name}`));
      }
      try{
        await db.batch(commands);
        for(const entry of toInsert)results[entry.index]={row:entry.index+1,status:'created',id:entry.id};
      }catch(e){
        // On a concurrent UNIQUE conflict, fall back row-by-row across ALL valid rows so
        // non-conflicting rows succeed and in-batch duplicate references point to real committed IDs.
        if(!String(e.message).includes('UNIQUE constraint failed'))throw e;
        for(const entry of parsed){
          try{const r=await operate(db,a,'creator.save',{...v.rows[entry.index],id:undefined,owner_id:ownerId});results[entry.index]={row:entry.index+1,status:'created',id:r.id};}
          catch(err){if(!(err instanceof CrmError)){if(String(err.message).includes('UNIQUE constraint failed')){results[entry.index]={row:entry.index+1,status:'duplicate',message:'同事已创建相同记录，请刷新查看。'};continue;}throw err;}results[entry.index]={row:entry.index+1,status:err.details.duplicates?'duplicate':'error',message:err.message,duplicates:err.details.duplicates};}
        }
      }
    }
    return {items:results};
  }
  fail('接口不存在。',404);
}
