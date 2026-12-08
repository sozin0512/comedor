-- Directorio de avisos push. No lee Firestore.
-- Crear: npx wrangler d1 create honduraite-push
-- Aplicar: npx wrangler d1 migrations apply honduraite-push

CREATE TABLE IF NOT EXISTS push_devices (
  uid TEXT NOT NULL,
  token TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  online INTEGER NOT NULL DEFAULT 0,
  zone_id TEXT NOT NULL DEFAULT '',
  city_id TEXT NOT NULL DEFAULT '',
  vehicle_type TEXT NOT NULL DEFAULT '',
  vehicle_types TEXT NOT NULL DEFAULT '',
  service_types TEXT NOT NULL DEFAULT '',
  approval_status TEXT NOT NULL DEFAULT '',
  restricted INTEGER NOT NULL DEFAULT 0,
  lat REAL,
  lng REAL,
  loc_updated_at INTEGER NOT NULL DEFAULT 0,
  store_id TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, token)
);

CREATE INDEX IF NOT EXISTS idx_push_devices_updated ON push_devices (updated_at);
CREATE INDEX IF NOT EXISTS idx_push_devices_role_zone ON push_devices (role, zone_id);

-- Viajes y pedidos que hay que avisar. El cron reintenta los que no quedaron hechos.
CREATE TABLE IF NOT EXISTS alert_outbox (
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  claim_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (kind, ref_id)
);

CREATE INDEX IF NOT EXISTS idx_alert_outbox_pending ON alert_outbox (done, created_at);
