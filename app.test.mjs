import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { CHECKOUT_MARKETS, CHECKOUT_CURRENCIES, marketCoverage } from './markets.mjs';
import { demographics, keywordComparison, channelFollowers } from './data.mjs';
import { advertiserSummary, filterResearchAds } from './public/shared.mjs';
import { advertiserProfile } from './profiles.mjs';
import { createServer as createProductionServer, validateSearch } from './server.mjs';
import { createVercelHandler } from './api/index.mjs';
import { snapshotThumbnail } from './creative.mjs';
import { analyzeAds, compareSnapshots } from './public/analysis.mjs';
import { addAppSecretProof, readCredentials, readEnvironmentCredentials } from './credentials.mjs';
import { graphRead } from './profiles.mjs';
import { requestAds, redact } from './research.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

test('Facebook SDK receives a regular callback while token saving remains asynchronous', async () => {
  const script = await fs.readFile(new URL('./public/app.js', import.meta.url), 'utf8');
  const start = script.indexOf("$('facebook-login').addEventListener('click',");
  const end = script.indexOf("$('save-token').addEventListener", start);
  let clicked, callback, saves = 0, discovered = 0;
  const errors = [];
  runInNewContext(script.slice(start, end), {
    $: id => id === 'facebook-login' ? { addEventListener: (_event, handler) => { clicked = handler; } } : { checked: true },
    state: { config: { sharedConnectionMode: true } },
    window: { FB: { login: handler => { assert.equal(Object.prototype.toString.call(handler), '[object Function]'); callback = handler; } } },
    saveConnection: async token => { assert.equal(token, 'fresh-token'); saves++; },
    discoverInstagram: () => { discovered++; }, loginError: message => errors.push(message),
  });
  clicked();
  assert.equal(callback({ authResponse: { accessToken: 'fresh-token', expiresIn: 3600, userID: 'owner' } }), undefined);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saves, 1); assert.equal(discovered, 1); assert.deepEqual(errors, []);
  callback({}); assert.match(errors[0], /cancelled/);
});

const createServer = options => createProductionServer({ credentialsImpl: readEnvironmentCredentials, ...options });
const vercelHandler = createVercelHandler({ credentialsImpl: readEnvironmentCredentials });

test('target countries follow the nine checkout currencies, with transparent API coverage', () => {
  assert.equal(CHECKOUT_CURRENCIES.length, 9);
  assert.equal(CHECKOUT_MARKETS.length, 29);
  assert.deepEqual([...new Set(CHECKOUT_MARKETS.map(market => market.currency))].sort(), [...CHECKOUT_CURRENCIES].sort());
  const coverage = marketCoverage(CHECKOUT_MARKETS.map(market => market.code));
  assert.equal(coverage.apiCountries.length, 22);
  assert.deepEqual(coverage.libraryOnly.map(market => market.code).sort(), ['AU', 'BR', 'IN', 'JP', 'KR', 'MX', 'US']);
  assert.equal(CHECKOUT_MARKETS.find(market => market.code === 'BG').currency, 'EUR');
  assert.deepEqual(CHECKOUT_MARKETS.filter(market => market.currency === 'EUR').map(market => market.code).sort(),
    'AT BE BG HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES'.split(' ').sort());
  assert.deepEqual(CHECKOUT_MARKETS.filter(market => market.currency !== 'EUR').map(market => market.code).sort(),
    ['AU', 'BR', 'GB', 'IN', 'JP', 'KR', 'MX', 'US']);
});

test('archive and profile requests send the HMAC app secret proof for the current token', async () => {
  // Standard HMAC-SHA256 test vector: key and the quick-brown-fox message.
  const token = 'The quick brown fox jumps over the lazy dog', appSecret = 'key';
  const expected = 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8';
  assert.equal(addAppSecretProof(new URL('https://graph.facebook.com/'), token, appSecret).searchParams.get('appsecret_proof'), expected);
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push(url);
    assert.equal(url.searchParams.get('appsecret_proof'), expected);
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    return Response.json(url.pathname.endsWith('ads_archive') ? { data: [] } : { id: '123' });
  };
  await requestAds({ token, appSecret, version: 'v26.0', params: {}, fetchImpl });
  await graphRead(token, '123', 'id', { appSecret, fetchImpl });
  assert.equal(seen.length, 2);
  assert.doesNotMatch(JSON.stringify(redact({ url: seen[0].href, appsecret_proof: expected })), new RegExp(expected));
});

