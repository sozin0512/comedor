/**
 * Tokens FCM y lo mínimo para elegir a quién despertar.
 * Una fila por teléfono. El uid sale del ID token, no del cuerpo.
 */

import { coordsFromBody, dedupeNearby } from './nearby-drivers.js';

const TOKEN_MIN = 20;
const LIST_MAX = 2000;
const TOKEN_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;

export function clip(value, max = 80) {
    return String(value ?? '').trim().slice(0, max);
}

export function deviceFromBody(uid, body = {}, now = Date.now()) {
    const token = clip(body.token, 4096);
    if (token.length < TOKEN_MIN) {
        const err = new Error('Falta el token del teléfono.');
        err.status = 400;
        throw err;
    }
    const types = Array.isArray(body.vehicleTypes) ? body.vehicleTypes : String(body.vehicleTypes || '').split(',');
    const services = Array.isArray(body.serviceTypes) ? body.serviceTypes : String(body.serviceTypes || '').split(',');
    const coords = coordsFromBody(body);
    return {
        uid: clip(uid, 128),
        token,
        platform: clip(body.platform, 24),
        role: clip(body.role, 24).toLowerCase(),
        online: body.online === false || body.online === 0 ? 0 : (body.online ? 1 : 0),
        zone_id: clip(body.zoneId || body.zone_id, 64).toLowerCase(),
        city_id: clip(body.cityId || body.city_id, 64).toLowerCase(),
        vehicle_type: clip(body.vehicleType || body.vehicle_type, 32).toLowerCase(),
        vehicle_types: types.map((t) => clip(t, 32).toLowerCase()).filter(Boolean).slice(0, 8).join(','),
        service_types: services.map((t) => clip(t, 32).toLowerCase()).filter(Boolean).slice(0, 8).join(','),
        approval_status: clip(body.approvalStatus || body.approval_status, 24).toLowerCase(),
        restricted: body.accountRestricted === true || body.restricted === 1 ? 1 : 0,
        lat: coords ? coords.lat : null,
        lng: coords ? coords.lng : null,
        loc_updated_at: coords ? now : 0,
        has_loc: !!coords,
        display_name: clip(body.name || body.displayName || body.display_name, 80),
        suggested_category: clip(body.suggestedCategory || body.suggested_category, 24).toLowerCase(),
        store_id: clip(body.storeId || body.store_id, 128),
        updated_at: now,
    };
}

export function statusFromBody(body = {}, now = Date.now()) {
    const patch = { updated_at: now };
    if (body.online != null) patch.online = body.online === false || body.online === 0 ? 0 : 1;
    if (body.role) patch.role = clip(body.role, 24).toLowerCase();
    if (body.zoneId || body.zone_id) patch.zone_id = clip(body.zoneId || body.zone_id, 64).toLowerCase();
    if (body.cityId || body.city_id) patch.city_id = clip(body.cityId || body.city_id, 64).toLowerCase();
    if (body.vehicleType || body.vehicle_type) patch.vehicle_type = clip(body.vehicleType || body.vehicle_type, 32).toLowerCase();
    if (body.approvalStatus || body.approval_status) patch.approval_status = clip(body.approvalStatus || body.approval_status, 24).toLowerCase();
    if (body.accountRestricted != null) patch.restricted = body.accountRestricted ? 1 : 0;
    if (body.storeId || body.store_id) patch.store_id = clip(body.storeId || body.store_id, 128);
    if (body.name || body.displayName || body.display_name) {
        patch.display_name = clip(body.name || body.displayName || body.display_name, 80);
    }
    if (body.suggestedCategory != null || body.suggested_category != null) {
        patch.suggested_category = clip(body.suggestedCategory || body.suggested_category, 24).toLowerCase();
    }
    const coords = coordsFromBody(body);
    if (coords) {
        patch.lat = coords.lat;
        patch.lng = coords.lng;
        patch.loc_updated_at = now;
    }
    return patch;
}

/** Filas de D1 → la forma que ya usa pickRecipients: { uid, user, loc, tokens }. */
export function driversFromDeviceRows(rows, now = Date.now()) {
    const cutoff = now - TOKEN_MAX_AGE_MS;
    const byUid = new Map();
    for (const row of rows || []) {
        if (!row?.uid || !row.token) continue;
        if (row.updated_at && row.updated_at < cutoff) continue;
        let entry = byUid.get(row.uid);
        if (!entry) {
            const types = String(row.vehicle_types || '').split(',').filter(Boolean);
            if (row.vehicle_type && !types.includes(row.vehicle_type)) types.push(row.vehicle_type);
            entry = {
                uid: row.uid,
                tokens: [],
                user: {
                    role: row.role || '',
                    vehicleType: row.vehicle_type || '',
                    vehicles: types.map((type) => ({ type, approvalStatus: row.approval_status || '' })),
                    serviceZoneId: row.zone_id || '',
                    cityId: row.city_id || row.zone_id || '',
                    approvalStatus: row.approval_status || '',
                    accountRestricted: row.restricted === 1,
                    storeId: row.store_id || '',
                    serviceTypes: String(row.service_types || '').split(',').filter(Boolean),
                },
                loc: {
                    online: row.online === 1,
                    vehicleType: row.vehicle_type || '',
                    serviceZoneId: row.zone_id || '',
                    cityId: row.city_id || '',
                    lat: row.lat,
                    lng: row.lng,
                    updatedAt: row.loc_updated_at || row.updated_at || 0,
                    approvalStatus: row.approval_status || '',
                },
            };
            byUid.set(row.uid, entry);
        }
        if (!entry.tokens.includes(row.token)) entry.tokens.push(row.token);
    }
    return [...byUid.values()];
}

