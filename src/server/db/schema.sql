-- Dompet Saya schema (SQLite)
-- Money stored as INTEGER (IDR, no decimals).
-- Asset qty stored as TEXT (decimal string) to avoid float errors.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('bank','e_wallet','cash')),
  balance_idr INTEGER NOT NULL DEFAULT 0 CHECK (balance_idr >= 0),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('expense','income','transfer')),
  amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
  account_id INTEGER,
  to_account_id INTEGER,
  category TEXT NOT NULL DEFAULT 'Lainnya',
  note TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL,
  FOREIGN KEY (to_account_id) REFERENCES accounts(id) ON DELETE SET NULL,
  CHECK (
    (kind IN ('expense','income') AND account_id IS NOT NULL AND to_account_id IS NULL)
    OR (kind = 'transfer' AND account_id IS NOT NULL AND to_account_id IS NOT NULL AND account_id != to_account_id)
  )
);
CREATE INDEX IF NOT EXISTS idx_tx_occurred ON transactions(occurred_at);
CREATE INDEX IF NOT EXISTS idx_tx_kind ON transactions(kind);

CREATE TABLE IF NOT EXISTS finance_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  transaction_id INTEGER,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS finance_requests (
  request_key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  response_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS monthly_budgets (
  month TEXT NOT NULL,
  category TEXT NOT NULL COLLATE NOCASE,
  amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
  PRIMARY KEY (month, category)
);

CREATE TABLE IF NOT EXISTS recurring_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
  category TEXT NOT NULL,
  day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  next_date TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transaction_categories (
  kind TEXT NOT NULL CHECK (kind IN ('expense','income')),
  name TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(name)) BETWEEN 1 AND 60),
  PRIMARY KEY (kind, name)
);

CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('crypto','saham','reksadana')),
  symbol TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  qty TEXT NOT NULL DEFAULT '0',
  avg_buy_price_idr INTEGER NOT NULL DEFAULT 0 CHECK (avg_buy_price_idr >= 0),
  total_cost_idr INTEGER CHECK (total_cost_idr >= 0),
  -- Chain aset manual (cth. solana) untuk badge; kunci dedup by mint diisi
  -- otomatis dari posisi wallet yang qty-nya identik.
  chain TEXT,
  mint TEXT,
  -- 1 = aset manual sama dengan posisi wallet (chain + simbol/mint sama) →
  -- disembunyikan dari UI (tidak dihapus; kembali tampil bila wallet dihapus).
  superseded_by_wallet INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS investment_withdrawals (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  wallet_asset_key TEXT,
  asset_id INTEGER REFERENCES assets(id) ON DELETE RESTRICT,
  qty TEXT,
  cost_idr INTEGER CHECK (cost_idr >= 0),
  CHECK ((asset_id IS NULL AND qty IS NULL AND cost_idr IS NULL) OR (asset_id IS NOT NULL AND qty IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_investment_withdrawals_asset ON investment_withdrawals(asset_id);

-- Maps user-facing symbol -> provider-specific id (e.g. HYPE -> hyperliquid)
CREATE TABLE IF NOT EXISTS asset_map (
  symbol TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS price_cache (
  symbol TEXT PRIMARY KEY,
  price_idr INTEGER NOT NULL CHECK (price_idr >= 0),
  source TEXT NOT NULL DEFAULT 'manual',
  price_date TEXT,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS price_history (
  symbol TEXT NOT NULL,
  price_idr INTEGER NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (symbol, fetched_at)
);
CREATE INDEX IF NOT EXISTS idx_history_symbol_time ON price_history(symbol, fetched_at);

CREATE TABLE IF NOT EXISTS fx_cache (
  pair TEXT PRIMARY KEY,
  rate REAL NOT NULL CHECK (rate > 0),
  fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

-- Linked public wallets for LP auto-refresh (address only, never secrets).
CREATE TABLE IF NOT EXISTS wallet_links (
  chain TEXT NOT NULL,
  address TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (chain, address)
);

-- Wallet registry (read-only, address only). network_type auto-detected.
CREATE TABLE IF NOT EXISTS wallets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL UNIQUE,
  network_type TEXT NOT NULL CHECK (network_type IN ('solana','evm')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Normalized snapshot of every wallet position (tokens, LP, staking, defi).
CREATE TABLE IF NOT EXISTS wallet_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet_id INTEGER NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  chain_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('token','lp','staking','defi')),
  protocol TEXT NOT NULL DEFAULT '',
  symbol TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  amount TEXT NOT NULL DEFAULT '0',
  price_usd REAL,
  value_usd REAL,
  meta TEXT NOT NULL DEFAULT '{}',
  synced_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wallet_positions_wallet ON wallet_positions(wallet_id);
CREATE INDEX IF NOT EXISTS idx_wallet_positions_kind ON wallet_positions(kind);

-- Structured LP detail (no PnL columns by design).
CREATE TABLE IF NOT EXISTS lp_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet_id INTEGER NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  pool_address TEXT NOT NULL DEFAULT '',
  pair TEXT NOT NULL DEFAULT '',
  protocol TEXT NOT NULL DEFAULT '',
  chain_id TEXT NOT NULL DEFAULT '',
  position_value_usd REAL,
  unclaimed_fees_usd REAL,
  pool_tvl_usd REAL,
  in_range INTEGER,
  position_address TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (wallet_id, protocol, pool_address, position_address)
);
CREATE INDEX IF NOT EXISTS idx_lp_positions_wallet ON lp_positions(wallet_id);

CREATE TABLE IF NOT EXISTS meteora_dlmm_snapshots (
  wallet_id INTEGER PRIMARY KEY REFERENCES wallets(id) ON DELETE CASCADE,
  wallet_address TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  synced_at INTEGER,
  failed INTEGER NOT NULL DEFAULT 0,
  positions_json TEXT NOT NULL DEFAULT '[]'
);

-- Per-provider sync health. units_remaining tracks DeBank quota.
CREATE TABLE IF NOT EXISTS sync_status (
  provider TEXT NOT NULL,
  wallet_id INTEGER REFERENCES wallets(id) ON DELETE CASCADE,
  last_success_at TEXT,
  last_error TEXT,
  units_remaining INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (provider, wallet_id)
);

-- Real DeBank unit measurements per EVM cycle (never guessed).
CREATE TABLE IF NOT EXISTS debank_meter (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  measured_at TEXT NOT NULL DEFAULT (datetime('now')),
  units_before INTEGER,
  units_after INTEGER,
  units_used INTEGER,
  calls_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_debank_meter_time ON debank_meter(measured_at);

-- User-filled buy prices for wallet tokens (read-only positions).
-- P/L for wallet tokens is shown ONLY when a row exists here; otherwise "-".
CREATE TABLE IF NOT EXISTS cost_basis (
  symbol TEXT PRIMARY KEY,
  buy_price_idr INTEGER NOT NULL CHECK (buy_price_idr >= 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Daily wealth snapshots for the net-worth / investment trendline.
-- One row per day (snapshot harian; direkam scheduler + saat boot bila belum ada).
CREATE TABLE IF NOT EXISTS wealth_history (
  day TEXT PRIMARY KEY,
  total_wealth_idr INTEGER NOT NULL DEFAULT 0,
  invest_value_idr INTEGER NOT NULL DEFAULT 0,
  cash_idr INTEGER NOT NULL DEFAULT 0,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Token icon cache (mint/contract -> logo URL, resolved server-side).
-- icon = '' berarti belum ketemu (dingin 1 hari sebelum dicoba lagi).
CREATE TABLE IF NOT EXISTS token_icons (
  mint TEXT PRIMARY KEY,
  icon TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS kpr_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  profile_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transaction_admin_fees (
  parent_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  expense_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
  CHECK (parent_id != expense_id)
);
CREATE TABLE IF NOT EXISTS transaction_fee_routes (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  destination_bank TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS lp_alert_rules (
  scope TEXT PRIMARY KEY,
  settings TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lp_alert_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lp_push_devices (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL UNIQUE,
  keys TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lp_alert_events (
  id INTEGER PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  href TEXT NOT NULL,
  occurred INTEGER NOT NULL,
  observed INTEGER NOT NULL,
  queued INTEGER NOT NULL,
  read_at INTEGER
);
CREATE TABLE IF NOT EXISTS lp_push_outbox (
  event_id INTEGER NOT NULL REFERENCES lp_alert_events(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES lp_push_devices(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  scheduled INTEGER NOT NULL,
  submitted INTEGER,
  finished INTEGER,
  http_status INTEGER,
  private INTEGER NOT NULL,
  PRIMARY KEY (event_id, device_id)
);
CREATE INDEX IF NOT EXISTS lp_push_due ON lp_push_outbox(status, scheduled);
