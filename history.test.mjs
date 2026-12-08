import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveSearch, appendSearchBatch, getSearch, listSearches, historyBundle, migrateLegacyHistory } from './public/history-store.mjs';

test('history keeps more than three complete searches, including full observations and notes', async () => {
  for (let i = 1; i <= 5; i++) await saveSearch(historyBundle({ runId: `history-${i}`, captured_at: `2026-12-0${i}T00:00:00Z`, complete: true,
    keywords: [`keyword ${i}`], query: { countries: ['US'], lookbackDays: 30 }, ads: [{ id: String(i), page_id: 'page' }] }, {
    profiles: { page: { channels: [{ platform: 'FACEBOOK', followers: 42 }] }, unrelated: { followers: 999 } },
    notes: { [i]: 'Research note', other: 'Unrelated note' }, manual: { page: { username: 'example' } }, saved: [String(i)], view: { page: 2, sort: 'uk' },
  }));
  const summaries = await listSearches();
  assert.equal(summaries.filter(row => row.runId.startsWith('history-')).length, 5);
  const restored = await getSearch('history-5');
  assert.equal(restored.advertiser_profiles.page.channels[0].followers, 42);
  assert.equal(restored.advertiser_profiles.unrelated, undefined);
  assert.deepEqual(restored.research_notes, { 5: 'Research note' });
  assert.equal(restored.manual_observations.page.username, 'example');
  assert.deepEqual(restored.shortlisted_ads, ['5']); assert.equal(restored.view.page, 2);
  assert.equal(restored.query.lookbackDays, 30);
});

test('in-flight pages survive interruption and finalization removes stale chunks', async () => {
  await saveSearch({ runId: 'running', captured_at: new Date().toISOString(), keywords: ['AI'], ads: [], historyStatus: 'running' });
  await appendSearchBatch('running', { sequence: 1, query: 'AI', pages: 1, returnedRecords: 2, uniqueAds: 2, hasMore: true, ads: [{ id: 'a' }, { id: 'b' }] });
  await appendSearchBatch('running', { sequence: 2, query: 'AI', pages: 2, returnedRecords: 4, uniqueAds: 3, hasMore: false, ads: [{ id: 'b' }, { id: 'c', eu_total_reach: 999 }] });
  const partial = await getSearch('running');
  assert.deepEqual(partial.ads.map(ad => ad.id), ['a', 'b', 'c']);
  assert.equal(partial.interrupted, true); assert.equal(partial.complete, false);
  assert.equal((await listSearches()).find(row => row.runId === 'running').adCount, 3);
  await saveSearch({ ...partial, complete: true, interrupted: false, historyStatus: 'complete', ads: [{ id: 'final' }] });
  assert.deepEqual((await getSearch('running')).ads, [{ id: 'final' }]);
});

test('legacy migration preserves saved records and removes the old copy only after success', async () => {
  const values = new Map([['omnibuz:meta:history', JSON.stringify([{ runId: 'legacy', captured_at: '2026-12-01T00:00:00Z', keywords: ['old'], ads: [{ id: 'old' }] }])]]);
  const storage = { getItem: key => values.get(key) ?? null, removeItem: key => values.delete(key) };
  await migrateLegacyHistory(storage);
  assert.equal((await getSearch('legacy')).ads[0].id, 'old');
  assert.equal(values.has('omnibuz:meta:history'), false);
  await migrateLegacyHistory(storage);
  assert.equal((await listSearches()).filter(row => row.runId === 'legacy').length, 1);
});