test('credentials reload after a local env change without restarting the server', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meta-credentials-'));
  const file = path.join(dir, '.env.local');
  try {
    await fs.writeFile(file, 'META_ACCESS_TOKEN=first-token\n');
    assert.equal((await readCredentials(file, {})).appSecret, '');
    await fs.writeFile(file, 'META_ACCESS_TOKEN=second-token\nMETA_APP_SECRET=new-secret\n');
    const updated = await readCredentials(file, {});
    assert.equal(updated.token, 'second-token'); assert.equal(updated.appSecret, 'new-secret');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('search validation deduplicates keywords and keeps explicit unsupported markets', () => {
  const search = validateSearch({ keywords: ['AI visibility', 'AI visibility', 'local SEO'], countries: ['IN', 'GB'] });
  assert.deepEqual(search.keywords, ['AI visibility', 'local SEO']);
  assert.deepEqual(search.coverage.apiCountries, ['GB']);
  assert.equal(search.coverage.libraryOnly[0].code, 'IN');
  assert.throws(() => validateSearch({ keywords: Array.from({ length: 201 }, (_, i) => `query${i}`) }));
  assert.throws(() => validateSearch({ keywords: ['AI'], countries: [] }));
});

test('demographics preserve the country, age, gender, and regional boundary', () => {
  const ad = { age_country_gender_reach_breakdown: [
    { country: 'DE', age_gender_breakdowns: [{ age_range: '35-44', male: 1, female: 0 }] },
    { country: 'GB', age_gender_breakdowns: [{ age_range: '45-54', female: 4 }] },
    { country: 'IN', age_gender_breakdowns: [{ age_range: '18-24', male: 100 }] },
  ] };
  assert.deepEqual(demographics(ad, 'EU'), [{ country: 'DE', age: '35-44', gender: 'male', reach: 1 }, { country: 'DE', age: '35-44', gender: 'female', reach: 0 }]);
  assert.equal(demographics(ad, 'UK').length, 1);
  assert.equal(demographics(ad, 'UK')[0].reach, 4);
});

test('keyword comparison uses medians and maxima, not summed audience reach', () => {
  const ads = [
    { id: '1', page_id: 'a', eu_total_reach: 10, matched_queries: ['AI', 'SEO'] },
    { id: '2', page_id: 'a', eu_total_reach: 30, matched_queries: ['AI'] },
    { id: '3', page_id: 'b', matched_queries: ['AI'] },
  ];
  const rows = keywordComparison(ads, ['AI', 'SEO']);
  assert.equal(rows[0].ads, 3); assert.equal(rows[0].advertisers, 2);
  assert.equal(rows[0].euMedian, 20); assert.equal(rows[0].euMaximum, 30);
  assert.equal(rows[0].ukMedian, null); assert.equal(rows[1].euMedian, 10);
});

test('every reported publishing channel appears, without copying follower counts across channels', () => {
  const channels = channelFollowers({ publisher_platforms: ['facebook', 'instagram', 'messenger', 'threads'] }, {
    channels: [{ platform: 'FACEBOOK', followers: 36 }, { platform: 'INSTAGRAM', followers: 440 }],
  });
  assert.equal(channels.length, 4); assert.equal(channels[0].followers, 36); assert.equal(channels[1].followers, 440);
  assert.equal(channels[2].followers, null); assert.equal(channels[3].followers, null);
});

test('profile lookup keeps Facebook followers and linked Instagram followers distinct', async () => {
  const profile = await advertiserProfile({ token: 'test-token', pageId: '123', fetchImpl: async url => {
    return Response.json(url.searchParams.get('fields').startsWith('instagram') ? { instagram_business_account: { id: '456', username: 'example', followers_count: 440 } } : { id: '123', name: 'Example advertiser', followers_count: 36 });
  } });
  assert.equal(profile.channels[0].followers, 36); assert.equal(profile.channels[1].followers, 440);
});

test('permission failures show unavailable follower counts, rather than zero', async () => {
  const profile = await advertiserProfile({ token: 'test-token', pageId: '123', fetchImpl: async () => Response.json({ error: { code: 10, message: 'Page Public Metadata Access is required' } }, { status: 400 }) });
  assert.equal(profile.channels[0].status, 'permission_required'); assert.equal(profile.channels[0].followers, null);
  assert.equal(profile.channels[1].followers, null);
});

test('Instagram business discovery accepts a verified handle and a connected caller account', async () => {
  const profile = await advertiserProfile({ token: 'test-token', pageId: '123', instagramUsername: '@example', ownInstagramId: '999', fetchImpl: async url => {
    const fields = url.searchParams.get('fields');
    if (fields.startsWith('business_discovery')) return Response.json({ business_discovery: { id: '456', username: 'example', followers_count: 99 } });
    if (fields.startsWith('instagram')) return Response.json({});
    return Response.json({ id: '123', followers_count: 1 });
  } });
  assert.equal(profile.channels[1].followers, 99); assert.equal(profile.channels[1].source, 'Instagram Business Discovery');
});

async function invoke(server, method, url, input, headers = { 'x-meta-access-token': 'test-token' }) {
  const request = { method, url, headers, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(input ?? {})); } };
  const response = new EventEmitter(); let text = '';
  const ended = new Promise(resolve => { response.end = value => { if (value) text += value; resolve(); }; });
  response.writeHead = (status, headers) => { response.status = status; response.headers = headers; response.headersSent = true; };
  response.write = value => { text += value; };
  server.emit('request', request, response); await ended;
  return { status: response.status, headers: response.headers, text };
}

