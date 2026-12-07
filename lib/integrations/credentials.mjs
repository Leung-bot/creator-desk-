import { sealJson, unsealJson, secretBoxReady } from '../shared/secret-box.mjs';
import { IntegrationError } from './contracts.mjs';

export { secretBoxReady };
function context({ siteId, ownerId, provider, id, cipherKeyId }) { return JSON.stringify(['creator-desk-provider', siteId, ownerId, provider, id, cipherKeyId]); }
export async function encryptCredential({ value, masterKey, ...binding }) {
  if (!secretBoxReady(masterKey)) throw new IntegrationError('KEYSTORE_UNAVAILABLE', 503);
  try { return await sealJson(value, masterKey, context(binding)); }
  catch { throw new IntegrationError('KEYSTORE_UNAVAILABLE', 503); }
}
export async function decryptCredential({ row, masterKey, siteId }) {
  if (!secretBoxReady(masterKey)) throw new IntegrationError('KEYSTORE_UNAVAILABLE', 503);
  try {
    const value = await unsealJson(row.credential_cipher, masterKey, context({ siteId, ownerId: row.owner_id, provider: row.provider, id: row.id, cipherKeyId: row.cipher_key_id }));
    if (!value || typeof value.apiKey !== 'string' || !value.apiKey) throw new Error();
    return value;
  } catch { throw new IntegrationError('CREDENTIAL_UNREADABLE', 503); }
}
