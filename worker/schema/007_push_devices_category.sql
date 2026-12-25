-- Categoría sugerida del carro (confort, familiar, vip) para contar la oferta
-- aunque el conductor no esté en línea. Aditiva: no borra filas.
-- Aplicar: npx wrangler d1 migrations apply honduraite-push --remote

ALTER TABLE push_devices ADD COLUMN suggested_category TEXT NOT NULL DEFAULT '';