test('Vercel entrypoint serves the page, assets, and config without a port listener', async () => {
  const server = new EventEmitter();
  server.on('request', vercelHandler);
  for (const url of ['/', '/history', '/app.js', '/analysis.mjs', '/app.css', '/geist-latin.woff2', '/api/config']) {
    const result = await invoke(server, 'GET', url, undefined, {});
    assert.equal(result.status, 200, url);
    assert.ok(result.text.length > 0, url);
  }
});

test('shared mode ignores stale browser tokens for all Meta requests', async () => {
  const server = createServer({ persist: false, credentialsImpl: async () => ({ token: 'shared-latest', appId: 'app', sharedMode: true }),
    fetchImpl: async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer shared-latest');
      return Response.json({ data: [] });
    } });
  const response = await invoke(server, 'POST', '/api/test-connection', {});
  assert.equal(JSON.parse(response.text).tokenSource, 'server');
  assert.equal(JSON.parse(response.text).ok, true);
});

test('shared reconnect rejects cross-origin writes and returns only safe connection metadata', async () => {
  let calls = 0;
  const server = createServer({ sharedConfigImpl: async () => ({ supabaseUrl: 'https://project.supabase.co', supabaseServiceKey: 'private' }),
    replaceConnectionImpl: async token => { calls++; assert.equal(token, 'incoming'); return { version: 'new-version', connected: true }; } });
  const input = { accessToken: 'incoming' };
  assert.equal((await invoke(server, 'POST', '/api/connection', input, { origin: 'https://evil.example', host: 'tool.example', 'x-meta-connection-update': '1' })).status, 403);
  assert.equal(calls, 0);
  const response = await invoke(server, 'POST', '/api/connection', input, { origin: 'https://tool.example', host: 'tool.example', 'x-meta-connection-update': '1' });
  assert.equal(response.status, 200); assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(response.text), { connection: { version: 'new-version', connected: true } });
  assert.doesNotMatch(response.text, /incoming|private/);
});

test('the page and configuration load without exposing the env token', async () => {
  const server = createServer({ persist: false });
  const page = await invoke(server, 'GET', '/'); assert.equal(page.status, 200); assert.match(page.text, /Ad Observatory/);
  const config = JSON.parse((await invoke(server, 'GET', '/api/config')).text);
  assert.equal(config.appId, '140872018059136'); assert.equal(config.checkoutMarkets.length, 29);
  assert.equal('accessToken' in config, false); assert.equal('META_ACCESS_TOKEN' in config, false);
  const script = await invoke(server, 'GET', '/app.js'); assert.equal(script.status, 200); assert.match(script.text, /window.FB.login/);
});

