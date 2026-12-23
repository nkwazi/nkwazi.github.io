CREATE TABLE finance_transactions (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL,
  amount_base REAL,                      -- NULL when no exchange rate was available
  txn_type TEXT, merchant TEXT, category TEXT, subcategory TEXT, scope TEXT,
  member TEXT, account TEXT, country TEXT, orig_amount REAL, orig_currency TEXT,
  description_clean TEXT,
  is_travel INTEGER NOT NULL, is_transfer INTEGER NOT NULL, is_recurring INTEGER NOT NULL
);
CREATE INDEX finance_transactions_date ON finance_transactions(date);
CREATE TABLE finance_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
