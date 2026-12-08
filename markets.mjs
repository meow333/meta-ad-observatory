import { currencies, currencyForCountry, pricingVersion } from '../omnibuz_builder.io/site/pricing.mjs';

import { EU } from './public/shared.mjs';
export { EU };
const ISO_CODES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
const names = new Intl.DisplayNames(['en'], { type: 'region' });
export const ALL_MARKETS = ISO_CODES.map(code => ({
  code, name: names.of(code), currency: currencyForCountry(code),
  commercialReach: EU.has(code) || code === 'GB',
  checkoutMarket: currencyForCountry(code) !== 'USD' || code === 'US',
})).sort((a, b) => a.name.localeCompare(b.name));
export const CHECKOUT_MARKETS = ALL_MARKETS.filter(market => market.checkoutMarket);
export const CHECKOUT_CURRENCIES = currencies;
export const PRICING_VERSION = pricingVersion;

export function marketCoverage(countries) {
  const known = new Map(ALL_MARKETS.map(market => [market.code, market]));
  const selected = [...new Set(countries)].map(code => known.get(code)).filter(Boolean);
  return {
    selected,
    apiCountries: selected.filter(market => market.commercialReach).map(market => market.code),
    libraryOnly: selected.filter(market => !market.commercialReach),
  };
}

export function libraryLink(keyword, country = 'ALL', pageId = null) {
  const url = new URL('https://www.facebook.com/ads/library/');
  url.search = new URLSearchParams({
    active_status: 'all', ad_type: 'all', country,
    ...(pageId ? { view_all_page_id: pageId, search_type: 'page' } : { q: keyword, search_type: 'keyword_unordered' }),
  });
  return url.href;
}