test('ad analysis deduplicates IDs, groups matching copy and retains missing dates and text', () => {
  const result = { captured_at: '2026-12-01T12:00:00Z', ads: [
    { id: '1', page_id: 'a', ad_creative_bodies: ['Free trial. Book now.'], ad_delivery_start_time: '2026-11-30T12:00:00Z' },
    { id: '2', page_id: 'b', ad_creative_bodies: ['  FREE TRIAL.  Book now. '], ad_delivery_start_time: '2026-01-01' },
    { id: '3', page_id: 'a' },
    { id: '3', page_id: 'a' },
    { id: '4', page_id: 'c', ad_creative_bodies: ['Limited time: 25% off.'], ad_delivery_start_time: '2027-01-01' },
  ] };
  const output = analyzeAds(result);
  assert.equal(output.total, 4); assert.equal(output.missingCopy, 1);
  assert.equal(output.repeatedGroups, 1); assert.equal(output.repeatedAds, 2);
  assert.equal(output.rows[0].copyGroup, output.rows[1].copyGroup);
  assert.equal(output.counts.trial, 2); assert.equal(output.counts.discount, 1);
  assert.equal(output.rows[0].signals.find(signal => signal.name === 'book').evidence, 'Book now');
  assert.equal(output.ages.Unknown, 2); assert.equal(output.rows[0].ageDays, 1);
});

test('snapshot comparison reports observed IDs without inventing launch or stop events', () => {
  assert.deepEqual(compareSnapshots({ complete: false, ads: [{ id: '1' }, { id: '2' }] },
    { complete: true, ads: [{ id: 2 }, { id: '3' }] }),
    { newlyObserved: ['1'], absent: ['3'], shared: ['2'], partial: true });
});

test('creative thumbnails use snapshot media, never profile images or arbitrary hosts', () => {
  assert.deepEqual(snapshotThumbnail(JSON.stringify({ video_preview_image_url: 'https://scontent.xx.fbcdn.net/video.jpg?a=1&b=2' }).replaceAll('&', '&amp;')),
    { imageUrl: 'https://scontent.xx.fbcdn.net/video.jpg?a=1&b=2', mediaType: 'video' });
  assert.equal(snapshotThumbnail('<img src="https://scontent.xx.fbcdn.net/profile.jpg">'), null);
  assert.equal(snapshotThumbnail(JSON.stringify({ original_image_url: 'https://example.com/image.jpg' })), null);
  assert.equal(snapshotThumbnail(JSON.stringify({ original_image_url: 'https://scontent.xx.fbcdn.net/image.jpg?access_token=secret' })), null);
});

test('creative endpoint keeps credentials server-side and fetches only the fixed snapshot host', async () => {
  let calls = 0;
  const server = createServer({ credentialsImpl: async () => ({ token: 'server-secret' }), fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url.hostname, 'www.facebook.com');
    assert.equal(url.searchParams.get('access_token'), 'server-secret');
    assert.equal(url.searchParams.get('id'), '123');
    assert.equal(options.redirect, 'manual');
    return new Response(JSON.stringify({ original_image_url: 'https://scontent.xx.fbcdn.net/creative.jpg' }));
  } });
  const result = await invoke(server, 'POST', '/api/creative', { adId: '123' }, {});
  assert.equal(JSON.parse(result.text).imageUrl, 'https://scontent.xx.fbcdn.net/creative.jpg');
  assert.doesNotMatch(result.text, /server-secret/);
  assert.equal((await invoke(server, 'POST', '/api/creative', { adId: 'https://example.com' }, {})).status, 400);
  assert.equal(calls, 1);
  const unavailable = createServer({ credentialsImpl: async () => ({ token: 'server-secret' }), fetchImpl: async () => new Response('', { status: 302 }) });
  assert.equal(JSON.parse((await invoke(unavailable, 'POST', '/api/creative', { adId: '123' }, {})).text).imageUrl, null);
});

test('custom delivery dates are validated before querying Meta', () => {
  const valid = { keywords: ['yoga'], dateStart: '2025-11-01', dateEnd: '2025-11-30' };
  assert.equal(validateSearch(valid).dateStart, valid.dateStart);
  for (const dates of [
    { dateStart: '2025-02-30', dateEnd: '2025-03-01' },
    { dateStart: '2025-12-01', dateEnd: '2025-11-01' },
    { dateStart: '2025-11-01' },
    { dateEnd: '2025-11-30' },
    { dateStart: '2025-11-01', dateEnd: '9999-01-01' },
  ]) assert.throws(() => validateSearch({ keywords: ['yoga'], ...dates }));
});

