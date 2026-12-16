-- Quién recibió cada aviso. Se borra lo de más de 14 días en el cron.
-- Aplicar ANTES de desplegar el Worker:
--   npx wrangler d1 migrations apply honduraite-push --remote

CREATE TABLE IF NOT EXISTS alert_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  uid TEXT NOT NULL DEFAULT '',
  token_suffix TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alert_log_ref ON alert_log (kind, ref_id, created_at);
CREATE INDEX IF NOT EXISTS idx_alert_log_created ON alert_log (created_at);
