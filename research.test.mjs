import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readReach, redact, mergeAd, prepareRows, collect, requestAds, csv } from './research.mjs';

const config = {
  apiVersion: 'v26.0', countries: ['IE'], activeStatus: 'ACTIVE',
  lookbackDays: 90, limit: 100, maxPagesPerSearch: 2, delayMs: 0,
  searches: [{ segment: 'AI recommendations', term: 'AI visibility' }], pageIds: [],
};
const wait = async () => {};

test('reach preserves missing values and reported zero separately', () => {
  assert.deepEqual(readReach({}), { eu: null, uk: null });
  assert.deepEqual(readReach({ eu_total_reach: 0 }), { eu: 0, uk: null });
  assert.deepEqual(readReach({ total_reach_by_location: [{ key: 'EU', value: '80' }, { key: 'UK', value: 30 }] }), { eu: 80, uk: 30 });
  assert.deepEqual(readReach({ eu_total_reach: 50, total_reach_by_location: { EU: 50, UK: 20 } }), { eu: 50, uk: 20 });
});

test('deduplication keeps every query match without adding reach', () => {
  const ads = new Map();
  mergeAd(ads, { id: '1', eu_total_reach: 10 }, { term: 'AI visibility', segment: 'AI' });
  mergeAd(ads, { id: '1', eu_total_reach: 10 }, { term: 'ChatGPT', segment: 'AI' });
  assert.equal(ads.size, 1);
  assert.deepEqual(ads.get('1').matched_queries, ['AI visibility', 'ChatGPT']);
  assert.equal(ads.get('1').eu_total_reach, 10);
});

test('reach changes need comparable observations and preserve downward revisions', () => {
  const ads = [{ id: '1', eu_total_reach: 80 }, { id: '2', eu_total_reach: 10 }, { id: '3' }];
  const prior = { captured_at: '2026-12-01T00:00:00Z', ads: [{ id: '1', eu_total_reach: 100 }] };
  const rows = prepareRows(ads, '2026-12-08T00:00:00Z', prior);
  assert.equal(rows[0].eu_reported_reach_change, -20);
  assert.equal(rows[0].reach_revision, 'REPORTED_REACH_DECREASED');
  assert.equal(rows[1].eu_reported_reach_change, null);
  assert.equal(rows[2].eu_reported_reach, null);
  assert.equal(prepareRows(ads, '2026-12-08T00:00:00Z')[0].eu_reported_reach_change, null);
});

test('pagination uses cursors and declares capped coverage', async () => {
  const cursors = [];
  const snapshot = await collect({ token: 'secret', config, wait, log() {}, fetchImpl: async url => {
    cursors.push(url.searchParams.get('after'));
    return Response.json({ data: [{ id: '1', eu_total_reach: 10 }], paging: { cursors: { after: `page-${cursors.length}` }, next: 'https://graph.facebook.com/next?access_token=secret' } });
  } });
  assert.deepEqual(cursors, [null, 'page-1']);
  assert.equal(snapshot.ads.length, 1);
  assert.equal(snapshot.complete, false);
  assert.equal(snapshot.searches[0].truncated, true);
  assert.equal(JSON.stringify(snapshot).includes('secret'), false);
});

test('automatic pagination includes high-reach ads on later pages and counts unique ads', async () => {
  const cursors = [], progress = [];
  const snapshot = await collect({ token: 'secret', config: { ...config, maxPagesPerSearch: null }, wait, log() {},
    onPage: page => progress.push(page.uniqueAds), fetchImpl: async url => {
      const cursor = url.searchParams.get('after'); cursors.push(cursor);
      const index = cursors.length;
      return Response.json({ data: [{ id: 'duplicate', eu_total_reach: 1 }, { id: String(index), eu_total_reach: index === 3 ? 100000 : 10 }],
        ...(index < 3 ? { paging: { cursors: { after: `page-${index}` }, next: 'https://graph.facebook.com/next' } } : {}) });
    },
  });
  assert.deepEqual(cursors, [null, 'page-1', 'page-2']); assert.deepEqual(progress, [2, 3, 4]);
  assert.equal(snapshot.complete, true); assert.equal(snapshot.ads.length, 4);
  assert.equal(snapshot.ads.find(ad => ad.id === '3').eu_total_reach, 100000);
});