test('custom delivery window reaches every Meta page and is recorded in the result', async () => {
  let calls = 0;
  const server = createServer({ persist: false, waitImpl: async () => {}, fetchImpl: async url => {
    assert.equal(url.searchParams.get('ad_delivery_date_min'), '2025-11-01');
    assert.equal(url.searchParams.get('ad_delivery_date_max'), '2025-11-30');
    assert.equal(url.searchParams.get('ad_active_status'), 'ALL');
    calls++;
    return Response.json({ data: [{ id: String(calls), ad_delivery_start_time: '2025-01-01' }],
      ...(calls === 1 ? { paging: { cursors: { after: 'next' }, next: 'https://graph.facebook.com/next' } } : {}) });
  } });
  const response = await invoke(server, 'POST', '/api/search', { keywords: ['yoga'], countries: ['GB'], status: 'ALL', dateStart: '2025-11-01', dateEnd: '2025-11-30' });
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
  const result = response.text.split('\n\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(message => message.type === 'complete').result;
  assert.equal(result.minimum_delivery_date, '2025-11-01');
  assert.equal(result.maximum_delivery_date, '2025-11-30');
  assert.equal(result.ads.length, 2); // An earlier launch does not exclude delivery within the period.
});

test('web search sends only eligible countries, requests demographics, and compares multiple keywords', async () => {
  const countries = [];
  const server = createServer({ persist: false, waitImpl: async () => {}, fetchImpl: async url => {
    countries.push(JSON.parse(url.searchParams.get('ad_reached_countries')));
    assert.match(url.searchParams.get('fields'), /age_country_gender_reach_breakdown/);
    assert.match(url.searchParams.get('fields'), /impressions/);
    return Response.json({ data: [{ id: '1', page_id: '123', page_name: 'Test fixture', eu_total_reach: 21 }] });
  } });
  const response = await invoke(server, 'POST', '/api/search', { keywords: ['AI', 'SEO'], countries: ['DE', 'IN'] });
  assert.equal(response.status, 200); assert.deepEqual(countries, [['DE'], ['DE']]);
  const complete = response.text.split('\n\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(message => message.type === 'complete').result;
  assert.equal(complete.ads.length, 1); assert.equal(complete.comparisons.length, 2); assert.equal(complete.libraryOnly[0].code, 'IN');
});

test('web search ignores the old depth cap and exhausts every available page', async () => {
  let calls = 0;
  const server = createServer({ persist: false, waitImpl: async () => {}, fetchImpl: async url => {
    calls++;
    assert.equal(url.searchParams.get('limit'), '100');
    return Response.json({ data: [{ id: String(calls), page_id: '123', eu_total_reach: calls === 3 ? 100000 : 10 }],
      ...(calls < 3 ? { paging: { cursors: { after: `page-${calls}` }, next: 'https://graph.facebook.com/next' } } : {}) });
  } });
  const response = await invoke(server, 'POST', '/api/search', { keywords: ['AI'], countries: ['DE'], maxPages: 1 });
  const messages = response.text.split('\n\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  const result = messages.find(message => message.type === 'complete').result;
  assert.equal(calls, 3); assert.equal(result.complete, true); assert.equal(result.ads.length, 3);
  assert.equal(result.comparisons[0].euMaximum, 100000);
  assert.deepEqual(messages.filter(message => message.type === 'batch').map(message => message.uniqueAds), [1, 2, 3]);
});

test('outside EU/UK markets request basic metadata and retain limited-coverage library links', async () => {
  let calls = 0;
  const server = createServer({ persist: false, fetchImpl: async url => {
    calls++;
    assert.deepEqual(JSON.parse(url.searchParams.get('ad_reached_countries')), ['IN', 'US']);
    assert.match(url.searchParams.get('fields'), /ad_creative_bodies/);
    assert.doesNotMatch(url.searchParams.get('fields'), /reach|target_|demographic/);
    return Response.json({ data: [] });
  } });
  const response = await invoke(server, 'POST', '/api/search', { keywords: ['AI'], countries: ['IN', 'US'] });
  assert.equal(response.status, 200); assert.equal(calls, 1);
  const result = response.text.split('\n\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(message => message.type === 'complete').result;
  assert.equal(result.includeReach, false); assert.equal(result.limitedCoverage, true);
  assert.equal(result.libraryOnly.length, 2); assert.deepEqual(result.ads, []);
});

test('reach can be disabled for a mixed EU and US metadata query', async () => {
  const server = createServer({ persist: false, fetchImpl: async url => {
    assert.deepEqual(JSON.parse(url.searchParams.get('ad_reached_countries')), ['DE', 'US']);
    assert.doesNotMatch(url.searchParams.get('fields'), /reach|target_|demographic/);
    return Response.json({ data: [] });
  } });
  const response = await invoke(server, 'POST', '/api/search', { keywords: ['AI'], countries: ['DE', 'US'], includeReach: false });
  assert.match(response.text, /"type":"complete"/);
});

test('profile handles survive denied follower access without inventing handles from names', async () => {
  const profile = await advertiserProfile({ token: 'test-token', pageId: '123', fetchImpl: async url => {
    const fields = url.searchParams.get('fields');
    if (fields === 'followers_count') return Response.json({ error: { code: 10, message: 'Metadata access required' } }, { status: 400 });
    if (fields.includes('username,link')) return Response.json({ id: '123', name: 'Different display name', username: 'actual.page', link: 'https://www.facebook.com/actual.page' });
    return Response.json({ instagram_business_account: { id: '456', username: 'actual.ig', followers_count: 440 } });
  } });
  assert.equal(profile.channels[0].username, 'actual.page');
  assert.equal(profile.channels[0].followers, null); assert.equal(profile.channels[0].metaErrorCode, 10);
  assert.equal(profile.channels[1].username, 'actual.ig');
});

test('Meta authentication errors appear as auth errors and never as zero-ad success', async () => {
  const server = createServer({ persist: false, fetchImpl: async () => Response.json({ error: { code: 190, message: 'Token expired' } }, { status: 400 }) });
  const response = await invoke(server, 'POST', '/api/search', { keywords: ['AI'], countries: ['DE'] });
  assert.match(response.text, /AUTH_REQUIRED/); assert.doesNotMatch(response.text, /"type":"complete"/);
});

test('Meta proof requirements produce a specific setup action', async () => {
  const server = createServer({ persist: false, credentialsImpl: async () => ({ appId: '140872018059136' }), fetchImpl: async () => Response.json({ error: { code: 100, message: 'API calls from the server require an appsecret_proof argument' } }, { status: 400 }) });
  const response = await invoke(server, 'POST', '/api/search', { keywords: ['AI'], countries: ['DE'] });
  assert.match(response.text, /APP_SECRET_REQUIRED/); assert.match(response.text, /META_APP_SECRET/);
  assert.doesNotMatch(response.text, /"type":"complete"/);
});

test('connection test and search sign the browser token using the current server secret', async () => {
  let appSecret = 'first-server-secret';
  const calls = [];
  const server = createServer({ persist: false, waitImpl: async () => {},
    credentialsImpl: async () => ({ token: 'env-token', appSecret, appId: '140872018059136' }),
    fetchImpl: async (url, options) => {
      const token = options.headers.Authorization.slice('Bearer '.length);
      const expected = addAppSecretProof(new URL('https://graph.facebook.com/'), token, appSecret).searchParams.get('appsecret_proof');
      assert.equal(url.searchParams.get('appsecret_proof'), expected);
      calls.push({ token, proof: expected });
      return Response.json({ data: [] });
    },
  });
  const first = JSON.parse((await invoke(server, 'POST', '/api/test-connection', { country: 'GB', keyword: 'AI visibility' })).text);
  assert.equal(first.ok, true); assert.equal(first.proofAttached, true); assert.equal(first.tokenSource, 'browser');
  assert.equal(first.returnedAds, 0); // An accepted empty sample still confirms endpoint access.
  appSecret = 'updated-server-secret';
  const env = JSON.parse((await invoke(server, 'POST', '/api/test-connection', {}, {})).text);
  assert.equal(env.tokenSource, 'server');
  const search = await invoke(server, 'POST', '/api/search', { keywords: ['AI'], countries: ['GB'] });
  assert.match(search.text, /"type":"complete"/);
  assert.deepEqual(calls.map(call => call.token), ['test-token', 'env-token', 'test-token']);
  assert.notEqual(calls[0].proof, calls[2].proof);
  assert.doesNotMatch(JSON.stringify(first), /first-server-secret|test-token|appsecret_proof/);
  assert.doesNotMatch(JSON.stringify(first), new RegExp(calls[0].proof));
});

test('connection test distinguishes signed access denial from a missing proof', async () => {
  const credentialsImpl = async () => ({ token: 'env-token', appSecret: 'test-secret', appId: '140872018059136' });
  const denied = createServer({ persist: false, credentialsImpl, fetchImpl: async () => Response.json({ error: { code: 10, message: 'Application does not have permission for this action' } }, { status: 400 }) });
  const result = JSON.parse((await invoke(denied, 'POST', '/api/test-connection', {})).text);
  assert.equal(result.ok, false); assert.equal(result.proofAttached, true);
  assert.equal(result.code, 'AD_LIBRARY_ACCESS_REQUIRED'); assert.equal(result.details.code, 10);
  assert.match(result.message, /server included the app secret proof/);
  const search = await invoke(denied, 'POST', '/api/search', { keywords: ['AI'], countries: ['GB'] });
  assert.match(search.text, /AD_LIBRARY_ACCESS_REQUIRED/);
  assert.doesNotMatch(search.text, /"type":"complete"/);
  const script = await invoke(denied, 'GET', '/app.js');
  assert.doesNotMatch(script.text, /Test this query in Graph API Explorer/);
  assert.match(script.text, /\/api\/test-connection/);
});

test('US impression probe distinguishes a missing metric from zero and reports its signed request', async () => {
  const server = createServer({ persist: false,
    credentialsImpl: async () => ({ token: 'env-token', appSecret: 'secret', appId: '140872018059136' }),
    fetchImpl: async url => {
      assert.equal(url.searchParams.get('fields'), 'id,page_name,impressions');
      assert.equal(url.searchParams.get('ad_reached_countries'), '["US"]');
      assert.ok(url.searchParams.get('appsecret_proof'));
      return Response.json({ data: [{ id: '1', page_name: 'Sample' }, { id: '2', impressions: { lower_bound: '0', upper_bound: '999' } }] });
    },
  });
  const result = JSON.parse((await invoke(server, 'POST', '/api/test-connection', { country: 'US', probeImpressions: true }, {})).text);
  assert.equal(result.tokenSource, 'server'); assert.equal(result.adsWithImpressions, 1);
  assert.equal(result.sample[0].impressions, null);
  assert.equal(result.sample[1].impressions.lower_bound, '0');
});


test('advertiser totals deduplicate ads, preserve missing impressions and ranges, and sort by latest start', () => {
  const ads = [
    { id: '1', page_id: 'a', page_name: 'Alpha', impressions: { lower_bound: '10000', upper_bound: '14999' }, ad_delivery_start_time: '2026-11-01' },
    { id: '2', page_id: 'a', page_name: 'Alpha', impressions: 25, ad_delivery_start_time: '2026-12-01' },
    { id: '3', page_id: 'a', page_name: 'Alpha' },
    { id: '4', page_id: 'b', page_name: 'Beta', ad_delivery_start_time: '2026-12-08' },
    { id: '5', page_id: 'c', page_name: 'Gamma', impressions: { lower_bound: '20000' } },
    { id: '6', page_id: 'd', page_name: 'Delta', impressions: 0 },
  ];
  const rows = advertiserSummary([...ads, ads[0]]);
  assert.deepEqual(rows.map(row => row.id), ['c', 'a', 'd', 'b']);
  assert.equal(rows[1].ads.length, 3);
  assert.deepEqual(rows[1].impressions, { lower: 10025, upper: 15024, reported: 2 });
  assert.equal(rows[0].impressions.upper, null);
  assert.equal(rows[3].impressions.reported, 0);
  assert.deepEqual(advertiserSummary(ads, 'newest').map(row => row.id), ['b', 'a', 'd', 'c']);
});

test('overview filters combine exact advertiser identity, keyword, platform, and reported reach including zero', () => {
  const ads = [
    { id: '1', page_id: '10', page_name: 'Example', eu_total_reach: 0, publisher_platforms: ['instagram'], matched_queries: ['AI'] },
    { id: '2', page_id: '100', page_name: 'Example Two', eu_total_reach: 100, publisher_platforms: ['instagram'], matched_queries: ['AI'] },
    { id: '3', page_id: '10', page_name: 'Example', publisher_platforms: ['facebook'], matched_queries: ['SEO'] },
  ];
  assert.deepEqual(filterResearchAds(ads, { reachOnly: true }).map(ad => ad.id), ['1', '2']);
  assert.deepEqual(filterResearchAds(ads, { advertiser: '10', keyword: 'AI', platform: 'INSTAGRAM', reachOnly: true }).map(ad => ad.id), ['1']);
  assert.deepEqual(filterResearchAds(ads, { keyword: 'SEO' }).map(ad => ad.id), ['3']);
});
