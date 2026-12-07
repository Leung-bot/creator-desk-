import { PROVIDERS, Provider, SaveInput, VersionInput, ModelsInput, IntegrationError, capabilities, parse, requireMember } from './contracts.mjs';
import { encryptCredential, decryptCredential, secretBoxReady } from './credentials.mjs';
import { verifyProvider, readDeepSeekModels } from './providers.mjs';
import * as store from './store.mjs';

function requireStorage(masterKey){if(!secretBoxReady(masterKey))throw new IntegrationError('KEYSTORE_UNAVAILABLE',503);}
export async function integrationOperation({db,actor,operation,provider:rawProvider,input={},masterKey='',siteId='creator-desk',cipherKeyId='v1',fetcher=fetch,clock=()=>Date.now(),describeConnections}){
  requireMember(actor,operation!=='list');
  if(operation==='list'){
    if(describeConnections)return describeConnections();
    const rows=(await db.prepare('SELECT * FROM crm_provider_connections WHERE owner_id=?').bind(actor.id).all()).results;
    const connections=PROVIDERS.map(provider=>store.publicConnection(provider,rows.find(row=>row.provider===provider)));
    return {connections,capabilities:capabilities(connections),storageReady:secretBoxReady(masterKey),canManage:['admin','member'].includes(actor.role)};
  }
  const provider=parse(Provider,rawProvider);
  if(operation==='disconnect'){
    const value=parse(VersionInput,input);
    const row=await store.disconnect(db,actor.id,provider,value.expectedVersion,new Date(clock()).toISOString());
    return {connection:store.publicConnection(provider,row)};
  }
  requireStorage(masterKey);
  if(operation==='models'){
    if(provider!=='deepseek')throw new IntegrationError('INVALID_INPUT',422);
    const value=parse(ModelsInput,input);await store.acquireVerification(db,actor.id,clock());
    return {models:await readDeepSeekModels({apiKey:value.apiKey,fetcher})};
  }
  if(operation==='save'){
    const value=parse(SaveInput,input);
    if(provider!=='deepseek'&&value.model)throw new IntegrationError('INVALID_INPUT',422);
    const timestamp=new Date(clock()).toISOString();
    const row=await store.ensureConnection(db,actor.id,provider,timestamp);store.checkVersion(row,value.expectedVersion);
    await store.acquireVerification(db,actor.id,clock());
    const result=await verifyProvider({provider,apiKey:value.apiKey,model:value.model,fetcher});
    const cipher=await encryptCredential({value:{apiKey:value.apiKey},masterKey,siteId,ownerId:actor.id,provider,id:row.id,cipherKeyId});
    const saved=await store.saveVerified(db,actor.id,row,{cipher,cipherKeyId,model:result.model,keyHint:`••••${value.apiKey.slice(-4)}`,checks:result.checks},new Date(clock()).toISOString());
    return {connection:store.publicConnection(provider,saved)};
  }
  if(operation==='verify'){
    const value=parse(VersionInput,input);const row=await store.readConnection(db,actor.id,provider);store.checkVersion(row,value.expectedVersion);
    if(!row?.credential_cipher)throw new IntegrationError('NOT_CONNECTED',409);
    const credential=await decryptCredential({row,masterKey,siteId});await store.acquireVerification(db,actor.id,clock());
    let result;
    try {result=await verifyProvider({provider,apiKey:credential.apiKey,model:row.model_id,fetcher});}
    catch(error){
      if(!(error instanceof IntegrationError))throw error;
      const saved=await store.finishVerification(db,actor.id,row,{errorCode:error.code},new Date(clock()).toISOString());
      throw new IntegrationError(error.code,error.status,{...error.details,connection:store.publicConnection(provider,saved)});
    }
    const saved=await store.finishVerification(db,actor.id,row,{checks:result.checks},new Date(clock()).toISOString());
    return {connection:store.publicConnection(provider,saved)};
  }
  throw new IntegrationError('INVALID_INPUT',422);
}
