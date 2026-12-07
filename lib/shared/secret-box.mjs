const encoder = new TextEncoder();
const encode = bytes => btoa(Array.from(bytes, n => String.fromCharCode(n)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const decode = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));

export class SecretBoxError extends Error {
  constructor(code) { super(code); this.name = 'SecretBoxError'; this.code = code; }
}
export function secretBoxReady(secret) {
  try { return typeof secret === 'string' && decode(secret).length === 32; } catch { return false; }
}
async function keyFor(secret) {
  if (!secretBoxReady(secret)) throw new SecretBoxError('INVALID_KEY');
  return crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function sealJson(value, secret, context) {
  const key = await keyFor(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, key, encoder.encode(JSON.stringify(value)));
  return `${encode(iv)}.${encode(new Uint8Array(bytes))}`;
}
export async function unsealJson(value, secret, context) {
  const key = await keyFor(secret);
  try {
    const parts = value.split('.');
    if (parts.length !== 2) throw new Error();
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(parts[0]), additionalData: encoder.encode(context) }, key, decode(parts[1]));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch { throw new SecretBoxError('INVALID_CIPHERTEXT'); }
}
