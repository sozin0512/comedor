-- Verificaciones de supervisor fuera de Firestore.
-- Misma base honduraite-push. NO aplicar en remoto hasta que Josué lo apruebe:
--   npx wrangler d1 migrations apply honduraite-push --remote

CREATE TABLE IF NOT EXISTS verifications (
  uid TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  approval_status TEXT NOT NULL DEFAULT 'pending',
  payload TEXT NOT NULL,
  reviewer_uid TEXT NOT NULL DEFAULT '',
  reviewer_note TEXT NOT NULL DEFAULT '',
  reviewed_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verifications_status ON verifications (approval_status, updated_at);

-- Quién puede aprobar. No se lee el documento roles de Firestore.
-- Josué: el mismo uid de storage.rules y el correo de APP_CONFIG.adminEmails.
-- sozajob146@gmail.com y soportehonduraite01@gmail.com son supervisores en
-- firestore.rules, pero su uid no está en el repo: se agregan aquí cuando se conozca.
-- Mientras tanto, un ID token con claim role=supervisor también entra (no es Firestore).
CREATE TABLE IF NOT EXISTS staff_allow (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'supervisor',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO staff_allow (uid, email, role, note, created_at) VALUES (
  'GOsIqh5xgoSsx8lRC0ZXxLYVUEm2',
  'josuesoza0513@gmail.com',
  'admin',
  'Josue. Admin supremo: storage.rules y APP_CONFIG.adminEmails.',
  CAST(strftime('%s','now') AS INTEGER) * 1000
);
