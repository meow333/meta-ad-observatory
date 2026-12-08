import { listSearches, migrateLegacyHistory } from '/history-store.mjs';
const $ = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const format = value => new Intl.NumberFormat('en').format(value ?? 0);
const status = row => row.status === 'running' ? 'partial' : row.status;
const labels = { complete: 'Complete', partial: 'Partial', cancelled: 'Stopped', failed: 'Failed', imported: 'Imported' };
let records = [], page = 0;
function render() {
  const query = $('history-filter').value.trim().toLowerCase(), selected = $('history-status').value;
  const rows = records.filter(row => (selected === 'all' || status(row) === selected) && [...row.keywords, ...row.countries].join(' ').toLowerCase().includes(query));
  if ($('history-sort').value === 'oldest') rows.reverse();
  page = Math.max(0, Math.min(page, Math.ceil(rows.length / 20) - 1));
  const visible = rows.slice(page * 20, (page + 1) * 20);
  $('history-count').textContent = `${format(rows.length)} ${rows.length === 1 ? 'search' : 'searches'}${rows.length !== records.length ? ` of ${format(records.length)}` : ''}`;
  $('history-body').innerHTML = visible.map(row => {
    const date = Number.isFinite(Date.parse(row.captured_at)) ? new Date(row.captured_at).toLocaleString() : 'Unknown date';
    const countries = row.countries.slice(0, 3).join(', ') + (row.countries.length > 3 ? ` +${row.countries.length - 3}` : '');
    return `<tr><td><strong>${escape(row.keywords.join(', ') || 'Imported search')}</strong><small>${escape(countries || 'Markets not recorded')}</small></td><td><time datetime="${escape(row.captured_at)}">${escape(date)}</time></td><td class="history-ad-count">${format(row.adCount)}</td><td><span class="history-badge ${escape(status(row))}">${escape(labels[status(row)] ?? 'Partial')}</span></td><td><a class="secondary-button" href="/?search=${encodeURIComponent(row.runId)}" aria-label="Open saved search for ${escape(row.keywords.join(', '))}">Open search <span aria-hidden="true">↗</span></a></td></tr>`;
  }).join('');
  $('history-empty').hidden = rows.length > 0;
  $('history-empty').querySelector('h2').textContent = records.length ? 'No matching searches.' : 'No searches here yet.';
  $('history-pagination').hidden = rows.length <= 20;
  $('history-page-label').textContent = `Page ${page + 1} of ${Math.max(1, Math.ceil(rows.length / 20))}`;
  $('history-previous').disabled = page === 0; $('history-next').disabled = (page + 1) * 20 >= rows.length;
}
async function refresh() {
  try { $('history-count').textContent = 'Opening saved searches…'; await migrateLegacyHistory(); $('history-count').textContent = 'Reading saved searches…'; records = await listSearches(); render(); }
  catch (error) { $('history-error').textContent = `History could not be opened: ${error.message}`; $('history-error').hidden = false; $('history-count').textContent = 'History unavailable'; }
}
['history-filter', 'history-status', 'history-sort'].forEach(id => $(id).addEventListener(id === 'history-filter' ? 'input' : 'change', () => { page = 0; render(); }));
$('history-previous').addEventListener('click', () => { page--; render(); });
$('history-next').addEventListener('click', () => { page++; render(); });
window.addEventListener('pageshow', refresh);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refresh(); });
await refresh();
