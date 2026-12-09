import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';

export const REQUIRED_PERMISSIONS = ['ads_read', 'pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_manage_insights'];
function encryptionKey(config) {
  const secret = config.tokenEncryptionKey || config.appSecret;
  if (!secret) throw new Error('Configure META_APP_SECRET or META_TOKEN_ENCRYPTION_KEY to encrypt the shared connection.');
  return hkdfSync('sha256', secret, config.appId, 'meta-research/shared-token/v1', 32);
}
export function encryptToken(token, config) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey(config), iv);
  cipher.setAAD(Buffer.from(config.appId));
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join('.');
}
export function decryptToken(value, config) {
  const [version, iv, tag, payload] = value.split('.');
  if (version !== 'v1') throw new Error('Unsupported stored token version.');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(config), Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(config.appId)); decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(payload, 'base64url')), decipher.final()]).toString('utf8');
}
export function publicConnection(record) {
  return { connected: Boolean(record), expiresAt: record?.expires_at ? Date.parse(record.expires_at) : null,
    reconnectRequired: Boolean(record?.expires_at && Date.parse(record.expires_at) <= Date.now()),
    permissions: record?.permissions ?? [], version: record?.version ?? null, updatedAt: record?.updated_at ?? null };
}
async function database(config, { method = 'GET', record, fetchImpl = fetch } = {}) {
  const url = new URL('/rest/v1/meta_shared_connection', config.supabaseUrl);
  if (url.protocol !== 'https:') throw new Error('SUPABASE_URL must use HTTPS.');
  if (method === 'GET') { url.searchParams.set('id', 'eq.project'); url.searchParams.set('limit', '1'); }
  else url.searchParams.set('on_conflict', 'id');
  const response = await fetchImpl(url, { method,
    headers: { apikey: config.supabaseServiceKey, Authorization: `Bearer ${config.supabaseServiceKey}`, 'Content-Type': 'application/json',
      ...(method === 'POST' ? { Prefer: 'resolution=merge-duplicates,return=representation' } : {}) },
    ...(record ? { body: JSON.stringify(record) } : {}), signal: AbortSignal.timeout(10000) });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (['PGRST205', '42P01'].includes(data?.code)) {
      const error = new Error('Shared connection storage needs migrations/001_shared_meta_connection.sql applied in Supabase.');
      error.code = 'STORAGE_SETUP_REQUIRED'; throw error;
    }
    throw new Error('Shared connection storage could not be accessed.');
  }
  return data?.[0] ?? null;
}
export async function readSharedConnection(config, { fetchImpl = fetch } = {}) {
  const record = await database(config, { fetchImpl });
  if (!record) return null;
  if (record.app_id !== config.appId) throw new Error('Stored connection belongs to a different Meta app.');
  return { record, token: decryptToken(record.encrypted_token, config) };
}
async function debugToken(token, config, fetchImpl, { identityOnly = false } = {}) {
  const url = new URL(`https://graph.facebook.com/${config.apiVersion || 'v26.0'}/debug_token`);
  url.searchParams.set('input_token', token);
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${config.appId}|${config.appSecret}` }, signal: AbortSignal.timeout(15000) });
  const data = (await response.json()).data;
  if (!response.ok || !data || String(data.app_id) !== config.appId || !data.user_id ||
      (!identityOnly && (!data.is_valid || (data.expires_at && data.expires_at * 1000 <= Date.now())))) throw new Error('Facebook connection is invalid, expired, or belongs to another app. Reconnect Facebook.');
  if (data.type !== 'USER') throw new Error('Connect using a Facebook user token.');
  return data;
}
export async function replaceSharedConnection(incomingToken, config, { fetchImpl = fetch } = {}) {
  if (typeof incomingToken !== 'string' || !incomingToken || incomingToken.length > 10000 || /\s/.test(incomingToken)) throw new Error('A valid Facebook access token is required.');
  if (!config.appSecret) throw new Error('META_APP_SECRET is required to verify and extend the Facebook connection.');
  const current = await readSharedConnection(config, { fetchImpl });
  // An existing project token establishes the administrator for the first save.
  const ownerId = current?.record.owner_user_id || (config.token ? (await debugToken(config.token, config, fetchImpl, { identityOnly: true })).user_id : null);
  if (!ownerId) throw new Error('Configure an initial META_ACCESS_TOKEN to establish the connection owner.');
  const incoming = await debugToken(incomingToken, config, fetchImpl);
  if (String(incoming.user_id) !== String(ownerId)) throw new Error('Only the Facebook account that owns the project connection can replace it.');
  const missing = REQUIRED_PERMISSIONS.filter(permission => !incoming.scopes?.includes(permission));
  if (missing.length) throw new Error(`Grant these permissions before saving the shared connection: ${missing.join(', ')}.`);
  const url = new URL(`https://graph.facebook.com/${config.apiVersion || 'v26.0'}/oauth/access_token`);
  url.searchParams.set('grant_type', 'fb_exchange_token'); url.searchParams.set('client_id', config.appId);
  url.searchParams.set('client_secret', config.appSecret); url.searchParams.set('fb_exchange_token', incomingToken);
  const exchanged = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
  const payload = await exchanged.json();
  if (!exchanged.ok || !payload.access_token) throw new Error('Meta could not extend this token. Reconnect Facebook and try again.');
  const verified = await debugToken(payload.access_token, config, fetchImpl);
  if (String(verified.user_id) !== String(ownerId)) throw new Error('Meta returned an unexpected token owner.');
  if (REQUIRED_PERMISSIONS.some(permission => !verified.scopes?.includes(permission))) throw new Error('The extended token is missing required permissions. Reconnect Facebook.');
  const record = { id: 'project', app_id: config.appId, owner_user_id: String(ownerId),
    encrypted_token: encryptToken(payload.access_token, config),
    expires_at: verified.expires_at ? new Date(verified.expires_at * 1000).toISOString() : null,
    permissions: verified.scopes ?? [], version: randomUUID(), updated_at: new Date().toISOString() };
  // Every save is validated with Meta; the database never receives the raw token.
  await database(config, { method: 'POST', record, fetchImpl });
  return publicConnection(record);
}
