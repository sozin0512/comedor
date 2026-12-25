/**
 * Oferta de categorías en una ciudad. Cuenta conductores aprobados
 * aunque estén fuera de línea: el aviso les llega igual.
 */

const CAR_TYPES = new Set(['auto', 'vip', 'taxi_vip', 'carro']);
const MOTO_TYPES = new Set(['moto', 'motocicleta']);
const CATEGORIES = new Set(['confort', 'familiar', 'vip']);

function typesOf(row) {
    const types = new Set();
    const add = (value) => {
        const t = String(value || '').trim().toLowerCase();
        if (t) types.add(t);
    };
    add(row?.vehicle_type);
    String(row?.vehicle_types || '').split(',').forEach(add);
    return types;
}

function isCar(types) {
    for (const t of types) if (CAR_TYPES.has(t)) return true;
    return false;
}

function isMoto(types) {
    for (const t of types) if (MOTO_TYPES.has(t)) return true;
    return false;
}

export function countRideSupply(rows) {
    const byUid = new Map();
    for (const row of rows || []) {
        if (!row?.uid) continue;
        const prev = byUid.get(row.uid);
        if (!prev) {
            byUid.set(row.uid, row);
            continue;
        }
        const prevCat = String(prev.suggested_category || '');
        const nextCat = String(row.suggested_category || '');
        if (!prevCat && nextCat) byUid.set(row.uid, row);
    }
    const counts = { moto: 0, car: 0, confort: 0, familiar: 0, vip: 0 };
    let categorizedCarDrivers = 0;
    for (const row of byUid.values()) {
        const types = typesOf(row);
        if (isMoto(types)) counts.moto += 1;
        if (!isCar(types)) continue;
        counts.car += 1;
        const cat = String(row.suggested_category || '').trim().toLowerCase();
        if (CATEGORIES.has(cat)) {
            counts[cat] += 1;
            categorizedCarDrivers += 1;
        } else if (cat) {
            categorizedCarDrivers += 1;
        }
    }
    const total = byUid.size;
    return {
        known: total > 0,
        total,
        counts,
        categorizedCarDrivers,
    };
}

export function supplyFromRows(rows, zoneId) {
    const zone = String(zoneId || '').trim().toLowerCase();
    const matched = (rows || []).filter((row) => {
        if (String(row.role || '') !== 'driver') return false;
        if (Number(row.restricted) === 1) return false;
        const status = String(row.approval_status || '').toLowerCase();
        if (status && status !== 'approved') return false;
        const city = String(row.city_id || '').toLowerCase();
        const z = String(row.zone_id || '').toLowerCase();
        return !!zone && (z === zone || city === zone);
    });
    return countRideSupply(matched);
}
