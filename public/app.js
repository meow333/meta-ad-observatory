import { analyzeAds, compareSnapshots, signalNames } from '/analysis.mjs';
import { EU, readReach, numberOrNull, demographicSummary, keywordComparison, channelFollowers, advertiserSummary, filterResearchAds } from '/shared.mjs';
import { saveSearch, appendSearchBatch, getSearch, listSearches, migrateLegacyHistory, historyBundle } from '/history-store.mjs';

const $ = id => document.getElementById(id);
const PAGE_SIZE = 5;
const ADVERTISER_PAGE_SIZE = 12;
const emptyDetailHTML = $('ad-detail').innerHTML;
const KEYS = { connection: 'omnibuz:meta:connection', tokenSource: 'omnibuz:meta:token-source', history: 'omnibuz:meta:history', profiles: 'omnibuz:meta:profiles', manual: 'omnibuz:meta:manual', notes: 'omnibuz:meta:notes', saved: 'omnibuz:meta:shortlist', ownIG: 'omnibuz:meta:own-instagram' };
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const E = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const fmt = value => value == null ? '—' : new Intl.NumberFormat('en', { maximumFractionDigits: 0 }).format(value);
const compact = value => value == null ? '—' : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
const date = value => value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(value)) : 'Not reported';
const time = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Unknown';
const safeURL = value => { try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : '#'; } catch { return '#'; } };
const platformNames = { FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram', THREADS: 'Threads', MESSENGER: 'Messenger', WHATSAPP: 'WhatsApp', AUDIENCE_NETWORK: 'Audience Network', OCULUS: 'Oculus', STREAMING_SERVICES: 'Streaming services' };
const platformLogos = { FACEBOOK: 'facebook', INSTAGRAM: 'instagram', THREADS: 'threads', MESSENGER: 'messenger', WHATSAPP: 'whatsapp', AUDIENCE_NETWORK: 'meta', OCULUS: 'oculus', STREAMING_SERVICES: 'television' };
const icon = platform => `<span class="platform-icon ${E(platform.toLowerCase().replace(/[^a-z_]/g, ''))}" aria-hidden="true"><img src="/icons/${platformLogos[platform] ?? 'meta'}.svg" width="18" height="18" alt="" decoding="async"></span>`;
const libraryURL = ad => `https://www.facebook.com/ads/library/?id=${encodeURIComponent(ad.id)}`;
function linkButton(url, label, title = '') {
  const href = safeURL(url);
  return href === '#' ? E(label) : `<a class="link-button" href="${E(href)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${E(title)}"` : ''}>${E(label)}</a>`;
}
function textWithLinkButtons(text, label = 'Open link') {
  const value = String(text ?? ''); let start = 0, html = '';
  for (const match of value.matchAll(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi)) {
    const url = match[0].replace(/[),.;:]+$/, '');
    html += E(value.slice(start, match.index)) + linkButton(url.startsWith('www.') ? `https://${url}` : url, label);
    start = match.index + url.length;
  }
  return html + E(value.slice(start));
}
function adCopyHTML(creative) {
  if (!creative) return 'Ad copy was not returned. Open the original ad to inspect its creative.';
  if (creative.length <= 650) return textWithLinkButtons(creative, 'Visit website');
  const boundary = creative.slice(650).search(/\s/);
  const split = boundary < 0 ? creative.length : 650 + boundary;
  return textWithLinkButtons(creative.slice(0, split), 'Visit website') + (split < creative.length
    ? `<details><summary>Read full copy</summary>${textWithLinkButtons(creative.slice(split), 'Visit website')}</details>` : '');
}
function channelLink(ad, channel) {
  const label = platformNames[channel.platform] ?? channel.platform;
  const url = channel.url || (channel.platform === 'FACEBOOK' && ad.page_id ? `https://www.facebook.com/${ad.page_id}` : null);
  const identity = ['FACEBOOK', 'INSTAGRAM'].includes(channel.platform);
  const handle = identity && channel.username ? `@${channel.username.replace(/^@/, '')}` : '';
  return `<span class="channel-identity">${linkButton(url || libraryURL(ad), label + (handle ? ` · ${handle}` : ''),
    url ? `Open ${label} profile in a new tab` : `Open this ad in Meta Ad Library` )}</span>`;
}
function channelDescription(channel, profile) {
  if (channel.status === 'pending') return 'Loading advertiser profile…';
  if (channel.followers != null) return `${E(channel.source ?? 'Meta Graph API')} · ${E(date(channel.observedAt ?? profile?.observedAt))}${channel.sourceURL ? ` ${linkButton(channel.sourceURL, 'Source')}` : ''}`;
  const reason = String(channel.reason ?? 'Meta did not return this follower count.');
  if (channel.status !== 'permission_required') return textWithLinkButtons(reason, 'More information');
  const links = [...new Set([...reason.matchAll(/https?:\/\/[^\s<>"']+/gi)].map(match => match[0].replace(/[),.;:]+$/, '')))];
  return `${channel.platform === 'INSTAGRAM' ? 'Meta denied access to the linked Instagram profile. Connect your professional account and add this advertiser’s handle, or record the count shown in Ad Library.' : 'Meta denied API access to this Page’s follower count. Its count may still be visible on the Ad Library website.'}${channel.metaErrorCode ? ` Meta error ${E(channel.metaErrorCode)}.` : ''}${links.length ? `<span class="channel-help-links">${links.map((url, index) => linkButton(url, /page-public-metadata/i.test(url) ? 'Metadata access' : /PAGES_ACCESS/i.test(url) ? 'Public content access' : index ? 'Access details' : 'Page permissions')).join('')}</span>` : ''}`;
}
function followerValue(ad, channel) {
  const loading = state.loadingProfiles.has(String(ad.page_id)) && ['FACEBOOK', 'INSTAGRAM'].includes(channel.platform);
  const label = platformNames[channel.platform] ?? channel.platform;
  return `<span class="channel-metric"><span class="${channel.followers == null ? 'unavailable' : 'follower-count'}"${loading ? ' aria-label="Loading follower count"' : channel.followers == null ? ' aria-label="Follower count unavailable"' : ''}>${channel.followers != null ? fmt(channel.followers) : loading ? '…' : '—'}</span><button type="button" class="channel-info" data-channel-info="${E(channel.platform)}" data-channel-ad="${E(ad.id)}" aria-label="${E(label)} data details" aria-haspopup="dialog" aria-controls="channel-popover" aria-expanded="false"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.3"/><path d="M10 9v4m0-7h.01"/></svg></button></span>`;
}
const state = {
  config: null, countries: new Set(), result: null, selected: null, page: 0, advertiserPage: 0, tab: 'all', region: 'EU', demoCountry: 'ALL',
  reachOnly: false, keyword: '', advertiser: '',
  profiles: load(KEYS.profiles, {}), manual: load(KEYS.manual, {}), notes: load(KEYS.notes, {}), saved: new Set(load(KEYS.saved, [])),
  loadingProfiles: new Set(), attemptedProfiles: new Set(), profilesInFlight: 0, profileQueue: [], profileGeneration: 0,
  controller: null, searchFinished: null, connection: load(KEYS.connection, null), replay: false, toastTimer: null,
  tokenSource: load(KEYS.tokenSource, 'server'),
};

let activeChannelTrigger = null;
function closeChannelPopover() {
  const popup = $('channel-popover');
  if (popup.matches(':popover-open')) popup.hidePopover();
  activeChannelTrigger?.setAttribute('aria-expanded', 'false');
  activeChannelTrigger = null;
}
function openChannelPopover(trigger) {
  const popup = $('channel-popover');
  if (activeChannelTrigger === trigger && popup.matches(':popover-open')) return closeChannelPopover();
  closeChannelPopover();
  const ad = state.result?.ads.find(item => String(item.id) === trigger.dataset.channelAd);
  if (!ad) return;
  const profile = profileFor(ad);
  const channel = channelFollowers(ad, profile).find(item => item.platform === trigger.dataset.channelInfo);
  if (!channel) return;
  const label = platformNames[channel.platform] ?? channel.platform;
  const identity = ['FACEBOOK', 'INSTAGRAM'].includes(channel.platform);
  popup.innerHTML = `<div class="channel-popover-heading"><h3 id="channel-popover-heading">${E(label)} details</h3><button type="button" class="channel-popover-close" aria-label="Close channel details">×</button></div>${identity ? `<dl><div><dt>Handle</dt><dd>${channel.username ? E(`@${channel.username.replace(/^@/, '')}`) : 'Not returned'}</dd></div>${channel.platform === 'FACEBOOK' ? `<div><dt>Page ID</dt><dd>${E(ad.page_id)}</dd></div>` : ''}<div><dt>Followers</dt><dd>${channel.followers != null ? fmt(channel.followers) : 'Unavailable'}</dd></div></dl>` : ''}<div class="channel-popover-copy">${channelDescription(channel, profile)}</div><div class="channel-popover-actions">${linkButton(libraryURL(ad), 'Open Ad Library')}</div>`;
  activeChannelTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  popup.showPopover();
  const anchor = trigger.getBoundingClientRect(), box = popup.getBoundingClientRect();
  popup.style.left = `${Math.max(12, Math.min(anchor.right - box.width, innerWidth - box.width - 12))}px`;
  const below = anchor.bottom + 8;
  popup.style.top = `${Math.max(12, below + box.height <= innerHeight - 12 ? below : anchor.top - box.height - 8)}px`;
  popup.querySelector('.channel-popover-close').addEventListener('click', () => { closeChannelPopover(); trigger.focus({ preventScroll: true }); });
}
document.addEventListener('click', event => {
  const trigger = event.target.closest('[data-channel-info]');
  if (trigger) { event.stopPropagation(); openChannelPopover(trigger); }
});
$('channel-popover').addEventListener('toggle', event => {
  if (event.newState === 'closed') { activeChannelTrigger?.setAttribute('aria-expanded', 'false'); activeChannelTrigger = null; }
});
window.addEventListener('resize', closeChannelPopover);
document.addEventListener('scroll', event => { if (!$('channel-popover').contains(event.target)) closeChannelPopover(); }, true);

function toast(message) {
  clearTimeout(state.toastTimer); $('toast').textContent = message; $('toast').hidden = false;
  state.toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
}
function authHeaders() { if (state.config?.sharedConnectionMode) return {}; return state.tokenSource === 'browser' && state.connection?.accessToken ? { 'x-meta-access-token': state.connection.accessToken } : {}; }
async function api(endpoint, data) {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`);
  return result;
}
function parseKeywords() { return [...new Set($('keywords').value.split(/[,\n]/).map(value => value.trim()).filter(Boolean))]; }
function keywordCount() { const count = parseKeywords().length; $('keyword-count').textContent = `${count} keyword${count === 1 ? '' : 's'}`; }

function connectionUI() {
  if (state.config?.sharedConnectionMode) {
    const connection = state.config.connection ?? {};
    const expired = connection.reconnectRequired || (connection.expiresAt && connection.expiresAt <= Date.now());
    const connected = state.config.serverTokenAvailable;
    $('connection-button').classList.toggle('connected', connected && !expired);
    $('connection-label').textContent = expired ? 'Reconnect shared connection' : connected ? 'Shared Meta connection' : 'Connect project to Meta';
    $('connection-status').textContent = state.config.storageMessage || (expired
      ? 'The shared connection needs Facebook reconnection by its owner.'
      : connection.version ? `Shared by the whole team${connection.expiresAt ? ` · Expires ${time(connection.expiresAt)}` : ''}. Reconnecting replaces it for everyone.`
      : 'Using the server environment token. Reconnect Facebook to save the shared connection in Supabase.');
    $('connection-description').textContent = 'Visitors use the shared project connection. Its owner can reconnect here to update it for the whole team.';
    $('save-token').textContent = 'Update shared connection';
    $('token-source').hidden = true;
    document.querySelector('label[for="token-source"]').hidden = true;
    $('disconnect-button').hidden = true;
    $('instagram-permissions').checked = true;
    $('instagram-permissions').disabled = true;
    $('facebook-login').disabled = state.config.storageReady === false;
    $('save-token').disabled = state.config.storageReady === false;
    $('server-signing-status').textContent = 'API requests use the latest server-side shared token. Tokens are encrypted in Supabase and are not stored in this browser.';
    return;
  }
  const usingBrowser = state.tokenSource === 'browser' && Boolean(state.connection?.accessToken);
  const expired = usingBrowser && state.connection?.expiresAt && state.connection.expiresAt <= Date.now();
  const connected = usingBrowser || Boolean(state.config?.serverTokenAvailable);
  $('connection-button').classList.toggle('connected', connected && !expired);
  $('connection-label').textContent = expired ? 'Reconnect Facebook' : usingBrowser ? 'Facebook connected' : connected ? 'Project token' : 'Connect Facebook';
  $('connection-status').textContent = expired ? 'The saved connection expired. Continue with Facebook to renew it.'
    : usingBrowser ? `Using Facebook login saved in this browser${state.connection.expiresAt ? ` · Expires ${time(state.connection.expiresAt)}` : ' · Expiry not provided'}.`
    : state.config?.serverTokenAvailable ? 'Using META_ACCESS_TOKEN from META-RESEARCH/.env.local. The server reads the latest value for each request.' : 'No connection yet. Continue with Facebook or use an existing token.';
  $('token-source').value = usingBrowser ? 'browser' : 'server';
  $('token-source').querySelector('[value="browser"]').disabled = !state.connection?.accessToken;
  $('token-source').querySelector('[value="server"]').disabled = !state.config?.serverTokenAvailable;
  $('disconnect-button').hidden = !state.connection;
  $('server-signing-status').textContent = state.config?.appSecretAvailable
    ? 'App secret loaded. This server automatically signs requests for your current access token.'
    : 'App secret not loaded. If Meta requires request signing, add META_APP_SECRET to this project’s .env.local.';
}
let savingSharedConnection = false, lastAutoRenewAttempt = 0, invalidConnectionVersion = null;
async function refreshSharedStatus() {
  if (!state.config?.sharedConnectionMode) return;
  const response = await fetch('/api/config', { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not check the shared connection.');
  const next = await response.json(), previousVersion = state.config.connection?.version;
  if (next.connection?.version && next.connection.version === invalidConnectionVersion) next.connection.reconnectRequired = true;
  state.config = next;
  connectionUI();
  if (next.connection?.version !== previousVersion) {
    resetProfiles();
    if (state.result) renderResults({ refreshFollowers: true });
  }
}
async function saveConnection(accessToken, expiresIn, userId, source = 'facebook', automatic = false) {
  if (state.config?.sharedConnectionMode) {
    if (savingSharedConnection) return;
    savingSharedConnection = true;
    try {
      const response = await fetch('/api/connection', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-meta-connection-update': '1' }, body: JSON.stringify({ accessToken }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save the shared connection.');
      state.connection = null; state.tokenSource = 'server';
      localStorage.removeItem(KEYS.connection); store(KEYS.tokenSource, 'server');
      store('omnibuz:meta:shared-version', result.connection.version);
      invalidConnectionVersion = null;
      await refreshSharedStatus();
      if (!automatic) { $('login-error').hidden = true; $('connection-dialog').close(); toast('Shared connection updated for everyone.'); }
      return;
    } finally { savingSharedConnection = false; }
  }
  state.connection = { accessToken, userId, source, expiresAt: expiresIn ? Date.now() + Number(expiresIn) * 1000 : null };
  if (!store(KEYS.connection, state.connection)) throw new Error('The browser could not save this connection. Allow storage for this site.');
  state.tokenSource = 'browser'; store(KEYS.tokenSource, 'browser'); resetProfiles();
  connectionUI(); $('login-error').hidden = true; $('connection-dialog').close();
  toast('Connection saved in this browser.'); queueVisibleProfiles(undefined, { refresh: true });
}
function resetProfiles() {
  state.profileGeneration++; state.profileQueue = []; state.loadingProfiles.clear(); state.attemptedProfiles.clear();
  state.profiles = {}; store(KEYS.profiles, {});
}
$('token-source').addEventListener('change', event => {
  state.tokenSource = event.target.value; store(KEYS.tokenSource, state.tokenSource); resetProfiles(); connectionUI();
  renderResults({ refreshFollowers: true }); $('connection-test-result').hidden = true;
  toast(state.tokenSource === 'server' ? 'Using the latest project token from .env.local.' : 'Using Facebook login saved in this browser.');
});
function loginError(message) { $('login-error').textContent = message; $('login-error').hidden = false; }
let sdkPromise;
function facebookSDK() {
  if (window.FB) return Promise.resolve(window.FB);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { sdkPromise = null; reject(new Error('The Facebook login script did not load. Check the connection or use an existing token.')); }, 15000);
    window.fbAsyncInit = () => {
      window.FB.init({ appId: state.config.appId, version: state.config.apiVersion, cookie: false, xfbml: false });
      clearTimeout(timeout); resolve(window.FB);
    };
    document.getElementById('facebook-sdk')?.remove();
    const script = document.createElement('script'); script.id = 'facebook-sdk'; script.async = true; script.defer = true;
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.onerror = () => { clearTimeout(timeout); sdkPromise = null; reject(new Error('Facebook login could not load. You can still paste an existing token.')); };
    document.head.append(script);
  });
  return sdkPromise;
}
async function prepareFacebook() {
  const button = $('facebook-login'); button.disabled = true;
  try { await facebookSDK(); button.disabled = Boolean(state.config?.sharedConnectionMode && !state.config.storageReady); } catch (error) { button.disabled = false; loginError(error.message); }
}
$('connection-button').addEventListener('click', () => { connectionUI(); $('connection-dialog').showModal(); void prepareFacebook(); });
$('facebook-login').addEventListener('click', () => {
  if (!window.FB) { void prepareFacebook(); return; }
  const scope = (state.config?.sharedConnectionMode || $('instagram-permissions').checked) ? 'ads_read,pages_show_list,pages_read_engagement,instagram_basic,instagram_manage_insights' : 'ads_read';
  $('login-error').hidden = true;
  window.FB.login(async response => {
    if (!response.authResponse?.accessToken) return loginError('Facebook sign-in was cancelled or access was not granted.');
    try {
      await saveConnection(response.authResponse.accessToken, response.authResponse.expiresIn, response.authResponse.userID);
      if ($('instagram-permissions').checked) void discoverInstagram();
    } catch (error) { loginError(error.message); }
  }, { scope, return_scopes: true, auth_type: 'rerequest' });
});
$('save-token').addEventListener('click', async () => {
  const token = $('manual-token').value.trim();
  if (!token || /\s/.test(token)) return loginError('Paste a complete access token without spaces.');
  try { await saveConnection(token, null, null, 'manual'); $('manual-token').value = ''; } catch (error) { loginError(error.message); }
});
$('disconnect-button').addEventListener('click', () => { state.connection = null; state.tokenSource = 'server'; store(KEYS.tokenSource, 'server'); localStorage.removeItem(KEYS.connection); resetProfiles(); connectionUI(); toast('This browser’s saved token was removed.'); });
async function discoverInstagram() {
  try {
    const result = await api('/api/instagram-accounts', {});
    $('own-instagram').innerHTML = '<option value="">Use the connected account</option>' + result.accounts.map(account => `<option value="${E(account.id)}">@${E(account.username ?? account.id)}</option>`).join('');
    if (result.accounts[0]?.id) { store(KEYS.ownIG, result.accounts[0].id); $('own-instagram').value = result.accounts[0].id; }
    toast(result.accounts.length ? `Found ${result.accounts.length} connected Instagram account${result.accounts.length === 1 ? '' : 's'}.` : 'No professional Instagram account was returned.');
  } catch (error) { loginError(error.message); }
}
$('discover-instagram').addEventListener('click', discoverInstagram);
$('own-instagram').addEventListener('change', () => store(KEYS.ownIG, $('own-instagram').value));

async function testMetaConnection(button, output) {
  button.disabled = true; output.hidden = false; output.className = 'connection-status';
  output.textContent = 'Testing Ad Library access through this server…';
  try {
    const result = await api('/api/test-connection', {
      keyword: parseKeywords()[0], country: [...state.countries][0],
    });
    state.config.appSecretAvailable = result.appSecretAvailable; connectionUI();
    output.className = result.ok ? 'connection-status' : 'notice error-notice';
    output.textContent = `${result.message} Token: ${result.tokenSource === 'browser' ? 'Facebook login saved in this browser' : 'project .env.local'}. Request signing: ${result.proofAttached ? 'included' : 'not configured'}.${result.details?.code != null ? ` Meta error code: ${result.details.code}.` : ''}`;
    if (result.code === 'AD_LIBRARY_ACCESS_REQUIRED') {
      const link = document.createElement('a'); link.href = 'https://www.facebook.com/ads/library/api/'; link.target = '_blank'; link.rel = 'noreferrer';
      link.textContent = ' Review Ad Library API access'; output.append(link);
    }
  } catch (error) { output.className = 'notice error-notice'; output.textContent = error.message; }
  finally { button.disabled = false; }
}
$('test-connection').addEventListener('click', event => testMetaConnection(event.currentTarget, $('connection-test-result')));

function renderMarkets() {
  if (!state.config) return;
  $('markets-button').textContent = `${state.countries.size} target countr${state.countries.size === 1 ? 'y' : 'ies'}`;
  const query = $('market-filter').value.toLowerCase();
  const list = state.config.markets.filter(market => !query ? market.checkoutMarket || state.countries.has(market.code) : `${market.name} ${market.code} ${market.currency}`.toLowerCase().includes(query));
  const groups = new Map();
  for (const market of list) { if (!groups.has(market.currency)) groups.set(market.currency, []); groups.get(market.currency).push(market); }
  $('market-list').innerHTML = [...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([currency, markets]) => `<div class="currency-heading">${E(currency)}</div>${markets.map(market => `<label class="market-option"><input type="checkbox" data-country="${E(market.code)}" ${state.countries.has(market.code) ? 'checked' : ''}><span>${E(market.name)}</span><small>${market.commercialReach ? '<span class="globe" title="Commercial reach available">◎</span>' : 'Ad Library'}</small></label>`).join('')}`).join('');
  syncMetricMode();
}
function syncMetricMode() {
  const hasReachCountry = [...state.countries].some(code => state.config.markets.find(market => market.code === code)?.commercialReach);
  $('include-reach').disabled = state.countries.size > 0 && !hasReachCountry;
  if ($('include-reach').disabled) $('include-reach').checked = false;
  $('metrics-hint').textContent = $('include-reach').checked
    ? 'Reach searches use EU/UK coverage; other selected countries get Ad Library links.'
    : 'Search available ad details for all selected countries. Commercial ads outside EU/UK can be absent from Meta’s API archive.';
}
$('include-reach').addEventListener('change', syncMetricMode);
$('markets-button').addEventListener('click', () => { $('market-popover').hidden = !$('market-popover').hidden; $('markets-button').setAttribute('aria-expanded', String(!$('market-popover').hidden)); });
$('markets-close').addEventListener('click', () => { $('market-popover').hidden = true; $('markets-button').setAttribute('aria-expanded', 'false'); });
$('market-filter').addEventListener('input', renderMarkets);
$('market-list').addEventListener('change', event => { const code = event.target.dataset.country; if (!code) return; event.target.checked ? state.countries.add(code) : state.countries.delete(code); renderMarkets(); });
document.querySelectorAll('[data-market-preset]').forEach(button => button.addEventListener('click', () => {
  const preset = button.dataset.marketPreset;
  state.countries = new Set(preset === 'clear' ? [] : (preset === 'checkout' ? state.config.checkoutMarkets : state.config.markets.filter(market => preset === 'eu' ? EU.has(market.code) : market.commercialReach)).map(market => market.code));
  renderMarkets();
}));
document.addEventListener('click', event => { if (!event.target.closest('.market-field')) { $('market-popover').hidden = true; $('markets-button').setAttribute('aria-expanded', 'false'); } });
document.addEventListener('keydown', event => { if (event.key === 'Escape') { $('market-popover').hidden = true; $('markets-button').setAttribute('aria-expanded', 'false'); } });

function showError(message, code) {
  $('error-panel').innerHTML = `<strong>${E(message)}</strong>${code === 'AUTH_REQUIRED' ? ' <button class="quiet-button" id="error-connect">Connect Facebook</button>' : ['NETWORK', 'META_ACCESS', 'AD_LIBRARY_ACCESS_REQUIRED', 'APP_SECRET_REQUIRED', 'APP_SECRET_INVALID'].includes(code) ? '<br><button class="quiet-button" id="error-test-connection">Test Meta connection</button> · <a href="https://www.facebook.com/ads/library/api/" target="_blank" rel="noreferrer">Ad Library access requirements</a><div id="error-connection-result" role="status" hidden></div>' : ''}`;
  $('error-panel').hidden = false;
  $('error-connect')?.addEventListener('click', () => $('connection-button').click());
  $('error-test-connection')?.addEventListener('click', event => testMetaConnection(event.currentTarget, $('error-connection-result')));
}
function coveragePanel(result) {
  const unsupported = result.libraryOnly ?? [];
  const capped = (result.searches ?? []).filter(search => search.truncated).length;
  const errors = result.errors?.length ?? 0;
  if (!unsupported.length && !capped && !errors && !result.cancelled && !result.interrupted && result.includeReach !== false) { $('coverage-panel').hidden = true; return; }
  let html = result.includeReach === false ? '<p>Reach and demographics are off. This search requests ad text, advertiser, platforms, dates and source links from Meta’s available archive. Post likes and comments require separate access to the original post.</p>' : '';
  if (unsupported.length) html += `<details ${result.includeReach === false ? 'open' : ''}><summary><strong>Limited API coverage for ${unsupported.length} selected markets.</strong> Open full commercial-ad searches in Meta’s website.</summary><p>Meta’s archive does not provide complete commercial-ad coverage outside the EU/UK. Removing reach fields does not unlock those missing ads. Empty API results do not mean there are no ads in that country.</p><div class="country-library-links">${unsupported.flatMap(market => (market.searches ?? []).map(search => linkButton(search.url, `${market.name} · ${search.keyword}`))).join('')}</div></details>`;
  if (result.cancelled || result.interrupted) html += '<p>Search stopped before all pages loaded. The ads collected so far are available below; the final total is not yet known.</p>';
  if (capped) html += `<div>${capped} keyword search${capped === 1 ? ' has' : 'es have'} more available pages. Run this search again to load all available pages.</div>`;
  if (errors) html += `<div>${errors} search${errors === 1 ? '' : 'es'} did not finish. Results show the successful requests only.</div>`;
  $('coverage-panel').innerHTML = html; $('coverage-panel').hidden = false;
}

$('keywords').addEventListener('input', keywordCount);
document.querySelectorAll('[data-keyword]').forEach(button => button.addEventListener('click', () => { $('keywords').value = button.dataset.keyword; keywordCount(); $('keywords').focus(); }));
function updateDateRange() {
  const custom = $('lookback').value === 'custom';
  $('date-range-fields').hidden = !custom;
  for (const id of ['date-start', 'date-end']) {
    $(id).disabled = !custom; $(id).required = custom;
    $(id).max = new Date().toISOString().slice(0, 10);
  }
  $('date-end').min = $('date-start').value;
}
$('lookback').addEventListener('change', updateDateRange);
$('date-start').addEventListener('change', updateDateRange);
updateDateRange();
$('search-form').addEventListener('submit', async event => {
  event.preventDefault();
  const keywords = parseKeywords();
  if (!keywords.length || keywords.length > 200 || keywords.some(keyword => keyword.length > 100)) return showError('Enter one to 200 keywords, each at most 100 characters.');
  if (!state.countries.size) return showError('Choose at least one target country.');
  if (!state.config?.sharedConnectionMode && state.tokenSource === 'browser' && state.connection?.expiresAt && state.connection.expiresAt <= Date.now()) return showError('Your browser’s Facebook connection expired. Reconnect to continue.', 'AUTH_REQUIRED');
  if ($('lookback').value === 'custom' && (!$('date-start').value || !$('date-end').value || $('date-start').value > $('date-end').value)) return showError('Choose a valid date range with the start on or before the end.');
  try { await flushHistory(); } catch { /* Storage errors are shown separately. */ }
  state.controller?.abort(); const controller = new AbortController(); state.controller = controller;
  let resolveSearch;
  state.searchFinished = new Promise(resolve => { resolveSearch = resolve; });
  const query = { runId: crypto.randomUUID(), keywords, countries: [...state.countries], status: $('status').value,
    includeReach: $('include-reach').checked, ...($('lookback').value === 'custom'
      ? { dateStart: $('date-start').value, dateEnd: $('date-end').value }
      : { lookbackDays: Number($('lookback').value) }) };
  let pendingResult = { runId: query.runId, keywords, query, captured_at: new Date().toISOString(), ads: [], complete: false,
    selectedCountries: state.config.markets.filter(market => state.countries.has(market.code)), includeReach: query.includeReach }, completed = false, batchSequence = 0;
  history.replaceState(null, '', `/?search=${encodeURIComponent(query.runId)}`);
  void saveHistory(pendingResult, 'running');
  state.replay = false; acceptResult({ ...pendingResult, historyStatus: 'running' }, { refreshFollowers: false });
  const pendingAds = new Map(), pendingSearches = new Map();
  $('search-button').disabled = true; $('stop-button').hidden = false; $('search-progress').hidden = false; $('search-progress').textContent = 'Connecting to Meta…'; $('error-panel').hidden = true;
  try {
    const response = await fetch('/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(query), signal: controller.signal });
    if (!response.ok) {
      const error = await response.json();
      pendingResult.failure = error.error ?? 'Search did not finish.';
      if (error.libraryOnly) coveragePanel({ libraryOnly: error.libraryOnly, countries: [] });
      showError(error.error ?? 'Search did not finish.', error.code); return;
    }
    const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n'); buffer = chunks.pop() ?? '';
      for (const chunk of chunks) {
        if (!chunk.startsWith('data: ')) continue;
        const message = JSON.parse(chunk.slice(6));
        if (message.type === 'start') {
          pendingResult = { ...message.result, query, ads: [] };
          void saveHistory(pendingResult, 'running');
          acceptResult({ ...pendingResult, historyStatus: 'running' }, { refreshFollowers: false, preserveView: true });
        }
        if (message.type === 'batch') {
          for (const ad of message.ads) pendingAds.set(String(ad.id), ad);
          pendingSearches.set(message.query, { query: message.query, pages: message.pages, returned_records: message.returnedRecords, truncated: message.hasMore });
          void queueArchive(() => appendSearchBatch(pendingResult.runId, { ...message, sequence: ++batchSequence }));
          acceptResult({ ...pendingResult, ads: [...pendingAds.values()], searches: [...pendingSearches.values()], historyStatus: 'running' },
            { refreshFollowers: false, preserveView: true });
          $('search-progress').textContent = `${fmt(pendingAds.size)} unique ads found · ${message.query} · Page ${message.pages}${message.hasMore ? ' · Loading next page…' : ' · All pages loaded'}`;
        }
        if (message.type === 'progress') $('search-progress').textContent = message.message;
        if (message.type === 'error') {
          pendingResult.failure = message.message;
          if (message.libraryOnly?.length) coveragePanel(message);
          showError(message.message, message.code);
          if (message.code === 'AUTH_REQUIRED') {
            if (state.config?.sharedConnectionMode && state.config.connection) { invalidConnectionVersion = state.config.connection.version; state.config.connection.reconnectRequired = true; }
            if (state.tokenSource === 'browser' && state.connection) { state.connection.expiresAt = Date.now() - 1; store(KEYS.connection, state.connection); }
            connectionUI();
          }
        }
        if (message.type === 'complete') { completed = true; state.replay = false; message.result.query = query; acceptResult(message.result); void saveHistory(message.result); }
      }
    }
  } catch (error) { if (error.name !== 'AbortError') { pendingResult.failure = error.message; showError(error.message, 'NETWORK'); } }
  finally {
    if (state.controller === controller) {
      if (!completed && pendingResult) {
        const partial = { ...pendingResult, ads: [...pendingAds.values()], searches: [...pendingSearches.values()],
          cancelled: controller.signal.aborted, interrupted: !controller.signal.aborted, complete: false };
        if (pendingAds.size) { state.replay = false; acceptResult(partial); }
        void saveHistory(partial, controller.signal.aborted ? 'cancelled' : pendingResult.failure ? 'failed' : 'partial');
      }
      $('search-button').disabled = false; $('stop-button').hidden = true; $('search-progress').hidden = true; state.controller = null;
      state.searchFinished = null;
    }
    resolveSearch();
  }
});
$('stop-button').addEventListener('click', () => { state.controller?.abort(); toast('Search stopped. Keeping the ads collected so far.'); });

function acceptResult(result, { refreshFollowers = true, preserveView = false } = {}) {
  const previousPlatform = $('platform-filter').value;
  if (!preserveView) {
  state.reachOnly = false; state.keyword = ''; state.advertiser = ''; state.advertiserPage = 0;
  state.selected = result.ads[0]?.id ?? null; state.page = 0; state.tab = 'all'; state.region = 'EU'; state.demoCountry = 'ALL';
  $('result-filter').value = ''; $('platform-filter').value = 'all';
  }
  state.result = result;
  $('stat-ads').textContent = fmt(result.ads.length);
  $('stat-ads').previousElementSibling.textContent = result.complete ? 'Total ads' : 'Ads loaded';
  $('stat-ads').nextElementSibling.textContent = result.complete ? 'Unique ads · All API pages loaded' : result.historyStatus === 'running' ? 'Unique ads · Search in progress' : 'Unique ads · Partial results';
  $('stat-advertisers').textContent = fmt(new Set(result.ads.map(ad => ad.page_id)).size);
  $('stat-reach').textContent = fmt(result.ads.filter(ad => { const reach = readReach(ad); return reach.eu != null || reach.uk != null; }).length);
  $('stat-reach').nextElementSibling.textContent = result.includeReach === false ? 'Reach metrics switched off' : 'EU or UK reported reach';
  $('include-reach').checked = result.includeReach !== false;
  syncMetricMode();
  document.querySelector('.ads-table').classList.toggle('metadata-only', result.includeReach === false);
  $('stat-keywords').textContent = fmt(result.keywords?.length ?? 0);
  $('stat-date').textContent = `${result.imported ? 'Imported' : 'Observed'} ${time(result.captured_at)}`;
  const platforms = [...new Set(result.ads.flatMap(ad => ad.publisher_platforms ?? []).map(platform => platform.toUpperCase()))];
  $('platform-filter').innerHTML = '<option value="all">All platforms</option>' + platforms.map(platform => `<option value="${E(platform)}">${E(platformNames[platform] ?? platform)}</option>`).join('');
  if (preserveView && platforms.includes(previousPlatform)) $('platform-filter').value = previousPlatform;
  $('export-csv').disabled = !result.ads.length; $('export-json').disabled = false;
  renderComparison(); renderAnalysis(); coveragePanel(result); renderResults({ refreshFollowers });
}
let latestAnalysis = null, baselineGeneration = 0;
function renderAnalysisRows() {
  if (!latestAnalysis) return;
  const filter = $('analysis-filter').value;
  const rows = latestAnalysis.rows.filter(row => filter === 'all' || (filter === 'duplicates' ? row.copyGroupSize > 1 : filter === 'missing' ? !row.title : row.signals.some(signal => signal.name === filter)));
  rows.sort((a, b) => b.copyGroupSize - a.copyGroupSize || (a.ageDays ?? Infinity) - (b.ageDays ?? Infinity));
  $('analysis-rows').innerHTML = rows.slice(0, 50).map(row => `<tr><td><button type="button" class="quiet-button" data-analysis-ad="${E(row.id)}">${E(row.advertiser)}</button><small class="analysis-ad-title">${E(row.title || 'Creative text not returned')}</small></td><td>${row.ageDays == null ? 'Unknown' : `${fmt(row.ageDays)} days`}</td><td>${row.copyGroup ? `#${row.copyGroup} · ${fmt(row.copyGroupSize)} ads` : '—'}</td><td>${row.signals.map(signal => `<span class="analysis-tag">${E(signal.name)}: “${E(signal.evidence)}”</span>`).join(' ') || 'No rule matched'}</td></tr>`).join('');
  $('analysis-row-count').textContent = rows.length ? `Showing ${fmt(Math.min(50, rows.length))} of ${fmt(rows.length)} matching ads. Export the analysis for every row.` : 'No ads match this pattern.';
}
function renderAnalysis() {
  const result = state.result;
  $('analysis-section').hidden = !result?.ads.length;
  if (!result?.ads.length) return;
  latestAnalysis = analyzeAds(result);
  const analysis = latestAnalysis;
  $('analysis-summary').innerHTML = [[analysis.repeatedGroups, 'Repeated-copy groups'], [analysis.repeatedAds, 'Ads with repeated copy'], [analysis.missingCopy, 'Ads missing creative text'], [`${analysis.topFiveShare}%`, 'Share of ads from top 5 advertisers']].map(([value, label]) => `<div><strong>${typeof value === 'number' ? fmt(value) : value}</strong><span>${label}</span></div>`).join('');
  const list = entries => entries.map(([label, count]) => `<div class="analysis-count"><span>${E(label)}</span><strong>${fmt(count)}</strong></div>`).join('');
  $('analysis-signals').innerHTML = list(Object.entries(analysis.counts).sort((a, b) => b[1] - a[1]));
  $('analysis-ages').innerHTML = list(Object.entries(analysis.ages));
  renderAnalysisRows();
  const generation = ++baselineGeneration;
  $('analysis-diff').textContent = '';
  $('analysis-baseline').innerHTML = '<option value="">Choose a previous search…</option>';
  void listSearches().then(records => {
    if (generation !== baselineGeneration) return;
    $('analysis-baseline').innerHTML += records.filter(record => record.runId !== result.runId).map(record => `<option value="${E(record.runId)}">${E(time(record.captured_at))} · ${E(record.keywords.join(', '))} · ${fmt(record.adCount)} ads</option>`).join('');
  }).catch(() => { $('analysis-diff').textContent = 'Saved search comparisons are unavailable in this browser.'; });
}
for (const name of signalNames) $('analysis-filter').insertAdjacentHTML('beforeend', `<option value="${E(name)}">${E(name)}</option>`);
$('analysis-filter').addEventListener('change', renderAnalysisRows);
$('analysis-rows').addEventListener('click', event => { const button = event.target.closest('[data-analysis-ad]'); if (button) { selectAd(button.dataset.analysisAd); $('ad-detail').scrollIntoView({ block: 'start', behavior: 'auto' }); } });
$('analysis-baseline').addEventListener('change', async () => {
  const selected = $('analysis-baseline').value, result = state.result;
  if (!selected) { $('analysis-diff').textContent = ''; return; }
  try {
    const previous = await getSearch(selected);
    if (state.result !== result || $('analysis-baseline').value !== selected) return;
    if (!previous) throw new Error('Saved search not found.');
    const diff = compareSnapshots(result, previous);
    $('analysis-diff').textContent = `${fmt(diff.newlyObserved.length)} newly observed · ${fmt(diff.shared.length)} in both · ${fmt(diff.absent.length)} absent from this snapshot. ${diff.partial ? 'At least one search is partial. ' : ''}Different filters or archive coverage can explain changes; these are not confirmed launches or stopped ads.`;
  } catch { $('analysis-diff').textContent = 'Could not load that saved search.'; }
});
$('analysis-export').addEventListener('click', () => {
  if (!latestAnalysis) return;
  const rows = latestAnalysis.rows.map(row => ({ ad_id: row.id, advertiser: row.advertiser, title: row.title, elapsed_days: row.ageDays, copy_group: row.copyGroup, matching_copy_ads: row.copyGroupSize, signals: row.signals.map(signal => `${signal.name}: ${signal.evidence}`).join(' | ') }));
  downloadCSV(rows, ['ad_id', 'advertiser', 'title', 'elapsed_days', 'copy_group', 'matching_copy_ads', 'signals'], 'meta-ad-patterns.csv');
});
function renderComparison() {
  const result = state.result;
  if (!result || result.keywords.length < 2) { $('comparison-section').hidden = true; return; }
  const rows = keywordComparison(result.ads, result.keywords), maximum = Math.max(1, ...rows.map(row => row.euMaximum ?? 0));
  $('comparison-chart').innerHTML = rows.map(row => `<div class="bar-row"><span class="bar-label" title="${E(row.keyword)}">${E(row.keyword)}</span><div class="bar-track"><div class="bar-fill" style="width:${(row.euMaximum ?? 0) / maximum * 100}%"></div></div><span class="bar-value">${compact(row.euMaximum)}</span></div>`).join('');
  $('comparison-body').innerHTML = rows.map(row => `<tr><td>${E(row.keyword)}</td><td>${fmt(row.ads)}</td><td>${fmt(row.advertisers)}</td><td title="${row.euWithData} ads with reported EU reach">${fmt(row.euMedian)}</td><td title="${row.ukWithData} ads with reported UK reach">${fmt(row.ukMedian)}</td></tr>`).join('');
  $('comparison-section').hidden = false;
}
function profileFor(ad) {
  const apiProfile = state.profiles[ad.page_id];
  const manual = state.manual[ad.page_id];
  if (!manual) return apiProfile;
  const channels = [...(apiProfile?.channels ?? [])];
  for (const [platform, field] of [['FACEBOOK', 'facebook'], ['INSTAGRAM', 'instagram']]) {
    const existing = channels.findIndex(channel => channel.platform === platform);
    const username = platform === 'FACEBOOK' ? manual.facebookUsername : manual.username;
    if (manual[field] == null && !username) continue;
    const observation = { ...(channels[existing] ?? { platform, followers: null, status: 'unavailable' }),
      ...(manual[field] != null ? { followers: manual[field], source: 'Manual observation', status: 'available', observedAt: manual.observedAt, sourceURL: manual.source } : {}),
      ...(username ? { username, identitySource: 'Manual observation',
        url: platform === 'FACEBOOK' ? `https://www.facebook.com/${username}` : `https://www.instagram.com/${username}/` } : {}),
    };
    existing < 0 ? channels.push(observation) : channels.splice(existing, 1, observation);
  }
  return { ...apiProfile, channels };
}
function renderOverviewControls() {
  const all = state.result?.ads ?? [];
  $('all-count').textContent = fmt(all.length);
  $('saved-count').textContent = fmt(all.filter(ad => state.saved.has(ad.id)).length);
  $('advertisers-count').textContent = fmt(advertiserSummary(all).length);
  for (const [id, tab] of [['all-tab', 'all'], ['saved-tab', 'saved'], ['advertisers-tab', 'advertisers']]) {
    $(id).classList.toggle('active', state.tab === tab);
    $(id).setAttribute('aria-selected', String(state.tab === tab));
  }
  for (const button of document.querySelectorAll('[data-overview]')) {
    button.disabled = !state.result;
    const active = button.dataset.overview === 'advertisers' ? state.tab === 'advertisers'
      : button.dataset.overview === 'reach' ? state.reachOnly : button.dataset.overview === 'keywords' ? Boolean(state.keyword)
      : state.tab === 'all' && !state.reachOnly && !state.keyword && !state.advertiser && !$('result-filter').value && $('platform-filter').value === 'all';
    button.setAttribute('aria-pressed', String(active));
  }
  const advertiser = all.find(ad => String(ad.page_id ?? `unknown:${ad.id}`) === state.advertiser);
  const filters = [state.reachOnly && ['reach', 'With reported reach'], state.keyword && ['keyword', state.keyword],
    state.advertiser && ['advertiser', advertiser?.page_name ?? 'Selected advertiser']].filter(Boolean);
  $('active-filters').hidden = !filters.length;
  $('active-filters').innerHTML = filters.map(([key, label]) => `<button type="button" data-remove-filter="${key}" aria-label="Remove ${E(label)} filter">${E(label)} <span aria-hidden="true">×</span></button>`).join('');
  $('keyword-filter-buttons').innerHTML = [['', 'All keywords'], ...(state.result?.keywords ?? []).map(keyword => [keyword, keyword])].map(([value, label]) =>
    `<button type="button" data-filter-keyword="${E(value)}" aria-pressed="${state.keyword === value}">${E(label)} <span>${fmt(value ? all.filter(ad => ad.matched_queries?.includes(value)).length : all.length)}</span></button>`).join('');
}
function scrollToResults() {
  document.querySelector('.results-section').scrollIntoView({ block: 'start', behavior: 'auto' });
}
document.querySelectorAll('[data-overview]').forEach(button => button.addEventListener('click', () => {
  if (button.dataset.overview === 'keywords') {
    $('keyword-filter-panel').hidden = !$('keyword-filter-panel').hidden;
    button.setAttribute('aria-expanded', String(!$('keyword-filter-panel').hidden));
    if (!$('keyword-filter-panel').hidden) $('keyword-filter-panel').scrollIntoView({ block: 'nearest' });
    return;
  }
  state.tab = button.dataset.overview === 'advertisers' ? 'advertisers' : 'all';
  state.reachOnly = button.dataset.overview === 'reach';
  state.keyword = ''; state.advertiser = ''; state.page = 0; state.advertiserPage = 0;
  $('result-filter').value = ''; $('platform-filter').value = 'all';
  renderResults(); scrollToResults();
}));
$('keyword-filter-buttons').addEventListener('click', event => {
  const button = event.target.closest('[data-filter-keyword]'); if (!button) return;
  state.keyword = button.dataset.filterKeyword; state.page = 0; state.advertiserPage = 0;
  renderResults(); scrollToResults();
});
$('active-filters').addEventListener('click', event => {
  const key = event.target.closest('[data-remove-filter]')?.dataset.removeFilter; if (!key) return;
  if (key === 'reach') state.reachOnly = false; else state[key] = '';
  state.page = 0; state.advertiserPage = 0; renderResults();
});
function renderAdvertisers(ads) {
  const advertisers = advertiserSummary(ads, $('advertiser-sort').value);
  const pages = Math.max(1, Math.ceil(advertisers.length / ADVERTISER_PAGE_SIZE));
  state.advertiserPage = Math.max(0, Math.min(state.advertiserPage, pages - 1));
  const visible = advertisers.slice(state.advertiserPage * ADVERTISER_PAGE_SIZE, (state.advertiserPage + 1) * ADVERTISER_PAGE_SIZE);
  document.querySelector('.results-layout').classList.add('advertisers-view');
  $('ad-detail').hidden = true; $('ads-table-wrap').hidden = true; $('empty-state').hidden = true;
  document.querySelector('.followers-toolbar').hidden = true;
  $('sort').hidden = true; $('advertiser-sort').hidden = false; $('advertiser-grid').hidden = false;
  $('result-filter').placeholder = 'Filter advertisers or their ads…';
  $('advertiser-grid').innerHTML = visible.length ? visible.map(group => {
    const metric = group.impressions;
    const impressions = !metric.reported ? '—' : metric.upper == null ? `${fmt(metric.lower)}+`
      : metric.lower === metric.upper ? fmt(metric.lower) : `${fmt(metric.lower)}–${fmt(metric.upper)}`;
    return `<article class="advertiser-card"><div class="advertiser-card-heading"><h2>${E(group.name)}</h2><div class="advertiser-platforms">${[...group.platforms].map(platform => `<span title="${E(platformNames[platform] ?? platform)}">${icon(platform)}</span>`).join('')}</div></div>
      <dl><div><dt>Total ads</dt><dd>${fmt(group.ads.length)}</dd></div><div><dt>Total impressions <span class="metric-help" tabindex="0" role="img" aria-label="Sum of reported ad impressions in this search. Meta may return ranges or no data. Ranges are sorted by their lower bound. These are not unique people or an EU-only count unless Meta specifies that scope." title="Sum of reported impressions for matching ads. Ranges sort by the lower bound. These are not necessarily EU-only impressions.">ⓘ</span></dt><dd>${impressions}</dd><small>${metric.reported ? `${fmt(metric.reported)} of ${fmt(group.ads.length)} ads reporting` : 'Not reported'}</small></div><div><dt>Latest ad start</dt><dd class="advertiser-start">${group.latestStart == null ? '—' : E(date(new Date(group.latestStart).toISOString()))}</dd></div></dl>
      <div class="advertiser-card-actions"><button type="button" class="secondary-button" data-view-advertiser="${E(group.id)}">View ${fmt(group.ads.length)} ad${group.ads.length === 1 ? '' : 's'}</button>${linkButton(`https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=ALL&view_all_page_id=${encodeURIComponent(group.id)}`, 'Ad Library')}</div></article>`;
  }).join('') : '<p class="advertisers-empty">No advertisers match these filters.</p>';
  $('pagination').hidden = !advertisers.length;
  $('page-label').textContent = `Page ${state.advertiserPage + 1} of ${pages} · ${fmt(advertisers.length)} advertisers`;
  $('previous-page').disabled = state.advertiserPage === 0; $('next-page').disabled = state.advertiserPage + 1 >= pages;
}
$('advertiser-grid').addEventListener('click', event => {
  const id = event.target.closest('[data-view-advertiser]')?.dataset.viewAdvertiser; if (!id) return;
  state.advertiser = id; state.tab = 'all'; state.page = 0;
  renderResults({ refreshFollowers: true }); scrollToResults();
});
function sortedAds() {
  const ads = filterResearchAds((state.result?.ads ?? []).filter(ad => state.tab !== 'saved' || state.saved.has(ad.id)), {
    query: $('result-filter').value, platform: $('platform-filter').value, reachOnly: state.reachOnly,
    keyword: state.keyword, advertiser: state.advertiser,
  });
  const sort = $('sort').value;
  return [...ads].sort((a, b) => sort === 'eu' || sort === 'uk' ? (readReach(b)[sort] ?? -1) - (readReach(a)[sort] ?? -1)
    : sort === 'oldest' ? (Date.parse(a.ad_delivery_start_time) || Infinity) - (Date.parse(b.ad_delivery_start_time) || Infinity)
    : (Date.parse(b.ad_delivery_start_time) || 0) - (Date.parse(a.ad_delivery_start_time) || 0));
}
function renderResults({ refreshFollowers = false } = {}) {
  closeChannelPopover();
  const ads = sortedAds();
  renderOverviewControls();
  if (state.tab === 'advertisers') { renderAdvertisers(ads); scheduleHistoryUpdate(); return; }
  document.querySelector('.results-layout').classList.remove('advertisers-view');
  $('advertiser-grid').hidden = true; $('ad-detail').hidden = false;
  document.querySelector('.followers-toolbar').hidden = false;
  $('sort').hidden = false; $('advertiser-sort').hidden = true;
  $('result-filter').placeholder = 'Filter advertiser or ad text…';
  state.page = Math.max(0, Math.min(state.page, Math.ceil(ads.length / PAGE_SIZE) - 1));
  const visible = ads.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);
  if (!visible.some(ad => ad.id === state.selected)) {
    state.selected = visible[0]?.id ?? null; state.region = 'EU'; state.demoCountry = 'ALL';
  }
  queueVisibleProfiles(visible, { refresh: refreshFollowers });
  const followerAds = visible.filter(ad => (ad.publisher_platforms ?? []).some(platform => ['FACEBOOK', 'INSTAGRAM'].includes(platform.toUpperCase())));
  const loadingFollowers = followerAds.some(ad => state.loadingProfiles.has(String(ad.page_id)));
  $('follower-status').textContent = loadingFollowers ? 'Loading followers…' : 'Channel followers';
  $('refresh-followers').disabled = !visible.length || loadingFollowers;
  $('all-count').textContent = fmt(state.result?.ads.length ?? 0);
  $('saved-count').textContent = fmt((state.result?.ads ?? []).filter(ad => state.saved.has(ad.id)).length);
  $('empty-state').hidden = visible.length > 0;
  $('ads-table-wrap').hidden = !visible.length;
  $('pagination').hidden = !visible.length;
  if (!visible.length && state.result) {
    $('empty-state').querySelector('h2').textContent = state.tab === 'saved' ? 'Keep the ads worth a closer look.' : state.result.limitedCoverage ? 'No ads returned by Meta’s limited archive.' : 'No ads in this returned sample.';
    $('empty-state').querySelector('p').textContent = state.tab === 'saved' ? 'Select an ad and save it to your shortlist.' : state.result.limitedCoverage ? 'Open the country’s Ad Library search above to see commercial ads on Meta’s website.' : 'Try broader wording or another market. An empty search is not proof that nobody advertises.';
  }
  $('ads-body').innerHTML = visible.map(ad => {
    const reach = readReach(ad), channels = channelFollowers(ad, profileFor(ad));
    return `<tr tabindex="0" data-ad-id="${E(ad.id)}" aria-label="Inspect ${E(ad.page_name ?? 'advertiser')} ad" class="${state.selected === ad.id ? 'selected' : ''}"><td><div class="advertiser-cell"><span class="avatar">${E((ad.page_name ?? 'AD').split(/\s+/).slice(0, 2).map(word => word[0]).join(''))}</span><div><div class="advertiser-name">${E(ad.page_name ?? 'Unknown advertiser')}</div><div class="ad-excerpt">${textWithLinkButtons(ad.ad_creative_link_titles?.[0] ?? ad.ad_creative_bodies?.[0] ?? 'Open the ad in Meta to inspect its creative.', 'Visit website')}</div>${ad.matched_queries?.[0] ? `<span class="query-tag">${E(ad.matched_queries[0])}</span>` : ''}<div class="ad-row-actions">${linkButton(libraryURL(ad), 'Ad Library', 'Open this ad in Meta Ad Library in a new tab')}</div></div></div></td><td>${channels.length ? channels.map(channel => `<div class="channel-small">${icon(channel.platform)}${channelLink(ad, channel)}<span>${followerValue(ad, channel)}</span></div>`).join('') : '<span class="unavailable">Platforms not reported</span>'}</td><td class="reach-number">${fmt(reach.eu)}</td><td class="reach-number">${fmt(reach.uk)}</td><td>${E(date(ad.ad_delivery_start_time))}</td></tr>`;
  }).join('');
  $('page-label').textContent = `Page ${state.page + 1} of ${Math.max(1, Math.ceil(ads.length / PAGE_SIZE))} · ${state.page * PAGE_SIZE + 1}–${Math.min((state.page + 1) * PAGE_SIZE, ads.length)} of ${fmt(ads.length)} ads`;
  $('previous-page').disabled = state.page === 0; $('next-page').disabled = (state.page + 1) * PAGE_SIZE >= ads.length;
  renderDetail();
  scheduleHistoryUpdate();
}
function selectAd(id) { state.selected = id; state.region = 'EU'; state.demoCountry = 'ALL'; renderResults(); if (matchMedia('(max-width:900px)').matches) $('ad-detail').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }
$('ads-body').addEventListener('click', event => { if (event.target.closest('a,button')) return; const row = event.target.closest('[data-ad-id]'); if (row) selectAd(row.dataset.adId); });
$('ads-body').addEventListener('keydown', event => { if (event.target.closest('a,button')) return; if (['Enter', ' '].includes(event.key)) { event.preventDefault(); const row = event.target.closest('[data-ad-id]'); if (row) selectAd(row.dataset.adId); } });
['result-filter', 'platform-filter', 'sort', 'advertiser-sort'].forEach(id => $(id).addEventListener(id === 'result-filter' ? 'input' : 'change', () => { state.page = 0; state.advertiserPage = 0; renderResults({ refreshFollowers: true }); }));
$('previous-page').addEventListener('click', () => { state.tab === 'advertisers' ? state.advertiserPage-- : state.page--; renderResults({ refreshFollowers: true }); }); $('next-page').addEventListener('click', () => { state.tab === 'advertisers' ? state.advertiserPage++ : state.page++; renderResults({ refreshFollowers: true }); });
$('refresh-followers').addEventListener('click', () => renderResults({ refreshFollowers: true }));
for (const tab of ['all', 'saved', 'advertisers']) $(tab === 'advertisers' ? 'advertisers-tab' : `${tab}-tab`).addEventListener('click', () => {
  state.tab = tab; state.page = 0; state.advertiserPage = 0;
  if (tab === 'advertisers') state.advertiser = '';
  renderResults({ refreshFollowers: true });
});

function bars(rows, name = value => value) {
  const maximum = Math.max(1, ...rows.map(row => row.value));
  return rows.map(row => `<div class="bar-row"><span class="bar-label" title="${E(name(row.label))}">${E(name(row.label))}</span><div class="bar-track"><div class="bar-fill" style="width:${row.value / maximum * 100}%"></div></div><span class="bar-value">${fmt(row.value)}</span></div>`).join('');
}
const countryName = code => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code === 'UK' ? 'GB' : code); } catch { return code; } };
const creativePreviews = new Map();
const creativeRequests = new Set();
function renderCreativePreview(ad) {
  const container = $('creative-preview');
  if (!container) return;
  const key = `${state.tokenSource}:${state.profileGeneration}:${ad.id}`;
  const preview = creativePreviews.get(key);
  if (preview) {
    container.innerHTML = preview.imageUrl
      ? `<a class="creative-thumbnail" href="${E(libraryURL(ad))}" target="_blank" rel="noreferrer" aria-label="Open creative in Meta Ad Library"><img src="${E(preview.imageUrl)}" alt="Ad creative from ${E(ad.page_name ?? 'this advertiser')}" referrerpolicy="no-referrer" loading="lazy">${preview.mediaType === 'video' ? '<span class="creative-video-label">Video preview · View original to play</span>' : ''}</a>`
      : `<p class="creative-preview-message">${E(preview.message)}</p>`;
    container.querySelector('img')?.addEventListener('error', () => {
      const fallback = { imageUrl: null, message: 'This thumbnail has expired or could not load. View the original ad to see its creative.' };
      creativePreviews.set(key, fallback);
      container.innerHTML = `<p class="creative-preview-message">${E(fallback.message)}</p>`;
    }, { once: true });
    return;
  }
  container.innerHTML = '<p class="creative-preview-message" role="status">Loading creative preview…</p>';
  if (creativeRequests.has(key)) return;
  creativeRequests.add(key);
  void api('/api/creative', { adId: String(ad.id) }).then(result => {
    creativePreviews.set(key, result);
  }).catch(() => {
    creativePreviews.set(key, { imageUrl: null, message: 'Creative preview unavailable. View the original ad to see its creative.' });
  }).finally(() => {
    creativeRequests.delete(key);
    if (creativePreviews.size > 100) creativePreviews.delete(creativePreviews.keys().next().value);
    if (String(state.selected) === String(ad.id) && key === `${state.tokenSource}:${state.profileGeneration}:${ad.id}`) renderCreativePreview(ad);
  });
}
function renderDetail() {
  closeChannelPopover();
  const ad = state.result?.ads.find(item => item.id === state.selected); if (!ad) { $('ad-detail').innerHTML = emptyDetailHTML; return; }
  if (document.activeElement?.id === 'research-note') return;
  const previousScroll = $('ad-detail').scrollTop;
  const profile = profileFor(ad), reach = readReach(ad), channels = channelFollowers(ad, profile);
  const demo = demographicSummary(ad, state.region), observedCountries = [...new Set(demo.rows.map(row => row.country))];
  const rows = demo.rows.filter(row => state.demoCountry === 'ALL' || row.country === state.demoCountry);
  const byAge = [...rows.reduce((map, row) => map.set(row.age, (map.get(row.age) ?? 0) + row.reach), new Map())].map(([label, value]) => ({ label, value })).sort((a, b) => parseInt(a.label) - parseInt(b.label));
  const byGender = [...rows.reduce((map, row) => map.set(row.gender, (map.get(row.gender) ?? 0) + row.reach), new Map())].map(([label, value]) => ({ label, value }));
  const creative = (ad.ad_creative_bodies ?? []).join('\n\n'), headline = ad.ad_creative_link_titles?.[0];
  const targeting = (ad.target_locations ?? []).map(location => `${location.name ?? 'Unspecified'}${location.excluded ? ' (excluded)' : ''}`).join(', ');
  $('ad-detail').innerHTML = `<div class="detail-heading"><span class="avatar">${E((ad.page_name ?? 'AD').slice(0, 2).toUpperCase())}</span><div class="detail-title"><h2>${E(ad.page_name ?? 'Unknown advertiser')}</h2><p>Library ID ${E(ad.id)} · ${E(date(ad.ad_delivery_start_time))}</p></div><button id="bookmark" class="bookmark-button ${state.saved.has(ad.id) ? 'saved' : ''}" aria-label="${state.saved.has(ad.id) ? 'Remove from shortlist' : 'Save to shortlist'}" aria-pressed="${state.saved.has(ad.id)}">${state.saved.has(ad.id) ? '★' : '☆'}</button></div><section class="creative-preview-block" aria-label="Ad creative preview"><div class="creative-preview-heading"><h3>Ad creative</h3><a href="${E(libraryURL(ad))}" target="_blank" rel="noreferrer">View original ↗</a></div><div id="creative-preview" class="creative-preview"></div></section>${headline ? `<p class="ad-headline">${textWithLinkButtons(headline, 'Visit website')}</p>` : ''}<div class="ad-copy">${adCopyHTML(creative)}</div><p class="ad-caption">${(ad.ad_creative_link_captions ?? []).map(caption => /^(?:https?:\/\/|www\.)?[^\s/]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(caption) ? linkButton(/^https?:\/\//i.test(caption) ? caption : `https://${caption}`, 'Visit website') : textWithLinkButtons(caption, 'Visit website')).join(' ')}</p><div class="detail-actions"><a href="${E(libraryURL(ad))}" target="_blank" rel="noreferrer">View original ad</a><a href="https://www.facebook.com/${encodeURIComponent(ad.page_id)}" target="_blank" rel="noreferrer">Advertiser page</a></div>
    <section class="detail-block"><h3>Channels & followers <button id="edit-channels" class="quiet-button">Add follower counts</button></h3><div class="channel-cards">${channels.map(channel => `<div class="channel-card">${icon(channel.platform)}<div class="channel-description"><strong>${channelLink(ad, channel)}</strong></div><span class="channel-value">${followerValue(ad, channel)}</span></div>`).join('') || '<p class="demo-empty">Meta did not return publishing platforms for this ad.</p>'}</div></section>
    <section class="detail-block"><h3>Observed ad delivery</h3><div class="region-tabs"><button data-region="EU" class="${state.region === 'EU' ? 'active' : ''}" aria-pressed="${state.region === 'EU'}">European Union</button><button data-region="UK" class="${state.region === 'UK' ? 'active' : ''}" aria-pressed="${state.region === 'UK'}">United Kingdom</button></div><div class="reach-card"><strong>${fmt(state.region === 'EU' ? reach.eu : reach.uk)}</strong><span>Estimated accounts reached in ${state.region === 'EU' ? 'the EU' : 'the UK'}</span><p>${state.region === 'EU' ? 'Includes all EU locations reached by this ad, not only the countries in your search.' : 'Unavailable values mean Meta did not return UK reach.'}</p></div>
      <div class="demo-header"><span>Reach demographics</span><select id="demo-country" class="mini-select" aria-label="Demographic country"><option value="ALL">All reported countries</option>${observedCountries.map(code => `<option value="${E(code)}" ${state.demoCountry === code ? 'selected' : ''}>${E(countryName(code))}</option>`).join('')}</select></div>
      ${rows.length ? `<p class="detail-subtitle">Age · Sum of reported demographic cells</p><div class="demographic-bars">${bars(byAge)}</div><div class="demo-header">Gender</div><div class="demographic-bars gender-bars">${bars(byGender, value => ({ male: 'Male', female: 'Female', unknown: 'Unknown' })[value])}</div><div class="demo-header">Location<button id="export-demographics" class="quiet-button">Export details</button></div><div class="demographic-bars">${bars(demo.countries.slice(0, 8), countryName)}</div><details><summary class="small muted">Full location, age & gender table (${fmt(rows.length)} cells)</summary><table class="demographic-table"><thead><tr><th>Location</th><th>Age</th><th>Gender</th><th>Reach</th></tr></thead><tbody>${rows.map(row => `<tr><td>${E(countryName(row.country))}</td><td>${E(row.age)}</td><td>${E(row.gender)}</td><td>${fmt(row.reach)}</td></tr>`).join('')}</tbody></table></details><p class="chart-note">Missing demographic cells remain unavailable. Reported cells can differ from the overall reach estimate.</p>` : '<p class="demo-empty">No demographic breakdown was returned for this region. This does not mean the ad reached nobody.</p>'}
    </section><section class="detail-block"><h3>Advertiser’s targeting settings</h3><div class="audience-settings"><div class="setting"><span>Age range</span><strong>${E(ad.target_ages?.length ? ad.target_ages.join('–') + (ad.target_ages.at(-1) === '65' ? '+' : '') : 'Not returned')}</strong></div><div class="setting"><span>Gender</span><strong>${E(ad.target_gender ?? 'Not returned')}</strong></div><div class="setting full"><span>Locations</span><strong>${E(targeting || 'Not returned')}</strong></div></div><p class="chart-note">Targeting settings describe who was eligible. Delivery describes who Meta reports reached.</p></section><section class="detail-block"><h3>Your research notes</h3><textarea id="research-note" class="notes-input" placeholder="Hook, offer, proof, price, next action…">${E(state.notes[ad.id] ?? '')}</textarea></section>`;
  renderCreativePreview(ad);
  $('ad-detail').scrollTop = previousScroll;
  $('bookmark').addEventListener('click', () => { state.saved.has(ad.id) ? state.saved.delete(ad.id) : state.saved.add(ad.id); store(KEYS.saved, [...state.saved]); renderResults(); });
  $('edit-channels').addEventListener('click', () => openProfile(ad));
  document.querySelectorAll('[data-region]').forEach(button => button.addEventListener('click', () => { state.region = button.dataset.region; state.demoCountry = 'ALL'; renderDetail(); }));
  $('demo-country')?.addEventListener('change', event => { state.demoCountry = event.target.value; renderDetail(); });
  $('research-note').addEventListener('input', event => { state.notes[ad.id] = event.target.value; store(KEYS.notes, state.notes); scheduleHistoryUpdate(); });
  $('research-note').addEventListener('blur', () => renderDetail());
  $('export-demographics')?.addEventListener('click', () => downloadCSV(rows.map(row => ({ ad_id: ad.id, region: state.region, ...row })), ['ad_id', 'region', 'country', 'age', 'gender', 'reach'], `demographics-${ad.id}.csv`));
}

function queueVisibleProfiles(visible = sortedAds().slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE), { refresh = false } = {}) {
  if (state.replay && !refresh) return;
  const visibleIds = new Set(visible.map(ad => String(ad.page_id ?? '')));
  // Drop waiting work from the previous page. At most two active lookups may finish.
  state.profileQueue = state.profileQueue.filter(job => {
    if (visibleIds.has(job.id)) return true;
    state.loadingProfiles.delete(job.id); return false;
  });
  for (const ad of visible) {
    const id = String(ad.page_id ?? '');
    if (!/^\d+$/.test(id) || state.loadingProfiles.has(id) || (!refresh && state.attemptedProfiles.has(id))) continue;
    const profile = state.profiles[id];
    if (!refresh && profile && Date.now() - Date.parse(profile.observedAt) < 900_000) continue;
    state.loadingProfiles.add(id); state.profileQueue.push({ id, refresh });
  }
  drainProfiles();
}
function drainProfiles() {
  while (state.profilesInFlight < 2 && state.profileQueue.length) {
    const { id, refresh } = state.profileQueue.shift(); state.profilesInFlight++;
    const generation = state.profileGeneration;
    const manual = state.manual[id];
    api('/api/advertiser', { pageId: id, instagramUsername: manual?.username, ownInstagramId: load(KEYS.ownIG, ''), refresh })
      .then(profile => { if (generation === state.profileGeneration) { state.profiles[id] = profile; store(KEYS.profiles, state.profiles); } })
      .catch(error => { if (generation === state.profileGeneration) state.profiles[id] = { pageId: id, observedAt: new Date().toISOString(), channels: ['FACEBOOK', 'INSTAGRAM'].map(platform => ({ platform, followers: null, status: 'unavailable', reason: error.message })) }; })
      .finally(() => { state.profilesInFlight--; if (generation === state.profileGeneration) { state.loadingProfiles.delete(id); state.attemptedProfiles.add(id); renderResults(); } drainProfiles(); });
  }
}
function openProfile(ad) {
  const manual = state.manual[ad.page_id] ?? {}, profile = state.profiles[ad.page_id];
  $('profile-page-id').value = ad.page_id;
  $('profile-facebook').value = manual.facebookUsername ?? profile?.channels?.find(channel => channel.platform === 'FACEBOOK')?.username ?? '';
  $('profile-instagram').value = manual.username ?? profile?.channels?.find(channel => channel.platform === 'INSTAGRAM')?.username ?? '';
  $('profile-facebook-count').value = manual.facebook ?? '';
  $('profile-instagram-count').value = manual.instagram ?? '';
  $('profile-source').value = manual.source ?? libraryURL(ad);
  $('profile-dialog').showModal();
}
$('profile-form').addEventListener('submit', event => {
  event.preventDefault(); const id = $('profile-page-id').value;
  const username = $('profile-instagram').value.trim().replace(/^@/, '');
  const facebookUsername = $('profile-facebook').value.trim().replace(/^@/, '');
  if (username && !/^[a-zA-Z0-9._]{1,30}$/.test(username)) return toast('Enter a valid Instagram handle.');
  if (facebookUsername && !/^[a-zA-Z0-9.]{1,100}$/.test(facebookUsername)) return toast('Enter a Facebook Page handle using letters, numbers and dots.');
  state.manual[id] = { username, facebookUsername, facebook: numberOrNull($('profile-facebook-count').value), instagram: numberOrNull($('profile-instagram-count').value), source: $('profile-source').value, observedAt: new Date().toISOString() };
  store(KEYS.manual, state.manual); $('profile-dialog').close(); renderResults(); toast('Advertiser observations saved.');
});
$('lookup-instagram').addEventListener('click', async () => {
  const button = $('lookup-instagram'); button.disabled = true;
  try {
    const id = $('profile-page-id').value;
    state.profiles[id] = await api('/api/advertiser', { pageId: id, instagramUsername: $('profile-instagram').value.trim().replace(/^@/, ''), ownInstagramId: load(KEYS.ownIG, ''), refresh: true });
    store(KEYS.profiles, state.profiles); renderResults(); toast('Profile lookup finished. API permissions determine which counts are returned.');
  } catch (error) { toast(error.message); } finally { button.disabled = false; }
});

function download(data, type, name) { const url = URL.createObjectURL(new Blob([data], { type })), link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function downloadCSV(rows, columns, name) {
  const cell = value => { let text = value == null ? '' : Array.isArray(value) ? value.join(' | ') : String(value); if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"', '""')}"`; };
  download([columns, ...rows.map(row => columns.map(column => row[column]))].map(row => row.map(cell).join(',')).join('\n'), 'text/csv;charset=utf-8', name);
}
$('export-csv').addEventListener('click', () => {
  if (!state.result) return;
  if (state.tab === 'advertisers') {
    const rows = advertiserSummary(sortedAds(), $('advertiser-sort').value).map(group => ({ advertiser: group.name, page_id: group.id,
      total_ads: group.ads.length, impressions_lower: group.impressions.reported ? group.impressions.lower : null,
      impressions_upper: group.impressions.reported ? group.impressions.upper : null, ads_with_impressions: group.impressions.reported,
      latest_ad_start: group.latestStart == null ? null : new Date(group.latestStart).toISOString(),
      facebook_url: /^\d+$/.test(group.id) ? `https://www.facebook.com/${group.id}` : '', observed_at: state.result.captured_at }));
    return downloadCSV(rows, ['advertiser', 'page_id', 'total_ads', 'impressions_lower', 'impressions_upper', 'ads_with_impressions', 'latest_ad_start', 'facebook_url', 'observed_at'], 'omnibuz-meta-advertisers.csv');
  }
  const rows = sortedAds().map(ad => ({ ad_id: ad.id, advertiser: ad.page_name, page_id: ad.page_id,
    matched_keywords: ad.matched_queries, platforms: ad.publisher_platforms,
    followers_by_channel: JSON.stringify(channelFollowers(ad, profileFor(ad))),
    eu_reach: readReach(ad).eu, uk_reach: readReach(ad).uk, delivery_start: ad.ad_delivery_start_time,
    headline: ad.ad_creative_link_titles, creative_text: ad.ad_creative_bodies, source_url: libraryURL(ad), observed_at: state.result.captured_at,
    notes: state.notes[ad.id] ?? '' }));
  downloadCSV(rows, ['ad_id', 'advertiser', 'page_id', 'matched_keywords', 'platforms', 'followers_by_channel', 'eu_reach', 'uk_reach', 'delivery_start', 'headline', 'creative_text', 'source_url', 'observed_at', 'notes'], 'omnibuz-meta-ads.csv');
});
$('export-json').addEventListener('click', () => { if (state.result) download(JSON.stringify({ ...state.result, advertiser_profiles: state.profiles, manual_observations: state.manual, research_notes: state.notes }, null, 2), 'application/json', 'omnibuz-meta-research.json'); });
$('comparison-export').addEventListener('click', () => { if (state.result) downloadCSV(keywordComparison(state.result.ads, state.result.keywords), ['keyword', 'ads', 'advertisers', 'euWithData', 'ukWithData', 'euMedian', 'ukMedian', 'euMaximum', 'ukMaximum'], 'keyword-comparison.csv'); });

