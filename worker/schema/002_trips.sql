-- Viaje en curso fuera de Firestore (fase 3a).
-- Misma base D1 honduraite-push (id 2fa633b4-2698-4d5e-926b-ce134d853b37):
-- ya existe, y un viaje no choca con push_devices ni alert_outbox.
-- NO aplicar en remoto hasta que Josué lo apruebe:
--   npx wrangler d1 migrations apply honduraite-push --remote

CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  client_id TEXT NOT NULL,
  driver_id TEXT NOT NULL DEFAULT '',
  zone_id TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trips_status_created ON trips (status, created_at);
CREATE INDEX IF NOT EXISTS idx_trips_client ON trips (client_id, status);
CREATE INDEX IF NOT EXISTS idx_trips_driver ON trips (driver_id, status);
