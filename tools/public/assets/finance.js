import { api, el, run } from './api.js';
import { parseCsv, toCsv } from './csv.js';

const $ = (id) => document.getElementById(id);
const SHOWN = 200;
let columns = [], all = [], base = '';

const money = (n, currency = base) => (currency
  ? new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(n)
  : n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** Income and spending in base currency. Refunds lower spending; transfers and unconverted rows don't count. */
export function summarize(rows) {
  const out = { income: 0, spent: 0, unconverted: 0, months: {}, categories: {}, merchants: {} };
  const add = (map, key, v) => { map[key] = (map[key] ?? 0) + v; };
  for (const t of rows) {
    if (t.is_transfer || t.category === 'Transfers') continue;
    if (t.amount_base === null) { out.unconverted++; continue; }
    if (t.category === 'Income') { out.income += t.amount_base; continue; }
    out.spent -= t.amount_base;
    add(out.months, t.date.slice(0, 7), -t.amount_base);
    add(out.categories, t.category || 'Uncategorized', -t.amount_base);
    add(out.merchants, t.merchant || '(none)', -t.amount_base);
  }
  return out;
}

/** One measure in one color, so there is no legend. Each bar carries its own label and value. */
function bars(target, entries) {
  const max = Math.max(...entries.map(([, v]) => v), 0);
  target.replaceChildren(...entries.map(([label, value]) => {
    const fill = el('i');
    fill.style.width = `${max ? Math.max(0, value / max) * 100 : 0}%`;
    return el('div', { className: 'bar', title: `${label}: ${money(value)}` },
      el('span', {}, label), el('span', {}, fill), el('b', {}, money(value)));
  }));
}

function selected() {
  const [period, scope, member] = ['period', 'scope', 'member'].map((id) => $(id).value);
  return all.filter((t) => t.date.startsWith(period) && (!scope || t.scope === scope) && (!member || t.member === member));
}

const top = (map, n) => Object.entries(map).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n);

function draw() {
  const rows = selected();
  const s = summarize(rows);
  $('stats').replaceChildren(...[['Spent', s.spent], ['Income', s.income], ['Left over', s.income - s.spent]]
    .map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, money(v)))));
  bars($('months'), Object.entries(s.months).sort().slice(-24));
  bars($('categories'), top(s.categories, 12));
  bars($('merchants'), top(s.merchants, 12));
  $('status').dataset.note = s.unconverted ? ` Left out of the totals for lack of an exchange rate: ${s.unconverted}.` : '';
  $('status').textContent = $('status').dataset.base + $('status').dataset.note;
  drawTable(rows);
}

function drawTable(rows = selected()) {
  const q = $('search').value.trim().toLowerCase();
  const hits = q ? rows.filter((t) => `${t.merchant} ${t.category} ${t.subcategory} ${t.description_clean}`.toLowerCase().includes(q)) : rows;
  $('rows').replaceChildren(...hits.slice(0, SHOWN).map((t) => el('tr', {},
    el('td', { className: 'num' }, t.date),
    el('td', {}, t.merchant, el('small', {}, t.description_clean)),
    el('td', {}, t.category, el('small', {}, t.subcategory)),
    el('td', {}, t.account),
    el('td', { className: 'num' }, money(t.amount, t.currency)))));
  $('more').textContent = hits.length > SHOWN ? `Showing the latest ${SHOWN} of ${hits.length}. Search or pick a period to narrow it down.` : '';
}

function options(id, first, values) {
  const before = $(id).value;
  $(id).replaceChildren(el('option', { value: '' }, first), ...values.map((v) => el('option', { value: v }, v)));
  if (values.includes(before)) $(id).value = before;
}

const uniq = (key) => [...new Set(all.map(key))].filter(Boolean).sort();

async function load() {
  const data = await api('/api/m/finance/transactions');
  columns = data.columns;
  all = data.rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])));
  // Without a base currency from the Sheet, use the one whose amounts need no conversion.
  base = data.meta.base_currency ?? all.find((t) => t.amount === t.amount_base)?.currency ?? '';
  $('report').hidden = !all.length;
  $('download').hidden = !all.length;
  if (!all.length) { $('status').textContent = 'No transactions yet.'; return; }
  const years = uniq((t) => t.date.slice(0, 4)).reverse();
  const months = uniq((t) => t.date.slice(0, 7)).reverse();
  options('period', 'All time', [...years, ...months]);
  options('scope', 'Everything', uniq((t) => t.scope));
  options('member', 'Everyone', uniq((t) => t.member));
  $('status').dataset.base = `${all.length} transactions, updated ${new Date(data.meta.imported_at).toLocaleString()}.`;
  draw();
  if (data.meta.sheet_url) $('status').append(' ', el('a', { href: data.meta.sheet_url, rel: 'noreferrer' }, 'Open the Sheet'));
}

for (const id of ['period', 'scope', 'member']) $(id).addEventListener('change', draw);
$('search').addEventListener('input', () => drawTable());

$('download').addEventListener('click', () => {
  const csv = toCsv(columns, selected().map((t) => columns.map((c) => t[c])));
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  el('a', { href: url, download: `finance_${$('period').value || 'all'}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

$('file')?.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const r = await api('/api/m/finance/import', { mode: 'range', rows: parseCsv(await file.text()) });
    await load();
    $('status').textContent = `Imported ${r.imported} rows from ${r.from} to ${r.to}.${$('status').dataset.note ?? ''}`;
  } catch (err) { $('status').textContent = err.message; }
});

run($('key'), 'click', async () => {
  const { key } = await api('/api/m/finance/key', {});
  $('key-value').textContent = key;
  $('status').textContent = 'Copy the key below into Finance > Connect to website in the Sheet. It is shown once, and replaces any older key.';
});

load().catch((e) => { $('status').textContent = e.message; });
