// Snapshot of omnibuz_builder.io/site/pricing.mjs country mapping.
// Keep this version and mapping in sync when checkout markets change.
export const pricingVersion = '2026-12-v1';
export const currencies = ['USD', 'EUR', 'GBP', 'AUD', 'INR', 'BRL', 'JPY', 'MXN', 'KRW'];

const euroCountries = new Set('AT BE BG HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES'.split(' '));
export function currencyForCountry(country = '') {
  country = country.toUpperCase();
  if (euroCountries.has(country)) return 'EUR';
  return { GB: 'GBP', AU: 'AUD', IN: 'INR', BR: 'BRL', JP: 'JPY', MX: 'MXN', KR: 'KRW' }[country] || 'USD';
}
