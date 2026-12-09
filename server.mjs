import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { collect, csv, prepareRows, redact, requestAds, deliveryDateRange } from './research.mjs';
import { CHECKOUT_MARKETS, ALL_MARKETS, CHECKOUT_CURRENCIES, PRICING_VERSION, marketCoverage, libraryLink } from './markets.mjs';
import { advertiserProfile, discoverOwnInstagram } from './profiles.mjs';
import { keywordComparison } from './data.mjs';
import { readCredentials, readEnvironmentCredentials, describeMetaError } from './credentials.mjs';
import { replaceSharedConnection } from './shared-connection.mjs';
import { creativePreview } from './creative.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const profileCache = new Map();
const igCache = new Map();
const baseConfig = JSON.parse(await fs.readFile(path.join(ROOT, 'research-config.json'), 'utf8'));
const getToken = (request, credentials) => credentials.sharedMode ? credentials.token : request.headers['x-meta-access-token']?.trim() || credentials.token;
const credentialKey = token => createHash('sha256').update(token).digest('hex').slice(0, 24);

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}
async function body(request) {
  let text = '';
  for await (const chunk of request) { text += chunk; if (text.length > 1_000_000) throw new Error('Request is too large.'); }
  return JSON.parse(text || '{}');
}
export function validateSearch(input) {
  const keywords = [...new Set((Array.isArray(input.keywords) ? input.keywords : []).map(value => String(value).trim()).filter(Boolean))];
  if (!keywords.length || keywords.length > 200 || keywords.some(value => value.length > 100)) throw new Error('Enter one to 200 keywords, each at most 100 characters.');
  const countries = Array.isArray(input.countries) ? input.countries : CHECKOUT_MARKETS.map(market => market.code);
  const known = new Set(ALL_MARKETS.map(market => market.code));
  if (!countries.length || countries.some(code => !known.has(code))) throw new Error('Choose valid target countries.');
  if (!['ACTIVE', 'ALL', 'INACTIVE'].includes(input.status ?? 'ACTIVE')) throw new Error('Choose a valid ad status.');
  if (input.includeReach != null && typeof input.includeReach !== 'boolean') throw new Error('Choose whether to include reach metrics.');
  if (input.runId != null && (typeof input.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.runId))) throw new Error('Choose a valid search ID.');
  const lookbackDays = Math.min(365, Math.max(1, Number(input.lookbackDays) || 90));
  const dates = deliveryDateRange({ ...input, lookbackDays });
  return { ...dates, runId: input.runId, keywords, coverage: marketCoverage(countries), status: input.status ?? 'ACTIVE',
    includeReach: input.includeReach !== false,
    lookbackDays,
  };
}

export function createServer(options = {}) {
  return http.createServer(createRequestHandler(options));
}

