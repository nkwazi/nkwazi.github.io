import { HttpError, json, readJson } from '../../core/http';
import type { Env, ToolModule } from '../../core/types';

const TEXT = ['txn_type', 'merchant', 'category', 'subcategory', 'scope', 'member', 'account',
  'country', 'orig_currency', 'description_clean'] as const;
const FLAGS = ['is_travel', 'is_transfer', 'is_recurring'] as const;
const COLUMNS = ['date', 'amount', 'currency', 'amount_base', 'orig_amount', ...TEXT, ...FLAGS];
const MAX_ROWS = 50_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const num = (v: unknown) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const flag = (v: unknown) => (v === true || String(v).toLowerCase() === 'true' ? 1 : 0);

/** Keeps only the known columns, so nothing unexpected from a file is ever stored. */
export function cleanRow(row: unknown, line: number): unknown[] {
  const r = (row ?? {}) as Record<string, unknown>;
  const amount = num(r.amount);
  if (typeof r.date !== 'string' || !DATE.test(r.date) || amount === null) {
    throw new HttpError(400, `Row ${line} has no valid date or amount. Nothing was imported.`);
  }
  return [r.date, amount, String(r.currency ?? '').slice(0, 3), num(r.amount_base), num(r.orig_amount),
    ...TEXT.map((k) => String(r[k] ?? '').slice(0, 300)), ...FLAGS.map((k) => flag(r[k]))];
}

/**
 * mode "all" replaces everything (the Sheet sends its full history).
 * mode "range" replaces only the dates the file covers, so importing it twice adds nothing.
 */
async function importRows(env: Env, body: Record<string, unknown>) {
  if (!Array.isArray(body.rows) || !body.rows.length) throw new HttpError(400, 'There are no rows to import.');
  if (body.rows.length > MAX_ROWS) throw new HttpError(413, `Import at most ${MAX_ROWS} rows at a time.`);
  const rows = body.rows.map((r, i) => cleanRow(r, i + 1));
  const dates = rows.map((r) => r[0] as string).sort();
  const db = env.DB;
  const work = [body.mode === 'all'
    ? db.prepare('DELETE FROM finance_transactions')
    : db.prepare('DELETE FROM finance_transactions WHERE date BETWEEN ? AND ?').bind(dates[0], dates[dates.length - 1])];
  const insert = db.prepare(`INSERT INTO finance_transactions (${COLUMNS.join(', ')})
    SELECT ${COLUMNS.map((_, i) => `value ->> ${i}`).join(', ')} FROM json_each(?)`);
  for (let i = 0; i < rows.length; i += 1000) work.push(insert.bind(JSON.stringify(rows.slice(i, i + 1000))));

  const meta: Record<string, string> = { imported_at: new Date().toISOString() };
  if (typeof body.baseCurrency === 'string' && /^[A-Z]{3}$/.test(body.baseCurrency)) meta.base_currency = body.baseCurrency;
  if (typeof body.sheetUrl === 'string' && body.sheetUrl.startsWith('https://docs.google.com/')) meta.sheet_url = body.sheetUrl;
  for (const [k, v] of Object.entries(meta)) {
    work.push(db.prepare('INSERT OR REPLACE INTO finance_meta VALUES (?, ?)').bind(k, v));
  }
  await db.batch(work); // one transaction: a failed import leaves the old data in place
  return json({ imported: rows.length, from: dates[0], to: dates[dates.length - 1] });
}

export const finance: ToolModule = {
  id: 'finance',
  title: 'Finance',
  description: 'Personal and family spending from the finance sheet.',
  script: 'finance.js',
  page: (role) => `<h1>Finance</h1>
  <p id="status" class="muted" role="status">Loading…</p>
  <div class="row filters">
    <label>Period <select id="period"></select></label>
    <label>Scope <select id="scope"></select></label>
    <label>Member <select id="member"></select></label>
    <button id="download">Download CSV for AI</button>
  </div>
  <div id="report" hidden>
    <dl class="stats" id="stats"></dl>
    <section><h2>Spending by month</h2><div id="months"></div></section>
    <div class="split"><section><h2>By category</h2><div id="categories"></div></section>
    <section><h2>Top merchants</h2><div id="merchants"></div></section></div>
    <section><h2>Transactions</h2>
      <input id="search" type="search" placeholder="Search merchant, category or description" aria-label="Search transactions">
      <div class="scroll"><table><thead><tr><th>Date</th><th>Merchant</th><th>Category</th><th>Account</th><th class="num">Amount</th></tr></thead>
      <tbody id="rows"></tbody></table></div><p id="more" class="muted"></p></section>
  </div>
  ${role === 'admin' ? `<section id="admin"><h2>Add data</h2>
    <p class="muted">Upload the CSV from <em>Finance &gt; Export AI-ready CSV</em>, or connect the Sheet to send it here itself.
      A file replaces the dates it covers.</p>
    <p class="row"><label class="button">Upload CSV<input id="file" type="file" accept=".csv" hidden></label>
      <button id="key">Make a key for the Sheet</button></p>
    <p><output id="key-value"></output></p></section>` : ''}`,
  routes: [
    {
      method: 'GET', path: '/transactions', role: 'read',
      async handler({ env }) {
        const [rows, meta] = await env.DB.batch<Record<string, unknown>>([
          env.DB.prepare(`SELECT ${COLUMNS.join(', ')} FROM finance_transactions ORDER BY date DESC, id`),
          env.DB.prepare('SELECT key, value FROM finance_meta'),
        ]);
        // Rows go as arrays, which is about a third of the size of objects.
        return json({
          columns: COLUMNS, rows: rows!.results.map((r) => COLUMNS.map((c) => r[c])),
          meta: Object.fromEntries(meta!.results.map((r) => [r.key, r.value])),
        });
      },
    },
    {
      method: 'POST', path: '/import', role: 'admin', key: true,
      handler: async ({ env, req }) => importRows(env, await readJson(req, 30 * 1024 * 1024)),
    },
  ],
};
