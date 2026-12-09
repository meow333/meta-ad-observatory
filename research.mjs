import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReach } from './public/shared.mjs';
import { addAppSecretProof, readCredentials } from './credentials.mjs';
export { readReach };

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const FIELDS = [
  'id', 'page_id', 'page_name', 'ad_creation_time',
  'ad_delivery_start_time', 'ad_delivery_stop_time',
  'ad_creative_bodies', 'ad_creative_link_titles',
  'ad_creative_link_descriptions', 'ad_creative_link_captions',
  'ad_snapshot_url', 'publisher_platforms', 'impressions',
  'eu_total_reach', 'total_reach_by_location',
  'age_country_gender_reach_breakdown', 'target_ages', 'target_gender', 'target_locations',
];
const METADATA_FIELDS = FIELDS.filter(field => !['eu_total_reach', 'total_reach_by_location', 'age_country_gender_reach_breakdown', 'target_ages', 'target_gender', 'target_locations'].includes(field));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export class MetaApiError extends Error {
  constructor(message, details = {}) { super(message); this.name = 'MetaApiError'; this.details = details; }
}

export function redact(value, token = '') {
  if (typeof value === 'string') {
    let clean = token ? value.split(token).join('[REDACTED]') : value;
    return clean.replace(/([?&](?:access_token|appsecret_proof|app_secret)=)[^&#\s]*/gi, '$1[REDACTED]');
  }
  if (Array.isArray(value)) return value.map(item => redact(item, token));
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).filter(([key]) => !['access_token', 'appsecret_proof', 'app_secret'].includes(key)).map(([key, item]) => [key, redact(item, token)])
  );
  return value;
}

export async function requestAds({ token, appSecret, version, params, fetchImpl = fetch, wait = sleep }) {
  const url = new URL(`https://graph.facebook.com/${version}/ads_archive`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  addAppSecretProof(url, token, appSecret);
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(25_000),
      });
    } catch (error) {
      throw new MetaApiError(`Cannot reach graph.facebook.com: ${error.cause?.code ?? error.name ?? 'network error'}.`, { kind: 'network' });
    }
    let body;
    try { body = await response.json(); } catch {
      throw new MetaApiError('Meta returned an unreadable response.', { httpStatus: response.status });
    }
    if (response.ok && !body.error) {
      if (!Array.isArray(body.data)) throw new MetaApiError('Meta did not return an ads list.');
      return body;
    }
    const rateLimited = response.status === 429 || [4, 17, 32, 613].includes(body.error?.code);
    if (attempt < 2 && (rateLimited || response.status >= 500)) {
      await wait(2 ** attempt * 2_000);
      continue;
    }
    throw new MetaApiError(redact(body.error?.message ?? `Meta returned HTTP ${response.status}.`, token), {
      kind: 'meta', httpStatus: response.status,
      code: body.error?.code ?? null, subcode: body.error?.error_subcode ?? null,
    });
  }
}

export function mergeAd(map, ad, query) {
  if (!ad.id) return;
  const previous = map.get(String(ad.id));
  map.set(String(ad.id), {
    ...ad,
    matched_queries: [...new Set([...(previous?.matched_queries ?? []), query.term])],
    matched_segments: [...new Set([...(previous?.matched_segments ?? []), query.segment])],
  });
}

