import { createHmac } from 'node:crypto';
import fs from 'node:fs/promises';
import { parseEnv } from 'node:util';

export async function readCredentials(file = new URL('./.env.local', import.meta.url), env = process.env) {
  let local = {};
  try { local = parseEnv(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const value = name => (local[name] ?? env[name] ?? '').trim();
  return { token: value('META_ACCESS_TOKEN'), appSecret: value('META_APP_SECRET'),
    appId: value('META_APP_ID') || '140872018059136', ownInstagramId: value('META_INSTAGRAM_USER_ID') };
}

export function addAppSecretProof(url, token, appSecret) {
  if (appSecret) url.searchParams.set('appsecret_proof', createHmac('sha256', appSecret).update(token).digest('hex'));
  return url;
}

export function metaErrorMessage(message, appSecret) {
  if (/appsecret_proof/i.test(message)) return appSecret
    ? 'Meta rejected the app secret proof. Check that META_APP_SECRET belongs to the app that issued this access token.'
    : 'Meta requires an app secret proof. Add META_APP_SECRET for app 140872018059136 to META-RESEARCH/.env.local, then retry. No server restart is needed.';
  return message;
}

export function describeMetaError(error, appSecret) {
  const message = error.message ?? 'Meta request failed.';
  if (/appsecret_proof/i.test(message)) return {
    code: appSecret ? 'APP_SECRET_INVALID' : 'APP_SECRET_REQUIRED', message: metaErrorMessage(message, appSecret),
  };
  if (error.details?.code === 190) return { code: 'AUTH_REQUIRED', message };
  if (error.details?.kind === 'network') return { code: 'NETWORK', message };
  if ([10, 200].includes(error.details?.code) || /application does not have permission/i.test(message)) return {
    code: 'AD_LIBRARY_ACCESS_REQUIRED',
    message: `${appSecret ? 'The server included the app secret proof. ' : ''}Meta denied Ad Library API access for this login. Check the Ad Library API authorization for your Facebook account and app.`,
  };
  return { code: 'META_ACCESS', message };
}
