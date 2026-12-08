export const EU = new Set('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '));
export function numberOrNull(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}
export function readReach(ad) {
  const locations = ad.total_reach_by_location;
  const locationValue = key => Array.isArray(locations) ? locations.find(item => item.key === key)?.value : locations?.[key];
  return { eu: numberOrNull(ad.eu_total_reach ?? locationValue('EU')), uk: numberOrNull(locationValue('UK') ?? locationValue('GB')) };
}
export function readImpressions(ad) {
  const value = ad.impressions;
  if (value && typeof value === 'object') {
    const lower = numberOrNull(value.lower_bound), upper = numberOrNull(value.upper_bound);
    if (lower == null && upper == null) return null;
    if (lower != null && upper != null && upper < lower) return null;
    return { lower: lower ?? 0, upper };
  }
  const exact = numberOrNull(value);
  return exact == null ? null : { lower: exact, upper: exact };
}
export function advertiserSummary(ads, sort = 'impressions') {
  const groups = new Map(), seen = new Set();
  for (const ad of ads) {
    if (seen.has(String(ad.id))) continue;
    seen.add(String(ad.id));
    const id = String(ad.page_id ?? `unknown:${ad.id}`);
    if (!groups.has(id)) groups.set(id, { id, name: ad.page_name ?? 'Unknown advertiser', ads: [], platforms: new Set(),
      latestStart: null, impressions: { lower: 0, upper: 0, reported: 0 } });
    const group = groups.get(id);
    group.ads.push(ad);
    for (const platform of ad.publisher_platforms ?? []) group.platforms.add(platform.toUpperCase());
    const start = Date.parse(ad.ad_delivery_start_time);
    if (Number.isFinite(start) && (group.latestStart == null || start > group.latestStart)) group.latestStart = start;
    const impressions = readImpressions(ad);
    if (impressions) {
      group.impressions.reported++;
      group.impressions.lower += impressions.lower;
      group.impressions.upper = group.impressions.upper == null || impressions.upper == null ? null : group.impressions.upper + impressions.upper;
    }
  }
  return [...groups.values()].sort((a, b) => {
    const order = sort === 'newest' ? (b.latestStart ?? -Infinity) - (a.latestStart ?? -Infinity)
      : sort === 'ads' ? b.ads.length - a.ads.length
      : Number(b.impressions.reported > 0) - Number(a.impressions.reported > 0) || b.impressions.lower - a.impressions.lower
        || (b.impressions.upper ?? Infinity) - (a.impressions.upper ?? Infinity);
    return (Number.isNaN(order) ? 0 : order) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
}
export function filterResearchAds(ads, { query = '', platform = 'all', reachOnly = false, keyword = '', advertiser = '' } = {}) {
  const text = query.trim().toLowerCase();
  return ads.filter(ad => (!text || [ad.page_name, ...(ad.ad_creative_bodies ?? []), ...(ad.ad_creative_link_titles ?? [])].join(' ').toLowerCase().includes(text))
    && (platform === 'all' || (ad.publisher_platforms ?? []).some(value => value.toUpperCase() === platform))
    && (!reachOnly || Object.values(readReach(ad)).some(value => value != null))
    && (!keyword || ad.matched_queries?.includes(keyword))
    && (!advertiser || String(ad.page_id ?? `unknown:${ad.id}`) === advertiser));
}
export function demographics(ad, region = 'EU') {
  const rows = [];
  for (const entry of ad.age_country_gender_reach_breakdown ?? []) {
    if (region === 'UK' ? !['GB', 'UK'].includes(entry.country) : !EU.has(entry.country)) continue;
    for (const band of entry.age_gender_breakdowns ?? [entry]) {
      for (const gender of ['male', 'female', 'unknown']) {
        const reach = numberOrNull(band[gender]);
        if (reach != null) rows.push({ country: entry.country, age: band.age_range ?? 'Not reported', gender, reach });
      }
    }
  }
  return rows;
}
export function demographicSummary(ad, region) {
  const rows = demographics(ad, region);
  const grouped = key => [...rows.reduce((map, row) => map.set(row[key], (map.get(row[key]) ?? 0) + row.reach), new Map())]
    .map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  return { rows, countries: grouped('country'), ages: grouped('age'), genders: grouped('gender') };
}
export function keywordComparison(ads, keywords) {
  const median = values => {
    if (!values.length) return null;
    const ordered = [...values].sort((a, b) => a - b), middle = Math.floor(ordered.length / 2);
    return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
  };
  return keywords.map(keyword => {
    const matches = ads.filter(ad => ad.matched_queries?.includes(keyword));
    const eu = matches.map(ad => readReach(ad).eu).filter(value => value != null);
    const uk = matches.map(ad => readReach(ad).uk).filter(value => value != null);
    return { keyword, ads: matches.length, advertisers: new Set(matches.map(ad => ad.page_id)).size,
      euWithData: eu.length, ukWithData: uk.length, euMedian: median(eu), ukMedian: median(uk),
      euMaximum: eu.length ? Math.max(...eu) : null, ukMaximum: uk.length ? Math.max(...uk) : null };
  });
}
export function channelFollowers(ad, profile) {
  return (ad.publisher_platforms ?? []).map(platform => {
    const channel = profile?.channels?.find(item => item.platform === platform.toUpperCase());
    return channel ?? { platform: platform.toUpperCase(), followers: null, status: profile ? 'unavailable' : 'pending',
      reason: ['FACEBOOK', 'INSTAGRAM'].includes(platform.toUpperCase()) ? 'Meta did not return this follower count.'
        : 'This placement does not expose a public follower count through this API.' };
  });
}