export function csv(rows, columns) {
  const cell = value => {
    let text = value == null ? '' : Array.isArray(value) ? value.join(' | ') : String(value);
    if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return [columns, ...rows.map(row => columns.map(column => row[column]))]
    .map(row => row.map(cell).join(',')).join('\n') + '\n';
}

export function prepareRows(ads, capturedAt, previousSnapshot = null) {
  const previousAds = new Map((previousSnapshot?.ads ?? []).map(ad => [String(ad.id), ad]));
  const observationGap = previousSnapshot ? Date.parse(capturedAt) - Date.parse(previousSnapshot.captured_at) : NaN;
  const change = (current, previous) => {
    if (!Number.isFinite(observationGap) || observationGap <= 0 || current == null || previous == null) return null;
    return current - previous;
  };
  return ads.map(ad => {
    const reach = readReach(ad);
    const previous = previousAds.get(String(ad.id));
    const previousReach = previous ? readReach(previous) : { eu: null, uk: null };
    const start = Date.parse(ad.ad_delivery_start_time);
    const end = Math.min(Date.parse(ad.ad_delivery_stop_time) || Date.parse(capturedAt), Date.parse(capturedAt));
    const elapsedDays = Number.isFinite(start) && end >= start ? Math.floor((end - start) / 86_400_000) + 1 : null;
    const delta = change(reach.eu, previousReach.eu);
    return {
      ad_id: String(ad.id), page_id: ad.page_id, advertiser: ad.page_name,
      matched_segments: ad.matched_segments, matched_queries: ad.matched_queries,
      creative_text: ad.ad_creative_bodies, headlines: ad.ad_creative_link_titles,
      descriptions: ad.ad_creative_link_descriptions, display_captions: ad.ad_creative_link_captions,
      platforms: ad.publisher_platforms,
      delivery_start: ad.ad_delivery_start_time, delivery_stop: ad.ad_delivery_stop_time,
      elapsed_calendar_days: elapsedDays,
      eu_reported_reach: reach.eu, uk_reported_reach: reach.uk,
      previous_observed_at: previous ? previousSnapshot.captured_at : null,
      eu_reported_reach_change: delta,
      uk_reported_reach_change: change(reach.uk, previousReach.uk),
      reach_revision: delta != null && delta < 0 ? 'REPORTED_REACH_DECREASED' : '',
      captured_at: capturedAt,
      ad_library_url: `https://www.facebook.com/ads/library/?id=${encodeURIComponent(ad.id)}`,
      snapshot_url: ad.ad_snapshot_url,
    };
  });
}

async function previousSnapshot(outputDir, scope) {
  let files;
  try { files = (await fs.readdir(outputDir)).filter(file => file.endsWith('.json') && file.startsWith('ads-')).sort().reverse(); }
  catch { return null; }
  for (const file of files) {
    try {
      const candidate = JSON.parse(await fs.readFile(path.join(outputDir, file), 'utf8'));
      // A capped sample still supports per-ad comparisons when the ad appears
      // in both observations. Missing ads are never assigned zero reach.
      if (candidate.scope === scope && candidate.errors?.length === 0) return candidate;
    } catch { /* ignore incomplete files */ }
  }
  return null;
}

export function deliveryDateRange(config, capturedAt = new Date().toISOString()) {
  const today = capturedAt.slice(0, 10);
  if (config.dateStart != null || config.dateEnd != null) {
    for (const value of [config.dateStart, config.dateEnd]) {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
          !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
        throw new Error('Choose valid start and end dates.');
      }
    }
    if (config.dateStart > config.dateEnd) throw new Error('Start date must be on or before end date.');
    if (config.dateEnd > today) throw new Error('End date cannot be in the future.');
    return { dateStart: config.dateStart, dateEnd: config.dateEnd };
  }
  return { dateStart: new Date(Date.parse(capturedAt) - (config.lookbackDays || 90) * 86_400_000).toISOString().slice(0, 10), dateEnd: today };
}