let historyWrites = Promise.resolve(), historyTimer, historyErrorShown = false;
function archiveError(error) {
  if (document.visibilityState === 'hidden') return;
  if (!historyErrorShown) { historyErrorShown = true; toast(`History could not be saved: ${error.message}. Export JSON to keep this search.`); }
}
function queueArchive(action) {
  historyWrites = historyWrites.catch(() => {}).then(action);
  historyWrites.catch(archiveError);
  return historyWrites;
}
function currentBundle(result = state.result) {
  return historyBundle(result, { profiles: state.profiles, manual: state.manual, notes: state.notes, saved: state.saved,
    view: result === state.result ? { selected: state.selected, page: state.page, tab: state.tab, region: state.region,
      demoCountry: state.demoCountry, reachOnly: state.reachOnly, keyword: state.keyword, advertiser: state.advertiser,
      advertiserPage: state.advertiserPage, advertiserSort: $('advertiser-sort').value, filter: $('result-filter').value, platform: $('platform-filter').value, sort: $('sort').value } : {} });
}
function saveHistory(result, status) {
  const bundle = currentBundle(result);
  if (status) bundle.historyStatus = status;
  store('omnibuz:meta:last-search', result.runId);
  return queueArchive(() => saveSearch(bundle));
}
function scheduleHistoryUpdate() {
  clearTimeout(historyTimer);
  if (state.result && !(state.controller && state.result.historyStatus === 'running')) historyTimer = setTimeout(() => { void saveHistory(state.result); }, 800);
}
async function flushHistory() {
  clearTimeout(historyTimer);
  if (state.result) await saveHistory(state.result);
  await historyWrites;
}
$('history-button').addEventListener('click', async () => {
  try { await flushHistory(); } catch { /* The History page reports storage errors too. */ }
  location.assign('/history');
});
$('new-search-button').addEventListener('click', async event => {
  event.currentTarget.disabled = true;
  const finished = state.searchFinished;
  state.controller?.abort();
  if (finished) await finished;
  try { await flushHistory(); } catch { /* Existing storage errors are already shown. */ }
  location.assign('/?new=1');
});
window.addEventListener('pagehide', () => { clearTimeout(historyTimer); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && state.result) { clearTimeout(historyTimer); void saveHistory(state.result); } });
function restoreSearch(record) {
  state.replay = true;
  state.profiles = record.advertiser_profiles ?? {}; state.manual = record.manual_observations ?? {}; state.notes = record.research_notes ?? {};
  for (const ad of record.ads ?? []) state.saved.delete(ad.id);
  for (const id of record.shortlisted_ads ?? []) state.saved.add(id);
  const query = record.query ?? {};
  state.countries = new Set(query.countries ?? (record.selectedCountries?.length ? record.selectedCountries.map(market => market.code ?? market) : record.countries ?? [...state.countries]));
  $('keywords').value = record.keywords?.join('\n') ?? ''; keywordCount(); renderMarkets();
  $('status').value = query.status ?? record.active_status_filter ?? 'ACTIVE';
  $('lookback').value = query.dateStart && query.dateEnd ? 'custom' : String(query.lookbackDays ?? 90);
  $('date-start').value = query.dateStart ?? ''; $('date-end').value = query.dateEnd ?? '';
  updateDateRange();
  acceptResult(record, { refreshFollowers: false });
  const view = record.view ?? {};
  $('result-filter').value = view.filter ?? ''; $('sort').value = view.sort ?? 'eu';
  $('platform-filter').value = view.platform ?? 'all';
  state.reachOnly = view.reachOnly ?? false; state.keyword = view.keyword ?? ''; state.advertiser = view.advertiser ?? '';
  state.advertiserPage = view.advertiserPage ?? 0; $('advertiser-sort').value = view.advertiserSort ?? 'impressions';
  state.page = view.page ?? 0; state.selected = view.selected ?? state.selected; state.tab = view.tab ?? 'all';
  state.region = view.region ?? 'EU'; state.demoCountry = view.demoCountry ?? 'ALL';
  renderResults(); store('omnibuz:meta:last-search', record.runId);
  if (record.failure) showError(record.failure);
}
$('import-button').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  try {
    if (file.size > 15_000_000) throw new Error('Choose a JSON snapshot smaller than 15 MB.');
    const imported = JSON.parse(await file.text()), ads = imported.ads ?? imported.data;
    if (!Array.isArray(ads) || ads.length > 5000 || ads.some(ad => !ad.id)) throw new Error('Choose a Meta API response or research snapshot containing ad IDs.');
    const keywords = imported.keywords ?? [...new Set(ads.flatMap(ad => ad.matched_queries ?? []))];
    const result = { ...imported, runId: imported.runId ?? crypto.randomUUID(), ads: ads.map(ad => ({ ...ad, matched_queries: ad.matched_queries ?? ['Imported snapshot'] })), keywords: keywords.length ? keywords : ['Imported snapshot'], captured_at: imported.captured_at ?? new Date(file.lastModified).toISOString(), imported: true };
    if (imported.advertiser_profiles) { state.profiles = { ...state.profiles, ...imported.advertiser_profiles }; store(KEYS.profiles, state.profiles); }
    if (imported.manual_observations) { state.manual = { ...state.manual, ...imported.manual_observations }; store(KEYS.manual, state.manual); }
    if (imported.research_notes) { state.notes = { ...state.notes, ...imported.research_notes }; store(KEYS.notes, state.notes); }
    acceptResult(result); saveHistory(result); toast('Snapshot imported.');
  } catch (error) { showError(error.message); }
  finally { event.target.value = ''; }
});
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => $(button.dataset.close).close()));
document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('click', event => { if (event.target !== dialog) return; const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); }));
function synchronizeConnection(forceRefresh = false) {
  if (state.config?.sharedConnectionMode) { void refreshSharedStatus().catch(() => {}); return; }
  const connection = load(KEYS.connection, null);
  const tokenSource = load(KEYS.tokenSource, 'server');
  const changed = JSON.stringify(connection) !== JSON.stringify(state.connection) || tokenSource !== state.tokenSource;
  if (!changed && !forceRefresh) return;
  state.connection = connection;
  state.tokenSource = tokenSource;
  resetProfiles();
  connectionUI();
  $('connection-test-result').hidden = true;
  if (state.result) renderResults({ refreshFollowers: true });
}
window.addEventListener('storage', event => {
  if (event.storageArea === localStorage && [null, KEYS.connection, KEYS.tokenSource, KEYS.ownIG, 'omnibuz:meta:shared-version'].includes(event.key)) {
    synchronizeConnection(event.key === KEYS.ownIG);
  }
});
window.addEventListener('focus', () => synchronizeConnection());
async function tryRenewSharedConnection() {
  const connection = state.config?.connection;
  if (!state.config?.sharedConnectionMode || !state.config.storageReady || !connection?.expiresAt || document.hidden ||
      connection.expiresAt > Date.now() + 7 * 86400000 || Date.now() - lastAutoRenewAttempt < 86400000) return;
  lastAutoRenewAttempt = Date.now();
  try {
    const fb = await facebookSDK();
    const auth = await new Promise(resolve => { const timer = setTimeout(() => resolve(null), 7000); fb.getLoginStatus(response => { clearTimeout(timer); resolve(response.authResponse ?? null); }, true); });
    if (auth?.accessToken) await saveConnection(auth.accessToken, auth.expiresIn, auth.userID, 'facebook', true);
  } catch { /* A fresh Facebook login may be required; never hide the reconnect state. */ }
}
setInterval(() => {
  if (!document.hidden && state.config?.sharedConnectionMode) void refreshSharedStatus().then(tryRenewSharedConnection).catch(() => {});
}, 60000);


