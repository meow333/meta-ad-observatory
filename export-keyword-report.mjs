import fs from 'node:fs/promises';
import path from 'node:path';
import { csv } from './research.mjs';
import { readImpressions, readReach } from './public/shared.mjs';

const sourceFile = process.argv[2];
if (!sourceFile) throw new Error('Pass a completed research JSON snapshot.');
const snapshot = JSON.parse(await fs.readFile(sourceFile, 'utf8'));
if (!snapshot.complete) throw new Error('Collection is incomplete. Keep the partial snapshot and finish collection before exporting the report.');
const threshold = 10000;
const ads = [...new Map(snapshot.ads.map(ad => [String(ad.id), ad])).values()];
const out = path.join(path.dirname(sourceFile), 'eu-keywords-over-10k');
await fs.mkdir(out, { recursive: true });
const libraryURL = ad => `https://www.facebook.com/ads/library/?id=${encodeURIComponent(ad.id)}`;
const fields = ['advertiser','facebook_page_id','facebook_page_url','facebook_handle','facebook_followers','facebook_data_source',
  'matching_ads','qualifying_ads','top_ad_id','top_ad_library_url','impressions_lower_bound','impressions_upper_bound',
  'eu_reach','qualification_metric','impressions_scope','matched_keywords','latest_ad_start','observed_at'];

function advertiserRows(qualifying, metric) {
  const groups = new Map();
  for (const ad of qualifying) {
    if (!ad.page_id || !ad.page_name) continue;
    const id = String(ad.page_id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(ad);
  }
  return [...groups].map(([id, group]) => {
    const value = ad => metric === 'impressions' ? readImpressions(ad)?.lower ?? -1 : readReach(ad).eu ?? -1;
    group.sort((a,b) => value(b)-value(a));
    const top = group[0], impressions = readImpressions(top);
    const all = ads.filter(ad => String(ad.page_id) === id);
    const facebook = snapshot.advertiser_profiles?.[id]?.channels?.find(channel => channel.platform === 'FACEBOOK');
    const latest = all.map(ad => ad.ad_delivery_start_time).filter(value => Number.isFinite(Date.parse(value))).sort((a,b)=>Date.parse(b)-Date.parse(a))[0];
    return { advertiser: top.page_name, facebook_page_id: id, facebook_page_url: facebook?.url || `https://www.facebook.com/${id}`,
      facebook_handle: facebook?.username ?? '', facebook_followers: facebook?.followers ?? null,
      facebook_data_source: facebook?.username || facebook?.followers != null ? 'Ad Library and saved Graph API profile' : 'Meta Ad Library advertiser Page ID and name',
      matching_ads: all.length, qualifying_ads: group.length, top_ad_id: String(top.id), top_ad_library_url: libraryURL(top),
      impressions_lower_bound: impressions?.lower ?? null, impressions_upper_bound: impressions?.upper ?? null,
      eu_reach: readReach(top).eu, qualification_metric: metric,
      impressions_scope: impressions ? 'Meta ad-level field; EU-only impression scope is not supplied' : 'Not returned by Meta',
      matched_keywords: [...new Set(group.flatMap(ad => ad.matched_queries ?? []))], latest_ad_start: latest,
      observed_at: snapshot.captured_at };
  }).sort((a,b) => metric === 'impressions' ? b.impressions_lower_bound-a.impressions_lower_bound : b.eu_reach-a.eu_reach);
}
const impressionAds = ads.filter(ad => readImpressions(ad)?.lower > threshold);
const reachAds = ads.filter(ad => readReach(ad).eu > threshold);
const impressionRows = advertiserRows(impressionAds, 'impressions');
const reachRows = advertiserRows(reachAds, 'eu_total_reach');
await fs.writeFile(path.join(out,'advertisers-reported-impressions-over-10k.csv'), csv(impressionRows, fields));
await fs.writeFile(path.join(out,'advertisers-eu-reach-over-10k.csv'), csv(reachRows, fields));
const adRows = impressionAds.sort((a,b)=>readImpressions(b).lower-readImpressions(a).lower).map(ad=>({
  ad_id: String(ad.id), advertiser: ad.page_name, facebook_page_id: ad.page_id,
  facebook_page_url: ad.page_id ? `https://www.facebook.com/${ad.page_id}` : '',
  impressions_lower_bound: readImpressions(ad).lower, impressions_upper_bound: readImpressions(ad).upper,
  eu_reach: readReach(ad).eu, matched_keywords: ad.matched_queries, ad_library_url: libraryURL(ad), observed_at: snapshot.captured_at,
}));
await fs.writeFile(path.join(out,'ads-reported-impressions-over-10k.csv'),csv(adRows,['ad_id','advertiser','facebook_page_id','facebook_page_url','impressions_lower_bound','impressions_upper_bound','eu_reach','matched_keywords','ad_library_url','observed_at']));
const summary = { source_snapshot: path.basename(sourceFile), observed_at: snapshot.captured_at, completed: snapshot.complete,
  countries: snapshot.countries, status: snapshot.active_status_filter, minimum_delivery_date: snapshot.minimum_delivery_date,
  seeds_searched: snapshot.searches.length, unique_ads: ads.length, advertisers: new Set(ads.map(ad=>ad.page_id)).size,
  ads_with_reported_impressions: ads.filter(ad=>readImpressions(ad)!=null).length,
  ads_confirmed_over_10k_reported_impressions: impressionAds.length, advertisers_over_10k_reported_impressions: impressionRows.length,
  ads_over_10k_eu_reach: reachAds.length, advertisers_over_10k_eu_reach: reachRows.length,
  interpretation: ['Impressions and EU reach are separate metrics. EU reach is not substituted into impression columns.',
    'A reported impression range qualifies only when its lower bound is strictly greater than 10,000.',
    'Meta ad-level impressions do not establish EU-only impression counts. The EU-only metric in this extract is eu_total_reach.',
    'The separate EU reach CSV is an alternative candidate list, not an impression ranking.',
    'Blank handles and followers were not returned. Facebook Page ID and advertiser name are from the archive.',
    'The 60 seeds represent themes from the 200 supplied phrases; those 200 exact phrases were not individually queried.'] };
await fs.writeFile(path.join(out,'summary.json'),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify(summary,null,2));