export async function collect({ token, appSecret, config, fetchImpl = fetch, wait = sleep, log = console.log, checkOnly = false, signal, onPage = () => {} }) {
  const ads = new Map();
  const searches = [];
  const errors = [];
  let cancelled = false;
  const pageLimit = checkOnly ? 1 : Number.isFinite(config.maxPagesPerSearch) && config.maxPagesPerSearch > 0 ? Math.floor(config.maxPagesPerSearch) : Infinity;
  let selectedFields = [...(config.includeReach === false ? METADATA_FIELDS : FIELDS)];
  const capturedAt = new Date().toISOString();
  const { dateStart, dateEnd } = deliveryDateRange(config, capturedAt);
  const queries = checkOnly ? config.searches.slice(0, 1) : [...config.searches];
  for (let index = 0; index < (config.pageIds ?? []).length && !checkOnly; index += 10) {
    queries.push({ segment: 'Selected advertisers', term: `pages:${config.pageIds.slice(index, index + 10).join(',')}`, pageIds: config.pageIds.slice(index, index + 10) });
  }
  for (const query of queries) {
    const record = { query: query.term, segment: query.segment, pages: 0, returned_records: 0, truncated: false, error: null };
    let after;
    const cursors = new Set();
    try {
      for (let page = 0; page < pageLimit; page++) {
        signal?.throwIfAborted();
        const params = {
          ad_type: 'ALL', ad_active_status: config.activeStatus,
          ad_reached_countries: JSON.stringify(config.countries),
          ad_delivery_date_min: dateStart, ad_delivery_date_max: dateEnd,
          fields: selectedFields.join(','), limit: checkOnly ? 5 : config.limit,
          ...(query.pageIds ? { search_page_ids: JSON.stringify(query.pageIds) } : { search_terms: query.term, search_type: 'KEYWORD_UNORDERED' }),
          ...(after ? { after } : {}),
        };
        let body;
        try { body = await requestAds({ token, appSecret, version: config.apiVersion, params, fetchImpl, wait }); }
        catch (error) {
          // This reach field is newer than some supported API versions.
          if (error.details?.code !== 100 || !error.message.includes('total_reach_by_location')) throw error;
          selectedFields = selectedFields.filter(field => field !== 'total_reach_by_location');
          params.fields = selectedFields.join(',');
          body = await requestAds({ token, appSecret, version: config.apiVersion, params, fetchImpl, wait });
          log('This API version does not expose UK total reach. UK cells will remain blank.');
        }
        for (const ad of body.data) mergeAd(ads, redact(ad, token), query);
        record.pages++; record.returned_records += body.data.length;
        const nextCursor = body.paging?.cursors?.after;
        // Meta documents an empty data page as the end, even when a stale next link is present.
        record.truncated = body.data.length > 0 && Boolean(body.paging?.next);
        await onPage({ query: query.term, pages: record.pages, returnedRecords: record.returned_records,
          uniqueAds: ads.size, hasMore: record.truncated,
          ads: [...new Set(body.data.map(ad => String(ad.id)))].map(id => ads.get(id)).filter(Boolean) });
        signal?.throwIfAborted();
        if (!record.truncated) break;
        if (!nextCursor || cursors.has(nextCursor)) {
          throw new MetaApiError('Meta returned another page without a usable new cursor.');
        }
        cursors.add(nextCursor);
        after = nextCursor;
        if (page + 1 < pageLimit) await wait(config.delayMs);
      }
      log(`${query.term}: ${record.returned_records} records${record.truncated ? ' (more pages available)' : ''}.`);
    } catch (error) {
      if (signal?.aborted) { cancelled = true; record.cancelled = true; record.truncated = true; searches.push(record); break; }
      record.error = { message: error.message, ...error.details };
      errors.push({ query: query.term, ...record.error });
      // A blocked network or an unusable token cannot recover in another search.
      if (error.details?.kind === 'network' || [10, 190, 200].includes(error.details?.code) || searches.length === 0) {
        searches.push(record); break;
      }
    }
    searches.push(record);
    if (searches.length < queries.length) await wait(config.delayMs);
  }
  return {
    captured_at: capturedAt, api_version: config.apiVersion,
    countries: config.countries, active_status_filter: config.activeStatus,
    minimum_delivery_date: dateStart, maximum_delivery_date: dateEnd, requested_fields: selectedFields,
    scope: JSON.stringify({ countries: config.countries, activeStatus: config.activeStatus, searches: queries }),
    cancelled, complete: !cancelled && errors.length === 0 && searches.length === queries.length && searches.every(record => !record.truncated),
    searches, errors, ads: [...ads.values()],
  };
}

