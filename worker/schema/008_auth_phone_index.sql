-- Índice teléfono → correo para entrar y recuperar contraseña sin Cloud Functions.
-- Misma base honduraite-push. El Worker también crea las tablas si faltan.
-- Aplicar: npx wrangler d1 migrations apply honduraite-push --remote

CREATE TABLE IF NOT EXISTS auth_phone_index (
  phone_key TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  uid TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_phone_index_uid ON auth_phone_index (uid);

CREATE TABLE IF NOT EXISTS auth_phone_rate (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
