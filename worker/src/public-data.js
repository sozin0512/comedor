/**
 * Datos que todos los teléfonos leen igual, servidos desde el Worker con caché
 * (límite gratis de Firestore): una lectura de Firestore cada pocos minutos
 * sirve a todos los usuarios en vez de que cada teléfono baje la lista entera.
 */
import { FsTimestamp } from './firestore-rest.js';

const STRIP_KEYS = new Set(['fcmTokens', 'fcmToken', 'fcmTokenUpdatedAt', 'webPushSubscription']);

/** FsTimestamp → { __ts: ms } para que la app lo vuelva Timestamp. */
export function toWire(value) {
    if (value instanceof FsTimestamp) return { __ts: value.ms };
    if (Array.isArray(value)) return value.map(toWire);
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (STRIP_KEYS.has(k) || k.startsWith('fcmTokens.')) continue;
            out[k] = toWire(v);
        }
        return out;
    }
    return value;
}

export const PUBLIC_DATASETS = {
    /** Conductores registrados (users con role == driver). */
    'drivers-roster': {
        ttlS: 15 * 60,
        async load(fs, appId) {
            const rows = await fs.runQuery(`artifacts/${appId}/public/data`, {
                from: [{ collectionId: 'users' }],
                where: { fieldFilter: { field: { fieldPath: 'role' }, op: 'EQUAL', value: { stringValue: 'driver' } } },
            });
            return rows.map((r) => ({ id: r.id, data: toWire(r.data) }));
        },
    },
};
