/**
 * Copia tokens y datos de aviso desde Firestore hacia SQL de D1.
 * Correrlo solo cuando la cuota de Firestore responde (no en las horas de 429).
 *
 *   GOOGLE_TOKEN=$(gcloud auth application-default print-access-token) \
 *     node worker/scripts/seed-push-d1.mjs > /tmp/push-seed.sql
 *   npx wrangler d1 execute honduraite-push --file=/tmp/push-seed.sql
 *
 * No envía pushes. No borra Firestore.
 */
import { createFirestoreRest } from '../src/firestore-rest.js';
import { fcmTokenMapFromDoc, liveFcmTokenRecordsFromMaps } from '../src/trip-alert-rules.js';

const projectId = 'comedor-86278';
const appId = 'comayagua-vip-pro-v4';
const token = process.env.GOOGLE_TOKEN || '';
if (!token) {
    console.error('Falta GOOGLE_TOKEN. Es un access token de Google con permiso de leer Firestore.');
    process.exit(1);
}

const fs = createFirestoreRest({ projectId, getToken: async () => token });
const pub = `artifacts/${appId}/public/data`;

function q(value) {
    if (value == null || value === '') return 'NULL';
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
    return `'${String(value).replace(/'/g, "''")}'`;
}

function roleQuery(role) {
    return {
        from: [{ collectionId: 'users' }],
        where: { fieldFilter: { field: { fieldPath: 'role' }, op: 'EQUAL', value: { stringValue: role } } },
        limit: 500,
    };
}

const [drivers, merchants, businesses, locs] = await Promise.all([
    fs.runQuery(pub, roleQuery('driver')),
    fs.runQuery(pub, roleQuery('merchant')).catch(() => []),
    fs.runQuery(pub, roleQuery('business')).catch(() => []),
    fs.runQuery(pub, { from: [{ collectionId: 'drivers_location' }], limit: 500 }),
]);

const users = new Map();
for (const row of [...drivers, ...merchants, ...businesses]) users.set(row.id, row.data || {});
const locById = new Map(locs.map((row) => [row.id, row.data || {}]));
for (const id of locById.keys()) {
    if (!users.has(id)) users.set(id, {});
}

const ids = [...users.keys()];
const priv = ids.length
    ? await fs.batchGet(ids.map((id) => `artifacts/${appId}/users/${id}/profile/data`))
    : new Map();

const now = Date.now();
const lines = ['-- Semilla de push_devices. Generada cuando Firestore respondía.', 'BEGIN TRANSACTION;'];
let n = 0;
for (const uid of ids) {
    const user = users.get(uid) || {};
    const loc = locById.get(uid) || {};
    const privDoc = priv.get(`artifacts/${appId}/users/${uid}/profile/data`) || {};
    const recs = liveFcmTokenRecordsFromMaps([
        fcmTokenMapFromDoc(user),
        fcmTokenMapFromDoc(privDoc),
        user.fcmToken,
        privDoc.fcmToken,
    ]);
    const vehicles = Array.isArray(user.vehicles) ? user.vehicles.map((v) => v?.type).filter(Boolean) : [];
    const vehicleType = String(loc.vehicleType || user.vehicleType || vehicles[0] || '');
    const role = String(user.role || (loc.vehicleType || loc.online != null ? 'driver' : '')).toLowerCase();
    if (!role && !recs.length) continue;
    const base = {
        role,
        online: loc.online === false ? 0 : 1,
        zone: String(user.serviceZoneId || loc.serviceZoneId || user.cityId || loc.cityId || '').toLowerCase(),
        city: String(user.cityId || loc.cityId || '').toLowerCase(),
        vehicleType: vehicleType.toLowerCase(),
        vehicleTypes: [...new Set([vehicleType, ...vehicles].map((t) => String(t || '').toLowerCase()).filter(Boolean))].join(','),
        approval: String(user.approvalStatus || loc.approvalStatus || '').toLowerCase(),
        restricted: user.accountRestricted ? 1 : 0,
        lat: Number.isFinite(Number(loc.lat)) ? Number(loc.lat) : null,
        lng: Number.isFinite(Number(loc.lng)) ? Number(loc.lng) : null,
        storeId: String(user.storeId || user.activeStoreId || ''),
    };
    const tokens = recs.length ? recs : [];
    if (!tokens.length) continue;
    for (const rec of tokens) {
        lines.push(
            `INSERT INTO push_devices (uid, token, platform, role, online, zone_id, city_id, vehicle_type, vehicle_types, service_types, approval_status, restricted, lat, lng, loc_updated_at, store_id, updated_at) VALUES (${[
                q(uid), q(rec.token), q(rec.platform || ''), q(base.role), base.online, q(base.zone), q(base.city),
                q(base.vehicleType), q(base.vehicleTypes), q(''), q(base.approval), base.restricted,
                base.lat == null ? 'NULL' : base.lat, base.lng == null ? 'NULL' : base.lng,
                Number(loc.updatedAt) || now, q(base.storeId), now,
            ].join(', ')}) ON CONFLICT(uid, token) DO UPDATE SET role=excluded.role, online=excluded.online, zone_id=excluded.zone_id, city_id=excluded.city_id, vehicle_type=excluded.vehicle_type, vehicle_types=excluded.vehicle_types, approval_status=excluded.approval_status, lat=excluded.lat, lng=excluded.lng, updated_at=excluded.updated_at;`
        );
        n += 1;
    }
}
lines.push('COMMIT;');
lines.push(`-- ${n} teléfonos`);
process.stdout.write(`${lines.join('\n')}\n`);
console.error(`Listo: ${n} teléfonos de ${ids.length} cuentas. Pegá la salida SQL en D1.`);
