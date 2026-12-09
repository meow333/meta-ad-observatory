// Explicit English-language rules: labels are observations to review, not predictions.
const rules = [
  ['discount', /\b(?:\d+(?:\.\d+)?\s*%\s*off|discount|sale|save\s+[£$€]?\d+)\b/i],
  ['free offer', /\bfree\b/i],
  ['trial', /\b(?:trial|taster|introductory|first session)\b/i],
  ['urgency', /\b(?:limited time|ends? (?:today|soon|tonight)|last chance|only \d+ (?:spots|places)|book before)\b/i],
  ['guarantee', /\b(?:guarantee|money.back|risk.free)\b/i],
  ['social proof', /\b(?:testimonial|reviews?|rated|trusted by|\d+\+? (?:customers|clients|students))\b/i],
  ['book', /\b(?:book now|book (?:a|your)|reserve (?:a|your))\b/i],
  ['buy', /\b(?:shop now|buy now|order now)\b/i],
  ['lead capture', /\b(?:sign up|register|download|get (?:a|your) (?:quote|guide)|contact us)\b/i],
];
export const signalNames = rules.map(([name]) => name);
const textOf = ad => [...(ad.ad_creative_bodies ?? []), ...(ad.ad_creative_link_titles ?? []), ...(ad.ad_creative_link_descriptions ?? [])].join('\n').trim();
const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export function analyzeAds(result) {
  const unique = [...new Map((result.ads ?? []).filter(ad => ad.id != null).map(ad => [String(ad.id), ad])).values()];
  const captured = Date.parse(result.captured_at);
  const copies = new Map(), advertisers = new Map();
  const ages = { '0–7 days': 0, '8–30 days': 0, '31–90 days': 0, '91+ days': 0, 'Unknown': 0 };
  const counts = Object.fromEntries(signalNames.map(name => [name, 0]));
  let missingCopy = 0;
  const rows = unique.map(ad => {
    const text = textOf(ad), normalized = normalize(text);
    const start = Date.parse(ad.ad_delivery_start_time);
    const ageDays = Number.isFinite(start) && Number.isFinite(captured) && start <= captured ? Math.floor((captured - start) / 86400000) : null;
    ages[ageDays == null ? 'Unknown' : ageDays <= 7 ? '0–7 days' : ageDays <= 30 ? '8–30 days' : ageDays <= 90 ? '31–90 days' : '91+ days']++;
    const signals = rules.filter(([, pattern]) => pattern.test(text)).map(([name, pattern]) => {
      counts[name]++; return { name, evidence: text.match(pattern)[0] };
    });
    if (!text) missingCopy++;
    if (normalized) { const group = copies.get(normalized) ?? []; group.push(String(ad.id)); copies.set(normalized, group); }
    const page = String(ad.page_id ?? ad.page_name ?? ad.id);
    advertisers.set(page, (advertisers.get(page) ?? 0) + 1);
    return { id: String(ad.id), advertiser: ad.page_name ?? 'Unknown advertiser', title: ad.ad_creative_link_titles?.[0] ?? text.slice(0, 100),
      ageDays, signals, normalized, copyGroupSize: 1, copyGroup: null };
  });
  let index = 0;
  const groups = [...copies.entries()].filter(([, ids]) => ids.length > 1).map(([text, ids]) => ({ group: ++index, text, ids }));
  const groupByCopy = new Map(groups.map(group => [group.text, group]));
  for (const row of rows) {
    const group = groupByCopy.get(row.normalized);
    if (group) { row.copyGroupSize = group.ids.length; row.copyGroup = group.group; }
    delete row.normalized;
  }
  const repeatedAds = groups.reduce((total, group) => total + group.ids.length, 0);
  const topFiveAds = [...advertisers.values()].sort((a, b) => b - a).slice(0, 5).reduce((total, count) => total + count, 0);
  return { total: rows.length, missingCopy, repeatedGroups: groups.length, repeatedAds,
    topFiveShare: rows.length ? Math.round(topFiveAds / rows.length * 100) : 0, ages, counts, rows };
}
export function compareSnapshots(current, previous) {
  const now = new Set((current.ads ?? []).map(ad => String(ad.id)));
  const before = new Set((previous.ads ?? []).map(ad => String(ad.id)));
  return { newlyObserved: [...now].filter(id => !before.has(id)), absent: [...before].filter(id => !now.has(id)),
    shared: [...now].filter(id => before.has(id)), partial: !current.complete || !previous.complete };
}