export function createRequestHandler({ fetchImpl = fetch, persist = true, waitImpl, credentialsImpl = readCredentials,
  sharedConfigImpl = readEnvironmentCredentials, replaceConnectionImpl = replaceSharedConnection } = {}) {
  return async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (request.method === 'POST' && url.pathname === '/api/connection') {
        const origin = request.headers.origin;
        const host = request.headers['x-forwarded-host'] || request.headers.host;
        if (request.headers['x-meta-connection-update'] !== '1' || !origin || new URL(origin).host !== host) {
          return json(response, 403, { error: 'Update the connection from this site.' });
        }
        const config = await sharedConfigImpl();
        if (!config.supabaseUrl || !config.supabaseServiceKey) return json(response, 503, { error: 'Configure Supabase to save the shared connection.' });
        const input = await body(request);
        const connection = await replaceConnectionImpl(input.accessToken, { ...config, apiVersion: baseConfig.apiVersion });
        return json(response, 200, { connection });
      }
      const credentials = url.pathname.startsWith('/api/') ? await credentialsImpl() : {};
      if (request.method === 'POST' && url.pathname === '/api/creative') {
        const input = await body(request);
        if (!/^\d{1,30}$/.test(input.adId ?? '')) return json(response, 400, { error: 'A valid Ad Library ID is required.' });
        const token = getToken(request, credentials);
        if (!token) return json(response, 401, { error: 'Connect Meta to load this creative.' });
        try {
          const preview = await creativePreview({ adId: input.adId, token, appSecret: credentials.appSecret, fetchImpl });
          return json(response, 200, preview ?? { imageUrl: null, message: 'Meta did not make a thumbnail available. View the original ad to see its creative.' });
        } catch {
          return json(response, 200, { imageUrl: null, message: 'The creative preview could not load. View the original ad to see its creative.' });
        }
      }
      if (request.method === 'GET' && url.pathname === '/api/config') {
        return json(response, 200, { appId: credentials.appId, apiVersion: baseConfig.apiVersion,
          sharedConnectionMode: Boolean(credentials.sharedMode), storageReady: credentials.storageReady ?? false, storageMessage: credentials.storageMessage ?? null, connection: credentials.connection ?? null, serverTokenAvailable: Boolean(credentials.token), appSecretAvailable: Boolean(credentials.appSecret), markets: ALL_MARKETS,
          checkoutMarkets: CHECKOUT_MARKETS, currencies: CHECKOUT_CURRENCIES, pricingVersion: PRICING_VERSION,
        });
      }
      if (request.method === 'POST' && url.pathname === '/api/test-connection') {
        const input = await body(request);
        const token = getToken(request, credentials);
        const diagnostic = { appId: credentials.appId, apiVersion: baseConfig.apiVersion,
          tokenSource: !credentials.sharedMode && request.headers['x-meta-access-token'] ? 'browser' : 'server',
          appSecretAvailable: Boolean(credentials.appSecret), proofAttached: Boolean(token && credentials.appSecret),
        };
        if (!token) return json(response, 200, { ...diagnostic, ok: false, code: 'AUTH_REQUIRED', message: 'Connect Facebook or add an access token first.' });
        const country = ALL_MARKETS.find(market => market.code === input.country)?.code || 'GB';
        const keyword = String(input.keyword || 'AI visibility').trim().slice(0, 100);
        const probeImpressions = input.probeImpressions === true;
        const fields = probeImpressions ? 'id,page_name,impressions' : 'id,page_name';
        try {
          // Keep this probe small and independent of optional reach/profile fields.
          const result = await requestAds({ token, appSecret: credentials.appSecret, version: baseConfig.apiVersion,
            params: { ad_type: 'ALL', ad_reached_countries: JSON.stringify([country]), search_terms: keyword, fields, limit: probeImpressions ? 5 : 1 },
            fetchImpl, ...(waitImpl ? { wait: waitImpl } : {}),
          });
          return json(response, 200, { ...diagnostic, ok: true, code: 'CONNECTED',
            message: `Meta accepted the ${diagnostic.proofAttached ? 'signed ' : ''}Ad Library request. You can search ads.`, returnedAds: result.data.length,
            ...(probeImpressions ? { country, keyword, requestedFields: fields.split(','),
              adsWithImpressions: result.data.filter(ad => ad.impressions != null).length,
              sample: result.data.map(ad => ({ id: ad.id, page_name: ad.page_name, impressions: ad.impressions ?? null })) } : {}),
          });
        } catch (error) {
          return json(response, 200, { ...diagnostic, ok: false, ...describeMetaError(error, credentials.appSecret),
            details: { message: redact(error.message, token), ...error.details },
          });
        }
      }
      if (request.method === 'POST' && url.pathname === '/api/search') {
        const search = validateSearch(await body(request));
        const manualLinks = search.coverage.libraryOnly.map(market => ({ ...market,
          searches: search.keywords.map(keyword => ({ keyword, url: libraryLink(keyword, market.code) })),
        }));
        // Outside EU/UK, try the archive's basic metadata and retain public-library links.
        // Removing reach fields does not expand which ads Meta makes available.
        const includeReach = search.includeReach && search.coverage.apiCountries.length > 0;
        const queryCountries = includeReach ? search.coverage.apiCountries : search.coverage.selected.map(market => market.code);
        const token = getToken(request, credentials);
        if (!token) return json(response, 401, { error: 'Connect Facebook or add an access token to search.', code: 'AUTH_REQUIRED' });
        const runId = search.runId || randomUUID();
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        let closed = false;
        const abort = new AbortController();
        response.on('close', () => { closed = true; abort.abort(); });
        const send = event => { if (!closed) response.write(`data: ${JSON.stringify(event)}\n\n`); };
        send({ type: 'start', result: { runId, keywords: search.keywords, captured_at: new Date().toISOString(),
          includeReach, countries: queryCountries, selectedCountries: search.coverage.selected,
          libraryOnly: manualLinks, limitedCoverage: search.coverage.libraryOnly.length > 0, complete: false, searches: [], errors: [] } });
        send({ type: 'progress', message: `Searching ${search.keywords.length} keywords across ${queryCountries.length} markets${includeReach ? ' with reach metrics' : ' for available ad details'}…` });
        const snapshot = await collect({ token, appSecret: credentials.appSecret, signal: abort.signal,
          onPage: page => send({ type: 'batch', ...page }), fetchImpl: (url, options) => fetchImpl(url, {
          ...options, signal: AbortSignal.any([options.signal, abort.signal]),
        }), ...(waitImpl ? { wait: waitImpl } : {}), config: {
          ...baseConfig, countries: queryCountries, activeStatus: search.status, includeReach,
          lookbackDays: search.lookbackDays, dateStart: search.dateStart, dateEnd: search.dateEnd, limit: 100, maxPagesPerSearch: null,
          searches: search.keywords.map(term => ({ term, segment: 'Keyword research' })), pageIds: [],
        }, log: message => send({ type: 'progress', message }) });
        if (snapshot.errors.length && !snapshot.ads.length) {
          const error = snapshot.errors[0];
          send({ type: 'error', ...describeMetaError({ message: error.message, details: error }, credentials.appSecret), details: error,
            includeReach, countries: queryCountries, libraryOnly: manualLinks });
          return response.end();
        }
        const result = { ...snapshot, runId, keywords: search.keywords,
          includeReach, limitedCoverage: search.coverage.libraryOnly.length > 0,
          selectedCountries: search.coverage.selected, libraryOnly: manualLinks,
          comparisons: keywordComparison(snapshot.ads, search.keywords), tokenSource: !credentials.sharedMode && request.headers['x-meta-access-token'] ? 'browser' : 'server',
        };
        if (closed) return response.end();
        const output = path.join(ROOT, 'outputs');
        if (persist) {
          await fs.mkdir(output, { recursive: true });
          await fs.writeFile(path.join(output, `web-${runId}.json`), JSON.stringify(redact(result, token), null, 2));
        }
        send({ type: 'complete', result });
        return response.end();
      }
      if (request.method === 'POST' && url.pathname === '/api/advertiser') {
        const token = getToken(request, credentials);
        if (!token) return json(response, 401, { error: 'Connect Facebook to load advertiser profiles.' });
        const input = await body(request);
        if (!/^\d{1,30}$/.test(input.pageId ?? '')) return json(response, 400, { error: 'A Facebook Page ID is required.' });
        const ownInstagramId = input.ownInstagramId || igCache.get(credentialKey(token)) || credentials.ownInstagramId;
        const key = `${credentialKey(token + (credentials.appSecret || ''))}:${input.pageId}:${input.instagramUsername ?? ''}:${ownInstagramId ?? ''}`;
        const cached = profileCache.get(key);
        if (!input.refresh && cached && Date.now() - cached.at < 900_000) return json(response, 200, cached.data);
        const profile = await advertiserProfile({ token, pageId: input.pageId,
          instagramUsername: input.instagramUsername, ownInstagramId,
          appSecret: credentials.appSecret, fetchImpl, version: baseConfig.apiVersion,
        });
        if (profileCache.size >= 300) profileCache.delete(profileCache.keys().next().value);
        profileCache.set(key, { at: Date.now(), data: profile });
        return json(response, 200, profile);
      }
      if (request.method === 'POST' && url.pathname === '/api/instagram-accounts') {
        const token = getToken(request, credentials);
        if (!token) return json(response, 401, { error: 'Connect Facebook first.' });
        const accounts = await discoverOwnInstagram(token, { appSecret: credentials.appSecret, fetchImpl, version: baseConfig.apiVersion });
        if (accounts[0]?.id) igCache.set(credentialKey(token), accounts[0].id);
        return json(response, 200, { accounts });
      }
      if (request.method === 'GET' && url.pathname === '/api/export') {
        const id = url.searchParams.get('run');
        if (!/^[a-f0-9-]{36}$/.test(id ?? '')) return json(response, 400, { error: 'Choose a completed search.' });
        const snapshot = JSON.parse(await fs.readFile(path.join(ROOT, 'outputs', `web-${id}.json`), 'utf8'));
        if (url.searchParams.get('format') === 'json') {
          response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="meta-research-${id}.json"` });
          return response.end(JSON.stringify(snapshot, null, 2));
        }
        const rows = prepareRows(snapshot.ads, snapshot.captured_at);
        const columns = ['ad_id', 'page_id', 'advertiser', 'matched_queries', 'creative_text', 'headlines', 'platforms', 'delivery_start', 'eu_reported_reach', 'uk_reported_reach', 'ad_library_url'];
        response.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="meta-research-${id}.csv"` });
        return response.end(csv(rows, columns));
      }
      if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed.' });
      const files = { '/': ['public/index.html', 'text/html'], '/app.css': ['public/app.css', 'text/css'], '/app.js': ['public/app.js', 'text/javascript'], '/shared.mjs': ['public/shared.mjs', 'text/javascript'], '/analysis.mjs': ['public/analysis.mjs', 'text/javascript'],
        '/history': ['public/history.html', 'text/html'], '/history.js': ['public/history.js', 'text/javascript'], '/history.css': ['public/history.css', 'text/css'], '/history-store.mjs': ['public/history-store.mjs', 'text/javascript'],
        '/theme.js': ['public/theme.js', 'text/javascript'], '/theme.css': ['public/theme.css', 'text/css'],
        '/geist-latin.woff2': ['public/geist-latin.woff2', 'font/woff2'], '/geist-latin-ext.woff2': ['public/geist-latin-ext.woff2', 'font/woff2'],
        '/omnibuz-mark.svg': ['public/omnibuz-mark.svg', 'image/svg+xml'], '/omnibuz-reverse.svg': ['public/omnibuz-reverse.svg', 'image/svg+xml'], '/omnibuz-icon.svg': ['public/omnibuz-icon.svg', 'image/svg+xml'],
      };
      for (const name of ['facebook', 'instagram', 'threads', 'messenger', 'whatsapp', 'meta', 'oculus', 'television']) files[`/icons/${name}.svg`] = [`public/icons/${name}.svg`, 'image/svg+xml'];
      const file = files[url.pathname];
      if (!file) return json(response, 404, { error: 'Not found.' });
      response.writeHead(200, { 'Content-Type': `${file[1]}; charset=utf-8`, 'Cache-Control': 'no-store' });
      response.end(await fs.readFile(path.join(ROOT, file[0])));
    } catch (error) {
      if (response.headersSent) { response.write(`data: ${JSON.stringify({ type: 'error', message: error.message })}\n\n`); return response.end(); }
      json(response, error.code === 'ENOENT' ? 404 : error.details?.httpStatus ?? 400, { error: error.message });
    }
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const portIndex = process.argv.indexOf('--port');
  const port = Number(portIndex >= 0 ? process.argv[portIndex + 1] : process.env.PORT || 3001);
  createServer().listen(port, '0.0.0.0', () => console.log(`Omnibuz Ad Observatory\nLocal: http://localhost:${port}`));
}
