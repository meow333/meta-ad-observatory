import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encryptToken, decryptToken, publicConnection, readSharedConnection, replaceSharedConnection, REQUIRED_PERMISSIONS } from './shared-connection.mjs';
const config = { appId: 'app', appSecret: 'private-app-secret', token: 'initial-token', supabaseUrl: 'https://project.supabase.co', supabaseServiceKey: 'private-service-key' };
function fakeMeta({ incomingOwner = 'owner', incomingScopes = REQUIRED_PERMISSIONS, expired = false, initialExpired = false, exchangeFails = false } = {}) {
  let saved;
  return {
    get saved() { return saved; },
    async fetch(url, options = {}) {
      url = new URL(url);
      if (url.hostname === 'project.supabase.co') {
        assert.equal(options.headers.apikey, config.supabaseServiceKey);
        if (options.method === 'POST') { saved = JSON.parse(options.body); return Response.json([saved]); }
        return Response.json(saved ? [saved] : []);
      }
      if (url.pathname.endsWith('/debug_token')) {
        const incoming = url.searchParams.get('input_token') === 'incoming-token';
        const initial = url.searchParams.get('input_token') === 'initial-token';
        return Response.json({ data: { is_valid: !(initial && initialExpired), app_id: 'app', type: 'USER', user_id: incoming ? incomingOwner : 'owner',
          scopes: incoming ? incomingScopes : REQUIRED_PERMISSIONS,
          expires_at: Math.floor(Date.now() / 1000) + ((expired && incoming) || (initial && initialExpired) ? -100 : 5000000) } });
      }
      if (url.pathname.endsWith('/oauth/access_token')) return exchangeFails ? Response.json({}, { status: 400 }) : Response.json({ access_token: 'long-lived-token' });
      throw new Error('Unexpected URL');
    },
  };
}
test('shared tokens use authenticated encryption with random nonces and app binding', () => {
  const encrypted = encryptToken('secret-token', config);
  assert.equal(decryptToken(encrypted, config), 'secret-token');
  assert.notEqual(encrypted, encryptToken('secret-token', config));
  assert.ok(!encrypted.includes('secret-token'));
  assert.throws(() => decryptToken(encrypted, { ...config, appId: 'another-app' }));
  assert.throws(() => decryptToken(encrypted, { ...config, appSecret: 'changed-secret' }));
});
test('shared reconnect exchanges the token, persists ciphertext and returns only status', async () => {
  const meta = fakeMeta();
  const status = await replaceSharedConnection('incoming-token', config, { fetchImpl: meta.fetch });
  assert.equal(status.connected, true); assert.equal(status.reconnectRequired, false);
  assert.deepEqual(status.permissions, REQUIRED_PERMISSIONS);
  assert.equal(meta.saved.owner_user_id, 'owner');
  assert.equal(decryptToken(meta.saved.encrypted_token, config), 'long-lived-token');
  assert.ok(!JSON.stringify(meta.saved).includes('long-lived-token'));
  assert.ok(!JSON.stringify(status).includes('encrypted_token'));
  const stored = await readSharedConnection(config, { fetchImpl: meta.fetch });
  assert.equal(stored.token, 'long-lived-token');
});
test('a visitor cannot replace the shared token with their own Facebook identity', async () => {
  const meta = fakeMeta({ incomingOwner: 'visitor' });
  await assert.rejects(replaceSharedConnection('incoming-token', config, { fetchImpl: meta.fetch }), /owns the project/);
  assert.equal(meta.saved, undefined);
});
test('an expired configured token can identify the owner, but only a fresh owner token is saved', async () => {
  const meta = fakeMeta({ initialExpired: true });
  const status = await replaceSharedConnection('incoming-token', config, { fetchImpl: meta.fetch });
  assert.equal(status.connected, true);
  assert.equal(decryptToken(meta.saved.encrypted_token, config), 'long-lived-token');
  const expired = fakeMeta({ initialExpired: true, expired: true });
  await assert.rejects(replaceSharedConnection('incoming-token', config, { fetchImpl: expired.fetch }));
  assert.equal(expired.saved, undefined);
});
test('expired, partially authorized and unexchangeable tokens never replace the connection', async () => {
  for (const options of [{ expired: true }, { incomingScopes: ['ads_read'] }, { exchangeFails: true }]) {
    const meta = fakeMeta(options);
    await assert.rejects(replaceSharedConnection('incoming-token', config, { fetchImpl: meta.fetch }));
    assert.equal(meta.saved, undefined);
  }
});
test('missing database table gives an actionable setup error', async () => {
  await assert.rejects(readSharedConnection(config, { fetchImpl: async () => Response.json({ code: 'PGRST205' }, { status: 404 }) }), { code: 'STORAGE_SETUP_REQUIRED' });
});
test('public status marks expiration without revealing any stored credentials', () => {
  const status = publicConnection({ encrypted_token: 'private', owner_user_id: 'private-owner', expires_at: '2020-01-01', version: 'v1' });
  assert.equal(status.reconnectRequired, true);
  assert.ok(!JSON.stringify(status).includes('private'));
});