try {
  const response = await fetch('/api/config'); if (!response.ok) throw new Error('The research server did not return its configuration.');
  state.config = await response.json();
  if (state.config.sharedConnectionMode) { state.connection = null; state.tokenSource = 'server'; localStorage.removeItem(KEYS.connection); store(KEYS.tokenSource, 'server'); }
  if (!state.config.serverTokenAvailable && state.tokenSource === 'server' && state.connection?.accessToken) state.tokenSource = 'browser';
  state.countries = new Set(state.config.checkoutMarkets.map(market => market.code));
  $('market-source').textContent = `${state.config.checkoutMarkets.length} checkout markets · ${state.config.currencies.join(', ')} · Pricing ${state.config.pricingVersion}`;
  $('app-id').textContent = state.config.appId; $('app-origin').textContent = location.origin;
  $('facebook-settings').href = `https://developers.facebook.com/apps/${state.config.appId}/fb-login/settings/`;
  renderMarkets(); connectionUI(); keywordCount();
  try {
    await migrateLegacyHistory();
    const params = new URLSearchParams(location.search), requested = params.get('search');
    if (params.has('new')) { $('keywords').value = ''; keywordCount(); $('keywords').focus(); }
    const recent = params.has('new') ? null : requested || load('omnibuz:meta:last-search', null) || (await listSearches())[0]?.runId;
    if (recent) {
      const record = await getSearch(recent);
      if (record) restoreSearch(record);
      else if (requested) showError('This saved search was not found in this browser.');
    }
  } catch (error) { archiveError(error); }

} catch (error) { showError(error.message); $('search-button').disabled = true; }