async function main() {
  const { token, appSecret } = await readCredentials();
  if (!token) throw new Error('Set META_ACCESS_TOKEN in META-RESEARCH/.env.local.');
  const config = JSON.parse(await fs.readFile(path.join(ROOT, 'research-config.json'), 'utf8'));
  const checkOnly = process.argv.includes('--check');
  const outputDir = path.join(ROOT, 'outputs');
  await fs.mkdir(outputDir, { recursive: true });
  const snapshot = await collect({ token, appSecret, config, checkOnly });
  const stamp = snapshot.captured_at.replace(/[:.]/g, '-');
  const prior = checkOnly ? null : await previousSnapshot(outputDir, snapshot.scope);
  const jsonFile = path.join(outputDir, `${snapshot.errors.length && snapshot.ads.length === 0 ? 'diagnostic' : checkOnly ? 'check' : 'ads'}-${stamp}.json`);
  await fs.writeFile(jsonFile, JSON.stringify(redact(snapshot, token), null, 2) + '\n');
  if (snapshot.errors.length) {
    for (const error of snapshot.errors) console.error(`${error.query}: ${error.message}`);
    console.error(`Saved request status to ${jsonFile}.`);
    if (!snapshot.ads.length) { process.exitCode = 1; return; }
  }
  if (checkOnly) { console.log(`Meta accepted the request. Returned ${snapshot.ads.length} ads. Saved ${jsonFile}.`); return; }
  const rows = prepareRows(snapshot.ads, snapshot.captured_at, prior);
  const columns = [
    'ad_id', 'page_id', 'advertiser', 'matched_segments', 'matched_queries',
    'creative_text', 'headlines', 'descriptions', 'display_captions', 'platforms',
    'delivery_start', 'delivery_stop', 'elapsed_calendar_days',
    'eu_reported_reach', 'uk_reported_reach', 'previous_observed_at',
    'eu_reported_reach_change', 'uk_reported_reach_change', 'reach_revision',
    'captured_at', 'ad_library_url', 'snapshot_url',
  ];
  await fs.writeFile(path.join(outputDir, `ads-${stamp}.csv`), csv(rows, columns));
  const ranked = rows.filter(row => row.eu_reported_reach != null)
    .sort((a, b) => b.eu_reported_reach - a.eu_reported_reach);
  const summary = {
    captured_at: snapshot.captured_at, unique_ads: rows.length,
    distinct_advertisers: new Set(rows.map(row => row.page_id)).size,
    coverage_complete: snapshot.complete,
    ads_with_eu_reach: ranked.length,
    ads_with_uk_reach: rows.filter(row => row.uk_reported_reach != null).length,
    previous_snapshot_at: prior?.captured_at ?? null,
    highest_reported_eu_reach: ranked.slice(0, 20).map(row => ({
      advertiser: row.advertiser, ad_id: row.ad_id, eu_reported_reach: row.eu_reported_reach,
      elapsed_calendar_days: row.elapsed_calendar_days, headlines: row.headlines,
      ad_library_url: row.ad_library_url,
    })),
    interpretation: [
      'Reported reach does not establish clicks, leads, purchases or profitability.',
      'EU reach includes all EU locations reached by the ad, not only the search countries.',
      'Do not add reach across ads: audiences can overlap.',
      'Elapsed calendar days do not prove continuous delivery or current spending.',
      'Search results require manual relevance review; query matches do not establish direct competition.',
      'Reach changes require two comparable observations and can decrease when Meta revises its estimates.',
      'This official API does not supply India or US commercial-ad reach.',
    ],
  };
  await fs.writeFile(path.join(outputDir, `summary-${stamp}.json`), JSON.stringify(summary, null, 2) + '\n');
  console.log(`Saved ${rows.length} unique ads and ${summary.distinct_advertisers} advertisers to ${outputDir}.`);
  if (!snapshot.complete) console.log('Coverage is partial. Read the search records before comparing advertiser counts.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
