import { MetaApiError, redact } from './research.mjs';
import { numberOrNull } from './data.mjs';
import { addAppSecretProof, metaErrorMessage } from './credentials.mjs';

export async function graphRead(token, node, fields, { fetchImpl = fetch, version = 'v26.0', appSecret } = {}) {
  const url = new URL(`https://graph.facebook.com/${version}/${node}`);
  url.searchParams.set('fields', fields);
  addAppSecretProof(url, token, appSecret);
  let response;
  try {
    response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    throw new MetaApiError(`Cannot reach Meta: ${error.cause?.code ?? 'network error'}.`, { kind: 'network' });
  }
  const body = await response.json();
  if (!response.ok || body.error) throw new MetaApiError(metaErrorMessage(redact(body.error?.message ?? 'Meta profile lookup failed.', token), appSecret), { code: body.error?.code, httpStatus: response.status });
  return body;
}

function unavailable(platform, error) {
  return {
    platform, followers: null,
    status: [10, 200].includes(error?.details?.code) ? 'permission_required' : 'unavailable',
    metaErrorCode: error?.details?.code ?? null,
    reason: error?.message ?? 'Meta did not return this follower count.',
  };
}

export async function advertiserProfile({ token, pageId, instagramUsername, ownInstagramId, appSecret, fetchImpl = fetch, version = 'v26.0' }) {
  const options = { fetchImpl, version, appSecret };
  const profile = { pageId, observedAt: new Date().toISOString(), channels: [] };
  try {
    // Ask only for the required metric; optional profile fields can have extra access requirements.
    const page = await graphRead(token, pageId, 'followers_count', options);
    profile.name = page.name;
    profile.channels.push({
      platform: 'FACEBOOK', id: pageId, name: page.name,
      url: page.link ?? `https://www.facebook.com/${pageId}`,
      followers: numberOrNull(page.followers_count), source: 'Meta Graph API',
      status: page.followers_count == null ? 'unavailable' : 'available',
      reason: page.followers_count == null ? 'Page followers were not returned. Page likes are a different metric.' : '',
    });
  } catch (error) {
    profile.channels.push({ ...unavailable('FACEBOOK', error), url: `https://www.facebook.com/${pageId}` });
  }
  // Identity fields are independent of follower access. Keep a failed identity
  // lookup from hiding a follower count that Meta did return.
  try {
    const identity = await graphRead(token, pageId, 'id,name,username,link', options);
    const facebook = profile.channels.find(channel => channel.platform === 'FACEBOOK');
    profile.name = identity.name ?? profile.name;
    facebook.name = identity.name;
    facebook.username = identity.username || null;
    facebook.url = identity.link || facebook.url;
  } catch (error) { profile.facebookIdentityError = error.message; }
  let instagram, instagramError;
  try {
    const linked = await graphRead(token, pageId, 'instagram_business_account{id,username,followers_count}', options);
    instagram = linked.instagram_business_account;
  } catch (error) { instagramError = error; profile.instagramLookupError = error.message; }
  if (instagram?.followers_count != null) {
    profile.channels.push({ platform: 'INSTAGRAM', id: instagram.id, username: instagram.username,
      followers: numberOrNull(instagram.followers_count), status: 'available', source: 'Meta Graph API',
      url: instagram.username ? `https://www.instagram.com/${instagram.username}/` : null });
    return profile;
  }
  const username = (instagramUsername ?? instagram?.username ?? '').replace(/^@/, '');
  if (username && !/^[a-zA-Z0-9._]{1,30}$/.test(username)) throw new MetaApiError('Enter a valid Instagram username.', { httpStatus: 400 });
  if (username && ownInstagramId) {
    try {
      const discovery = await graphRead(token, ownInstagramId, `business_discovery.username(${username}){id,username,followers_count}`, options);
      const account = discovery.business_discovery;
      if (!account) throw new Error('Meta did not return this professional Instagram account.');
      profile.channels.push({ platform: 'INSTAGRAM', id: account.id, username: account.username ?? username,
        followers: numberOrNull(account.followers_count), status: account.followers_count == null ? 'unavailable' : 'available',
        source: 'Instagram Business Discovery', url: `https://www.instagram.com/${account.username ?? username}/` });
      return profile;
    } catch (error) { profile.channels.push({ ...unavailable('INSTAGRAM', error), username, url: `https://www.instagram.com/${username}/` }); return profile; }
  }
  profile.channels.push({
    ...unavailable('INSTAGRAM', instagramError), username: username || null,
    url: username ? `https://www.instagram.com/${username}/` : null,
    reason: !username ? instagramError?.message ?? 'Meta did not expose a linked Instagram profile. Add its handle to look it up.'
      : 'Connect a professional Instagram account for Business Discovery, or enter the observed count manually.',
  });
  return profile;
}

export async function discoverOwnInstagram(token, options = {}) {
  const data = await graphRead(token, 'me/accounts', 'id,name,instagram_business_account{id,username}', options);
  return (data.data ?? []).map(page => page.instagram_business_account).filter(Boolean);
}
