import { IntegrationError, PROVIDERS, Provider, capabilities, parse, requireMember } from './contracts.mjs';
import { decryptCredential, secretBoxReady } from './credentials.mjs';
import { publicConnection, readConnection } from './store.mjs';

const names={youtube:'YOUTUBE_API_KEY',deepseek:'DEEPSEEK_API_KEY',nox:'NOXINFLUENCER_API_KEY'};
const origins={youtube:['https://www.googleapis.com','https://youtube.googleapis.com'],deepseek:['https://api.deepseek.com'],nox:['https://skill.noxinfluencer.com']};
const text=value=>typeof value==='string'?value.trim():'';
const equalBinding=(a,b)=>['provider','source','ownerId','connectionId','revision','configurationVersion','model'].every(key=>a?.[key]===b?.[key]);
const usable=connection=>connection.status==='verified'||connection.status==='configured'&&connection.source==='owner-env';

export function createConnectionRuntime({db,actor,env={},siteId='creator-desk',fetcher=fetch}){
  const operator=!!actor?.email&&actor.role==='admin'&&text(actor.email).toLowerCase()===text(env.INITIAL_ADMIN_EMAIL).toLowerCase();
  const masterKey=text(env.PROVIDER_CREDENTIALS_KEY);
  const missing=provider=>new IntegrationError('NOT_CONNECTED',503,{requiredProviders:[provider]});
  function environment(provider,row){
    if(!operator||row?.credential_cipher||row?.credential_revision>0)return null;
    const apiKey=text(env[names[provider]]),model=provider==='deepseek'?text(env.DEEPSEEK_MODEL):'';
    return apiKey&&(provider!=='deepseek'||model)?{apiKey,model}:null;
  }
  async function active(){
    requireMember(actor,true);
    const member=await db.prepare("SELECT id FROM crm_members WHERE id=? AND active=1 AND role IN ('admin','member')").bind(actor.id).first();
    if(!member)throw new IntegrationError('FORBIDDEN',403);
  }
  async function describeConnections(){
    requireMember(actor);
    const connections=[];
    for(const provider of PROVIDERS){
      const row=await readConnection(db,actor.id,provider);const legacy=environment(provider,row);
      connections.push(legacy?{...publicConnection(provider,row),status:'configured',source:'owner-env',model:legacy.model,keyHint:`••••${legacy.apiKey.slice(-4)}`,checks:{scope:'configured',note:'仅部署者使用的站点预置，连接页尚未执行基础验证。'}}:publicConnection(provider,row));
    }
    return {connections,capabilities:capabilities(connections.map(c=>usable(c)?{...c,status:'verified'}:c)),storageReady:secretBoxReady(masterKey),canManage:['admin','member'].includes(actor.role)};
  }
  async function getConnectionStatus(){
    const state=await describeConnections();const get=provider=>state.connections.find(c=>c.provider===provider);
    return {...state,youtubeConfigured:usable(get('youtube')),modelConfigured:usable(get('deepseek')),noxConfigured:usable(get('nox')),modelName:get('deepseek').model||''};
  }
  async function one(provider){
    parse(Provider,provider);const row=await readConnection(db,actor.id,provider);
    if(row?.credential_cipher){
      if(row.status!=='verified')throw missing(provider);
      const credential=await decryptCredential({row,masterKey,siteId});
      return {apiKey:credential.apiKey,model:row.model_id,binding:{provider,source:'personal',ownerId:actor.id,connectionId:row.id,revision:row.credential_revision,model:row.model_id}};
    }
    const legacy=environment(provider,row);if(!legacy)throw missing(provider);
    const encoder=new TextEncoder();
    const key=await crypto.subtle.importKey('raw',encoder.encode(legacy.apiKey),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const signature=await crypto.subtle.sign('HMAC',key,encoder.encode(JSON.stringify([siteId,actor.id,provider,legacy.model])));
    const version=Array.from(new Uint8Array(signature),n=>n.toString(16).padStart(2,'0')).join('');
    return {...legacy,binding:{provider,source:'owner-env',ownerId:actor.id,configurationVersion:version,model:legacy.model}};
  }
  async function assertBindings(bindings){
    await active();
    for(const binding of bindings){
      if(binding.ownerId!==actor.id)throw new IntegrationError('OWNER_MISMATCH',403);
      let current;try{current=await one(binding.provider);}catch(error){if(error instanceof IntegrationError)throw new IntegrationError('CONNECTION_CHANGED',409,{requiredProviders:[binding.provider]});throw error;}
      if(!equalBinding(binding,current.binding))throw new IntegrationError('CONNECTION_CHANGED',409,{requiredProviders:[binding.provider]});
    }
  }
  function guardedFetcher(bindings){
    return async(input,init)=>{
      const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
      if(!bindings.some(binding=>origins[binding.provider].includes(url.origin)))throw new IntegrationError('FORBIDDEN',403);
      await assertBindings(bindings);
      return fetcher(input,{...init,redirect:'manual'});
    };
  }
  async function resolveActorCredentials(providers){
    await active();const result={youtubeKey:'',modelKey:'',modelName:'',noxKey:'',credentialBindings:[],fetcher};
    for(const provider of [...new Set(providers)]){
      const resolved=await one(provider);result.credentialBindings.push(resolved.binding);
      if(provider==='youtube')result.youtubeKey=resolved.apiKey;
      if(provider==='deepseek'){result.modelKey=resolved.apiKey;result.modelName=resolved.model;}
      if(provider==='nox')result.noxKey=resolved.apiKey;
    }
    result.fetcher=guardedFetcher(result.credentialBindings);return result;
  }
  async function resolveRunCredentials(run,providers=['youtube','deepseek']){
    if(run.owner_id!==actor?.id)throw new IntegrationError('OWNER_MISMATCH',403);
    const settings=run.settings||JSON.parse(run.settings_json||'{}');
    const saved=settings.credentialBindings;
    if(!saved){
      if(!operator)throw new IntegrationError('CONNECTION_CHANGED',409,{requiredProviders:providers});
      const resolved=await resolveActorCredentials(providers);
      if(settings.model_name&&resolved.modelName!==settings.model_name)throw new IntegrationError('CONNECTION_CHANGED',409,{requiredProviders:providers});
      return {...resolved,needsBinding:true};
    }
    if(!Array.isArray(saved)||saved.length!==providers.length||providers.some(provider=>!saved.some(binding=>binding?.provider===provider)))throw new IntegrationError('CONNECTION_CHANGED',409,{requiredProviders:providers});
    await assertBindings(saved);
    const current=await resolveActorCredentials(providers);
    if(current.credentialBindings.some(binding=>!saved.some(old=>equalBinding(binding,old))))throw new IntegrationError('CONNECTION_CHANGED',409,{requiredProviders:providers});
    return current;
  }
  async function resolveEvaluatorCredentials(){
    const result=await resolveActorCredentials(['youtube']);
    return {...result,evaluatorApproved:result.credentialBindings[0].source==='owner-env'&&env.YOUTUBE_EVALUATOR_ANALYTICS_APPROVED==='true'};
  }
  return {fetcher,describeConnections,getConnectionStatus,resolveActorCredentials,resolveRunCredentials,resolveEvaluatorCredentials};
}
