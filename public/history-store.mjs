const DB_NAME = 'omnibuz-meta-observatory';
const LEGACY_KEY = 'omnibuz:meta:history';
let databasePromise, databaseHandle, pageClosing = false;
const activeTransactions = new Set();
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    pageClosing = true;
    for (const tx of activeTransactions) { try { tx.abort(); } catch { /* Already committed. */ } }
    databaseHandle?.close(); databaseHandle = null; databasePromise = null;
  });
  window.addEventListener('pageshow', () => { pageClosing = false; });
}

export function historySummary(record) {
  const status = record.historyStatus || (record.complete ? 'complete' : record.cancelled ? 'cancelled' : 'partial');
  return { runId: record.runId, keywords: record.keywords ?? [], captured_at: record.captured_at,
    updatedAt: record.updatedAt, adCount: record.ads?.length ?? 0, status,
    countries: (record.selectedCountries ?? []).map(country => typeof country === 'string' ? country : country.name ?? country.code),
    query: record.query ?? {}, imported: Boolean(record.imported) };
}

export function historyBundle(result, context = {}) {
  const ads = result.ads ?? [], pages = new Set(ads.map(ad => String(ad.page_id))), ids = new Set(ads.map(ad => String(ad.id)));
  const pick = (object, keys) => Object.fromEntries(Object.entries(object ?? {}).filter(([key]) => keys.has(key)));
  return { ...result, ads, updatedAt: new Date().toISOString(),
    advertiser_profiles: pick(context.profiles ?? result.advertiser_profiles, pages),
    manual_observations: pick(context.manual ?? result.manual_observations, pages),
    research_notes: pick(context.notes ?? result.research_notes, ids),
    shortlisted_ads: [...(context.saved ?? result.shortlisted_ads ?? [])].filter(id => ids.has(String(id))),
    query: context.query ?? result.query ?? {}, view: context.view ?? result.view ?? {} };
}

function database() {
  if (pageClosing) return Promise.reject(new Error('The page is closing.'));
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('searches', { keyPath: 'runId' });
      const summaries = db.createObjectStore('summaries', { keyPath: 'runId' });
      summaries.createIndex('captured_at', 'captured_at');
      const batches = db.createObjectStore('batches', { keyPath: ['runId', 'sequence'] });
      batches.createIndex('runId', 'runId');
    };
    request.onsuccess = () => {
      const db = request.result;
      if (pageClosing) { db.close(); reject(new Error('The page is closing.')); return; }
      databaseHandle = db;
      db.onversionchange = () => { db.close(); databasePromise = null; };
      resolve(db);
    };
    request.onerror = () => { databasePromise = null; reject(request.error); };
    request.onblocked = () => { databasePromise = null; reject(new Error('Close older Observatory tabs to update search history.')); };
  });
  return databasePromise;
}

async function transaction(names, mode, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode); let result;
    activeTransactions.add(tx);
    tx.oncomplete = () => { activeTransactions.delete(tx); resolve(result); };
    tx.onabort = tx.onerror = () => { activeTransactions.delete(tx); reject(tx.error ?? new Error('Search history could not be saved.')); };
    work(tx, value => { result = value; });
  });
}

export async function saveSearch(record) {
  if (!record?.runId) throw new Error('A search ID is required to save history.');
  const saved = { ...record, updatedAt: new Date().toISOString() };
  return transaction(['searches', 'summaries', 'batches'], 'readwrite', (tx, done) => {
    tx.objectStore('searches').put(saved);
    tx.objectStore('summaries').put(historySummary(saved));
    const request = tx.objectStore('batches').index('runId').openCursor(saved.runId);
    request.onsuccess = () => { const cursor = request.result; if (cursor) { cursor.delete(); cursor.continue(); } };
    done(saved.runId);
  });
}

// Persist each received page separately so a long search does not repeatedly
// clone and rewrite every ad already collected.
export async function appendSearchBatch(runId, batch) {
  return transaction(['batches', 'summaries'], 'readwrite', tx => {
    tx.objectStore('batches').put({ runId, ...batch });
    const request = tx.objectStore('summaries').get(runId);
    request.onsuccess = () => {
      if (request.result) tx.objectStore('summaries').put({ ...request.result,
        adCount: batch.uniqueAds, updatedAt: new Date().toISOString(), status: 'running' });
    };
  });
}

export async function getSearch(runId) {
  return transaction(['searches', 'batches'], 'readonly', (tx, done) => {
    let record, batches = [], pending = 2;
    const finish = () => {
      if (--pending) return;
      if (!record) return done(null);
      if (batches.length) {
        const ads = new Map((record.ads ?? []).map(ad => [String(ad.id), ad])), searches = new Map();
        for (const batch of batches) {
          for (const ad of batch.ads) ads.set(String(ad.id), ad);
          searches.set(batch.query, { query: batch.query, pages: batch.pages,
            returned_records: batch.returnedRecords, truncated: batch.hasMore });
        }
        record = { ...record, ads: [...ads.values()], searches: [...searches.values()], complete: false };
      }
      if (record.historyStatus === 'running') record = { ...record, historyStatus: 'partial', interrupted: true, complete: false };
      done(record);
    };
    const stored = tx.objectStore('searches').get(runId);
    stored.onsuccess = () => { record = stored.result; finish(); };
    const chunks = tx.objectStore('batches').index('runId').getAll(runId);
    chunks.onsuccess = () => { batches = chunks.result.sort((a, b) => a.sequence - b.sequence); finish(); };
  });
}

export async function listSearches() {
  return transaction(['summaries'], 'readonly', (tx, done) => {
    // These are lightweight summaries, never full ad snapshots. A single read
    // also avoids keeping a cursor transaction open while navigating pages.
    const request = tx.objectStore('summaries').getAll();
    request.onsuccess = () => done(request.result.sort((a, b) => String(b.captured_at).localeCompare(String(a.captured_at))));
  });
}

export async function migrateLegacyHistory(storage = localStorage) {
  let records;
  try { records = JSON.parse(storage.getItem(LEGACY_KEY) || '[]'); } catch { return; }
  if (!Array.isArray(records) || !records.length) return;
  const read = key => { try { return JSON.parse(storage.getItem(key) || '{}'); } catch { return {}; } };
  const context = { profiles: read('omnibuz:meta:profiles'), manual: read('omnibuz:meta:manual'), notes: read('omnibuz:meta:notes') };
  for (const record of records) {
    const migrated = { ...record, runId: record.runId || crypto.randomUUID() };
    if (!(await getSearch(migrated.runId))) await saveSearch(historyBundle(migrated, context));
  }
  storage.removeItem(LEGACY_KEY);
}
