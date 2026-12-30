-- Tarifas de pasajeros (fixedFares) fuera de Firestore.
-- Misma base honduraite-push. El Worker también crea la tabla si falta.
-- Aplicar (cuando Josué lo apruebe):
--   npx wrangler d1 migrations apply honduraite-push --remote

CREATE TABLE IF NOT EXISTS fixed_fares (
  id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_by_email TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