test('empty result pages end pagination even with a stale next link', async () => {
  let calls = 0;
  const snapshot = await collect({ token: 'secret', config: { ...config, maxPagesPerSearch: null }, wait, log() {}, fetchImpl: async () => {
    calls++; return Response.json({ data: [], paging: { cursors: { after: 'stale' }, next: 'https://graph.facebook.com/next' } });
  } });
  assert.equal(calls, 1); assert.equal(snapshot.complete, true);
});

test('cursor cycles stop safely and preserve partial ads without claiming a total', async () => {
  let calls = 0;
  const snapshot = await collect({ token: 'secret', config: { ...config, maxPagesPerSearch: null }, wait, log() {}, fetchImpl: async () => {
    calls++; return Response.json({ data: [{ id: String(calls) }], paging: { cursors: { after: calls % 2 ? 'a' : 'b' }, next: 'https://graph.facebook.com/next' } });
  } });
  assert.equal(calls, 3); assert.equal(snapshot.ads.length, 3);
  assert.equal(snapshot.complete, false); assert.match(snapshot.errors[0].message, /cursor/);
});

test('cancellation stops pagination and preserves fetched ads', async () => {
  const controller = new AbortController(); let calls = 0;
  const snapshot = await collect({ token: 'secret', config: { ...config, maxPagesPerSearch: null }, wait, log() {}, signal: controller.signal,
    onPage: () => controller.abort(), fetchImpl: async () => {
      calls++; return Response.json({ data: [{ id: '1' }], paging: { cursors: { after: 'next' }, next: 'https://graph.facebook.com/next' } });
    },
  });
  assert.equal(calls, 1); assert.equal(snapshot.cancelled, true);
  assert.equal(snapshot.complete, false); assert.equal(snapshot.ads.length, 1);
});

test('access errors stop the run without claiming an empty successful search', async () => {
  let calls = 0;
  const snapshot = await collect({ token: 'secret', config: { ...config, searches: [...config.searches, { term: 'SEO', segment: 'Search' }] }, wait, log() {}, fetchImpl: async () => {
    calls++;
    return Response.json({ error: { message: 'Application does not have permission', code: 10 } }, { status: 400 });
  } });
  assert.equal(calls, 1);
  assert.equal(snapshot.complete, false);
  assert.equal(snapshot.errors[0].code, 10);
});

test('new reach field falls back without manufacturing UK reach', async () => {
  let calls = 0;
  const snapshot = await collect({ token: 'secret', config, wait, log() {}, fetchImpl: async url => {
    calls++;
    if (url.searchParams.get('fields').includes('total_reach_by_location')) {
      return Response.json({ error: { message: 'Unknown field total_reach_by_location', code: 100 } }, { status: 400 });
    }
    return Response.json({ data: [{ id: '1', eu_total_reach: 10 }] });
  } });
  assert.equal(calls, 2);
  assert.equal(snapshot.errors.length, 0);
  assert.equal(readReach(snapshot.ads[0]).uk, null);
});

test('rate limiting retries, while network failure stays distinct from token rejection', async () => {
  let calls = 0;
  await requestAds({ token: 'secret', version: 'v26.0', params: {}, wait, fetchImpl: async () => {
    calls++;
    return calls === 1 ? Response.json({ error: { message: 'Rate limit', code: 4 } }, { status: 429 }) : Response.json({ data: [] });
  } });
  assert.equal(calls, 2);
  await assert.rejects(() => requestAds({ token: 'secret', version: 'v26.0', params: {}, fetchImpl: async () => {
    throw Object.assign(Error('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  } }), error => error.details.kind === 'network' && /ENOTFOUND/.test(error.message));
});

test('exports handle quotes and line breaks, and remove token-bearing links', () => {
  assert.equal(csv([{ copy: 'hello,"world"\nnext' }], ['copy']), '"copy"\n"hello,""world""\nnext"\n');
  const result = redact({ url: 'https://example.test/?access_token=secret&x=1', token: 'secret', access_token: 'secret' }, 'secret');
  assert.equal(JSON.stringify(result).includes('secret'), false);
  assert.equal('access_token' in result, false);
});
