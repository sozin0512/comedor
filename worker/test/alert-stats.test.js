import test from 'node:test';
import assert from 'node:assert/strict';
import { createTripStore } from '../src/trip-store.js';
import { createMemoryPushDb, deviceFromBody } from '../src/push-directory.js';
import { createPushAlerts } from '../src/push-alerts.js';

function memoryD1() {
    const rows = new Map();
    function exec(sql, args) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('INSERT')) {
            const [id, status, clientId, driverId, zoneId, payload, updatedAt, createdAt] = args;
            rows.set(id, { id, status, client_id: clientId, driver_id: driverId || '', zone_id: zoneId, payload, updated_at: updatedAt, created_at: createdAt });
            return { meta: { changes: 1 } };
        }
        if (q.startsWith('UPDATE')) {
            const [status, clientId, driverId, zoneId, payload, updatedAt, id, prev] = args;
            const row = rows.get(id);
            if (!row || row.updated_at !== prev) return { meta: { changes: 0 } };
            rows.set(id, { ...row, status, client_id: clientId, driver_id: driverId || '', zone_id: zoneId, payload, updated_at: updatedAt });
            return { meta: { changes: 1 } };
        }
        if (q.includes('FROM trips WHERE id')) return rows.get(args[0]) || null;
        if (q.includes('driver_id = ?') && q.includes('id != ?')) return null;
        throw new Error(q);
    }
    return {
        prepare(sql) {
            const bound = [];
            const stmt = {
                bind(...args) { bound.push(...args); return stmt; },
                async first() { return exec(sql, bound); },
                async all() { return exec(sql, bound); },
                async run() { return exec(sql, bound); },
            };
            return stmt;
        },
    };
}

test('avisar un viaje D1 guarda notificados y FCM ok sin borrar vistos ni ofertas', async () => {
    const now = Date.now();
    const store = createTripStore(memoryD1(), { now: () => now, newId: () => 't_alert' });
    await store.create({
        origin: 'Parque', destination: 'Mall', priceNum: 80, serviceType: 'moto', serviceZoneId: 'tegucigalpa',
    }, { uid: 'pax' });
    const trip = await store.get('t_alert');
    await store.view('t_alert', { uid: 'visto' }, { name: 'Vista' });
    await store.bid('t_alert', { uid: 'oferta' }, { price: 90, name: 'Oferta' });

    const db = createMemoryPushDb();
    await db.upsertDevice(deviceFromBody('city', {
        token: 'tok-android-alert-abcdefghijklmnopqrstuvwxyz', platform: 'android', role: 'driver', online: true,
        zoneId: 'tegucigalpa', vehicleType: 'moto', approvalStatus: 'approved',
    }, now));
    const alerts = createPushAlerts({
        db,
        tripStore: store,
        now: () => now,
        sendBatch: async (jobs) => jobs.map((j) => ({ driverId: j.driverId, sent: 1, tokens: j.tokens.length })),
    });
    const live = await store.get('t_alert');
    await db.putTrip({
        id: 't_alert', status: live.status, driver_id: live.driverId || '',
        payload: JSON.stringify(live),
    });
    const result = await alerts.notifyTrip('t_alert', { ...live, createdAt: now - 1000 });
    assert.equal(result.pushed, 1);
    const saved = await store.get('t_alert');
    assert.deepEqual(saved.alertNotifiedDriverIds, ['city']);
    assert.equal(saved.eligibleDriverAlertCount, 1);
    assert.deepEqual(saved.alertFcmOkDriverIds, ['city']);
    assert.equal(saved.eligibleDriverAlertPushed, 1);
    assert.ok(saved.viewedBy?.visto);
    assert.equal(saved.driverBids?.oferta?.price, 90);
    assert.equal(saved.status, 'pending');
    assert.equal(trip.status, 'pending');
});
