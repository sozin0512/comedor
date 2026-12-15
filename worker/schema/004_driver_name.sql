-- Nombre visible del conductor en el mapa (la flota no pinta sin nombre).
-- NO aplicar en remoto hasta que Josué lo apruebe:
--   npx wrangler d1 migrations apply honduraite-push --remote

ALTER TABLE push_devices ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
