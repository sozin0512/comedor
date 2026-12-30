import { cloneFixedFaresSeed } from './fixed-fares-seed.js';

const ROW_ID = 'main';
const RATE_IDS = ['auto', 'taxi', 'moto', 'delivery', 'economico', 'confort', 'familiar', 'vip'];

function fail(status, code, message) {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    return err;
}

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function validateRateRow(id, row) {
    if (!isPlainObject(row)) {
        throw fail(400, 'invalid', `Tarifa ${id} inválida.`);
    }
    const base = finiteNumber(row.base);
    const perKm = finiteNumber(row.perKm);
    if (base == null || base < 0 || perKm == null || perKm < 0) {
        throw fail(400, 'invalid', `Tarifa ${id}: base y perKm deben ser números ≥ 0.`);
    }
}

/**
 * Forma mínima de fixedFares. El admin manda el objeto ya normalizado.
 */
export function validateFixedFares(raw) {
    if (!isPlainObject(raw)) {
        throw fail(400, 'invalid', 'Falta la configuración de tarifas.');
    }
    if (!isPlainObject(raw.serviceRates)) {
        throw fail(400, 'invalid', 'Faltan las tarifas por servicio.');
    }
    const hasPassengerRate = RATE_IDS.some((id) => isPlainObject(raw.serviceRates[id]));
    if (!hasPassengerRate) {
        throw fail(400, 'invalid', 'Falta al menos una tarifa de pasajeros.');
    }
    RATE_IDS.forEach((id) => {
        if (raw.serviceRates[id] != null) validateRateRow(id, raw.serviceRates[id]);
    });
    if (raw.minFare != null) {
        const minFare = finiteNumber(raw.minFare);
        if (minFare == null || minFare < 0) {
            throw fail(400, 'invalid', 'El viaje mínimo no es válido.');
        }
    }
    if (raw.places != null && !Array.isArray(raw.places)) {
        throw fail(400, 'invalid', 'Los puntos fijos deben ser una lista.');
    }
    if (raw.routes != null && !Array.isArray(raw.routes)) {
        throw fail(400, 'invalid', 'Las rutas fijas deben ser una lista.');
    }
    if (raw.categoryUplifts != null && !isPlainObject(raw.categoryUplifts)) {
        throw fail(400, 'invalid', 'Los recargos de categoría no son válidos.');
    }
    return raw;
}

function parsePayload(row) {
    if (!row?.payload) return null;
    try {
        const data = JSON.parse(row.payload);
        return isPlainObject(data) ? data : null;
    } catch (_) {
        return null;
    }
}

export function createFixedFaresStore(d1, { now = () => Date.now() } = {}) {
    let schemaReady = false;

    async function ensureSchema() {
        if (!d1 || schemaReady) return;
        await d1.prepare(`CREATE TABLE IF NOT EXISTS fixed_fares (
          id TEXT PRIMARY KEY,
          payload TEXT NOT NULL,
          updated_by TEXT NOT NULL DEFAULT '',
          updated_by_email TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL
        )`).run();
        schemaReady = true;
    }

    async function readRow() {
        if (!d1) return null;
        await ensureSchema();
        return d1.prepare(
            'SELECT id, payload, updated_by, updated_by_email, updated_at FROM fixed_fares WHERE id = ?'
        ).bind(ROW_ID).first();
    }

    async function writeRow(config, actor, at) {
        await d1.prepare(
            `INSERT INTO fixed_fares (id, payload, updated_by, updated_by_email, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               payload = excluded.payload,
               updated_by = excluded.updated_by,
               updated_by_email = excluded.updated_by_email,
               updated_at = excluded.updated_at`
        ).bind(
            ROW_ID,
            JSON.stringify(config),
            String(actor?.uid || ''),
            String(actor?.email || ''),
            at
        ).run();
    }

    async function get() {
        const row = await readRow();
        const stored = parsePayload(row);
        if (stored) {
            return {
                fixedFares: stored,
                updatedAt: Number(row.updated_at) || 0,
                updatedBy: String(row.updated_by || ''),
                updatedByEmail: String(row.updated_by_email || ''),
                source: 'd1',
            };
        }
        const seed = cloneFixedFaresSeed();
        const at = now();
        if (d1) {
            try {
                await writeRow(seed, { uid: 'seed', email: '' }, at);
            } catch (err) {
                console.warn('[fixed-fares] seed', err?.message || err);
            }
        }
        return {
            fixedFares: seed,
            updatedAt: at,
            updatedBy: 'seed',
            updatedByEmail: '',
            source: 'seed',
        };
    }

    async function save(raw, actor) {
        if (!d1) throw fail(500, 'config', 'Falta la base D1 de tarifas.');
        const config = validateFixedFares(raw);
        await ensureSchema();
        const at = now();
        await writeRow(config, actor, at);
        return {
            fixedFares: config,
            updatedAt: at,
            updatedBy: String(actor?.uid || ''),
            updatedByEmail: String(actor?.email || ''),
            source: 'd1',
        };
    }

    return { ensureSchema, get, save };
}