const DEVICE_COLS = [
    'uid', 'token', 'platform', 'role', 'online', 'zone_id', 'city_id', 'vehicle_type',
    'vehicle_types', 'service_types', 'approval_status', 'restricted', 'lat', 'lng',
    'loc_updated_at', 'display_name', 'suggested_category', 'store_id', 'updated_at',
];

export function createD1PushDb(d1) {
    return {
        async upsertDevice(row) {
            const placeholders = DEVICE_COLS.map(() => '?').join(', ');
            const updates = DEVICE_COLS.filter((c) => c !== 'uid' && c !== 'token')
                .filter((c) => row.has_loc || !['lat', 'lng', 'loc_updated_at'].includes(c))
                .map((c) => `${c}=excluded.${c}`).join(', ');
            await d1.prepare(
                `INSERT INTO push_devices (${DEVICE_COLS.join(', ')}) VALUES (${placeholders})
                 ON CONFLICT(uid, token) DO UPDATE SET ${updates}`
            ).bind(...DEVICE_COLS.map((c) => row[c] ?? null)).run();
        },
        async updateStatus(uid, patch) {
            const keys = Object.keys(patch);
            if (!keys.length) return 0;
            const sets = keys.map((k) => `${k}=?`).join(', ');
            const res = await d1.prepare(`UPDATE push_devices SET ${sets} WHERE uid=?`)
                .bind(...keys.map((k) => patch[k] ?? null), uid).run();
            return res?.meta?.changes || 0;
        },
        async listOnlineDrivers(now = Date.now()) {
            const res = await d1.prepare(
                `SELECT uid, display_name, vehicle_type, lat, lng, zone_id, city_id,
                        approval_status, online, restricted, role, loc_updated_at
                 FROM push_devices
                 WHERE role = 'driver' AND online = 1 AND restricted = 0
                   AND approval_status = 'approved'
                   AND loc_updated_at > ?
                 ORDER BY loc_updated_at DESC
                 LIMIT 300`
            ).bind(now - 3 * 60 * 1000).all();
            return dedupeNearby(res?.results || [], now);
        },
        async listStaffUids() {
            const res = await d1.prepare('SELECT uid FROM staff_allow').bind().all();
            return (res?.results || []).map((row) => row.uid).filter(Boolean);
        },
        async listDevices() {
            const res = await d1.prepare(
                'SELECT * FROM push_devices ORDER BY updated_at DESC LIMIT ?'
            ).bind(LIST_MAX).all();
            return res?.results || [];
        },
        async listSupplyRows(zoneId) {
            const zone = String(zoneId || '').trim().toLowerCase();
            if (!zone) return [];
            const res = await d1.prepare(
                `SELECT uid, role, restricted, approval_status, zone_id, city_id,
                        vehicle_type, vehicle_types, suggested_category, online
                 FROM push_devices
                 WHERE role = 'driver' AND restricted = 0
                   AND (approval_status = 'approved' OR approval_status = '')
                   AND (zone_id = ? OR city_id = ?)
                 LIMIT ?`
            ).bind(zone, zone, LIST_MAX).all();
            return res?.results || [];
        },
        async getOutbox(kind, id) {
            const row = await d1.prepare('SELECT * FROM alert_outbox WHERE kind=? AND ref_id=?').bind(kind, id).first();
            if (!row) return null;
            return { ...row, id: row.ref_id, payload: parsePayload(row.payload) };
        },
        async deleteTokens(tokens) {
            const list = [...new Set((tokens || []).filter(Boolean))];
            if (!list.length) return 0;
            const marks = list.map(() => '?').join(', ');
            const res = await d1.prepare(`DELETE FROM push_devices WHERE token IN (${marks})`).bind(...list).run();
            return res?.meta?.changes || 0;
        },
        async getTripRow(id) {
            return d1.prepare('SELECT id, status, driver_id, payload FROM trips WHERE id=?').bind(id).first();
        },
        async insertAlertLogs(rows) {
            if (!rows?.length) return;
            const stmt = d1.prepare(
                `INSERT INTO alert_log (ref_id, kind, uid, token_suffix, ok, error, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
            );
            await d1.batch(rows.map((r) => stmt.bind(
                r.ref_id, r.kind, r.uid || '', r.token_suffix || '', r.ok ? 1 : 0, r.error || '', r.created_at
            )));
        },
        async pruneAlertLog(before) {
            await d1.prepare('DELETE FROM alert_log WHERE created_at < ?').bind(before).run();
        },
        async saveOutbox(row) {
            if (row.keepPayload) {
                await d1.prepare(
                    `UPDATE alert_outbox SET done=?, tries=?, claim_at=?, last_error=? WHERE kind=? AND ref_id=?`
                ).bind(row.done ? 1 : 0, row.tries || 0, row.claim_at || 0, row.last_error || '', row.kind, row.id).run();
                return;
            }
            await d1.prepare(
                `INSERT INTO alert_outbox (kind, ref_id, payload, created_at, done, tries, claim_at, last_error)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(kind, ref_id) DO UPDATE SET
                   payload=excluded.payload,
                   done=excluded.done,
                   tries=excluded.tries,
                   claim_at=excluded.claim_at,
                   last_error=excluded.last_error`
            ).bind(
                row.kind, row.id, JSON.stringify(row.payload || {}),
                row.created_at, row.done ? 1 : 0, row.tries || 0, row.claim_at || 0, row.last_error || ''
            ).run();
        },
        async pendingOutbox(now, maxAgeMs) {
            const res = await d1.prepare(
                `SELECT * FROM alert_outbox
                 WHERE done=0 AND tries<3 AND created_at>?
                 ORDER BY created_at ASC LIMIT 40`
            ).bind(now - maxAgeMs).all();
            return (res?.results || []).map((row) => ({
                ...row,
                id: row.ref_id,
                payload: parsePayload(row.payload),
            }));
        },
    };
}

export function parsePayload(raw) {
    let value = raw;
    for (let i = 0; i < 3; i += 1) {
        if (value && typeof value === 'object') return value;
        if (typeof value !== 'string' || !value) break;
        try { value = JSON.parse(value); } catch (_) { break; }
    }
    return value && typeof value === 'object' ? value : {};
}

/** Doble de D1 en memoria, para las pruebas. */
export function createMemoryPushDb() {
    const devices = new Map();
    const outbox = new Map();
    const trips = new Map();
    const logs = [];
    const staffUids = new Set();
    const key = (uid, token) => `${uid}\0${token}`;
    const okey = (kind, id) => `${kind}\0${id}`;
    return {
        async upsertDevice(row) {
            devices.set(key(row.uid, row.token), { ...row });
        },
        async updateStatus(uid, patch) {
            let n = 0;
            for (const [k, row] of devices) {
                if (row.uid !== uid) continue;
                devices.set(k, { ...row, ...patch });
                n += 1;
            }
            return n;
        },
        async listStaffUids() {
            return [...staffUids];
        },
        async allowStaff(uid) {
            if (uid) staffUids.add(String(uid));
        },
        async listDevices() {
            return [...devices.values()].sort((a, b) => b.updated_at - a.updated_at).slice(0, LIST_MAX);
        },
        async deleteTokens(tokens) {
            const drop = new Set(tokens || []);
            let n = 0;
            for (const [k, row] of devices) {
                if (!drop.has(row.token)) continue;
                devices.delete(k);
                n += 1;
            }
            return n;
        },
        async putTrip(row) {
            trips.set(row.id, { ...row });
        },
        async getTripRow(id) {
            return trips.get(id) || null;
        },
        async insertAlertLogs(rows) {
            logs.push(...(rows || []).map((r) => ({ ...r })));
        },
        async listAlertLogs() {
            return logs.map((r) => ({ ...r }));
        },
        async pruneAlertLog(before) {
            for (let i = logs.length - 1; i >= 0; i -= 1) {
                if (logs[i].created_at < before) logs.splice(i, 1);
            }
        },
        async rawOutboxPayload(kind, id) {
            return outbox.get(okey(kind, id))?.payload;
        },
        async getOutbox(kind, id) {
            const row = outbox.get(okey(kind, id));
            if (!row) return null;
            return { ...row, id: row.ref_id || row.id, payload: parsePayload(row.payload) };
        },
        async saveOutbox(row) {
            const prev = outbox.get(okey(row.kind, row.id)) || {};
            outbox.set(okey(row.kind, row.id), {
                ...prev,
                ...row,
                payload: row.keepPayload ? prev.payload : JSON.stringify(row.payload || {}),
                ref_id: row.id,
                keepPayload: undefined,
            });
        },
        async pendingOutbox(now, maxAgeMs) {
            return [...outbox.values()]
                .filter((row) => !row.done && (row.tries || 0) < 3 && now - row.created_at < maxAgeMs)
                .map((row) => ({ ...row, id: row.ref_id || row.id, payload: parsePayload(row.payload) }));
        },
    };
}
