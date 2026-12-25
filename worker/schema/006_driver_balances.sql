-- Saldos de comisión de conductores. Idempotente: (kind, ref_id) no se cobra dos veces.
-- Aplicar antes de desplegar el Worker:
--   npx wrangler d1 migrations apply honduraite-push --remote

CREATE TABLE IF NOT EXISTS driver_balances (
  driver_id TEXT PRIMARY KEY,
  driver_name TEXT NOT NULL DEFAULT '',
  driver_phone TEXT NOT NULL DEFAULT '',
  total_commissions REAL NOT NULL DEFAULT 0,
  total_payments REAL NOT NULL DEFAULT 0,
  balance_owed REAL NOT NULL DEFAULT 0,
  trip_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS driver_balance_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  driver_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  amount REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_by_email TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (kind, ref_id)
);

CREATE INDEX IF NOT EXISTS idx_driver_balance_ledger_driver
  ON driver_balance_ledger (driver_id, created_at);
