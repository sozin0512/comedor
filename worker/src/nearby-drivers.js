/** Conductores en línea para el mapa. Sin teléfono ni token. */

const MAX_AGE_MS = 3 * 60 * 1000;

export function normalizeVehicleType(raw) {
    const t = String(raw || '').toLowerCase().trim();
    if (!t) return 'auto';
    if (t.includes('moto')) return 'moto';
    if (t.includes('camion') || t === 'truck') return 'camion';
    if (t.includes('paila') || t.includes('pickup')) return 'paila';
    if (t.includes('grua') || t.includes('grúa') || t.includes('tow')) return 'grua';
    if (t.includes('taxi')) return 'taxi';
    if (t === 'car' || t === 'carro' || t === 'auto') return 'auto';
    return t;
}

/** null si no hay un punto real. Number(null) es 0 y no cuenta. */
export function coordsFromBody(body = {}) {
    if (body.lat == null || body.lng == null || body.lat === '' || body.lng === '') return null;
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) return null;
    return { lat, lng };
}

export function nearbyDriverFromRow(row, now = Date.now(), maxAgeMs = MAX_AGE_MS) {
    if (!row || String(row.role || '') !== 'driver') return null;
    if (Number(row.online) !== 1) return null;
    if (Number(row.restricted) === 1) return null;
    if (String(row.approval_status || '') !== 'approved') return null;
    const lat = Number(row.lat);
    const lng = Number(row.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) return null;
    const at = Number(row.loc_updated_at) || 0;
    if (!at || now - at > maxAgeMs) return null;
    const name = String(row.display_name || '').trim();
    return {
        uid: row.uid,
        name,
        vehicleType: normalizeVehicleType(row.vehicle_type),
        lat,
        lng,
        zoneId: row.zone_id || '',
        cityId: row.city_id || '',
        approvalStatus: 'approved',
        online: true,
        updatedAt: at,
        serviceZoneId: row.zone_id || '',
    };
}

export function dedupeNearby(rows, now, maxAgeMs) {
    const byUid = new Map();
    for (const row of rows || []) {
        const driver = nearbyDriverFromRow(row, now, maxAgeMs);
        if (!driver) continue;
        const prev = byUid.get(driver.uid);
        if (!prev || driver.updatedAt > prev.updatedAt) byUid.set(driver.uid, driver);
    }
    return [...byUid.values()];
}
