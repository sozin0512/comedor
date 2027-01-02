import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryPushDb, deviceFromBody } from '../src/push-directory.js';
import { createPushAlerts } from '../src/push-alerts.js';
import { createTripStore } from '../src/trip-store.js';
import { createTripHttp } from '../src/trip-http.js';

const now = Date.now();
const TOKEN = 'tok-android-boost-abcdefghijklmnopqrstuvwxyz';

function memoryD1() {
    const rows = new Map();
    function exec(sql, args) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('INSERT')) {
            const [id, status, clientId, driverId, zoneId, payload, updatedAt, createdAt] = args;
            rows.set(id, { id, status, client_id: clientId, driver_id: driverId, zone_id: zoneId, payload, updated_at: updatedAt, created_at: createdAt });
            return { meta: { changes: 1 } };
        }
        if (q.startsWith('UPDATE')) {
            const [status, clientId, driverId, zoneId, payload, updatedAt, id, prev] = args;
            const row = rows.get(id);
            if (!row || row.updated_at !== prev) return { meta: { changes: 0 } };
            rows.set(id, { ...row, status, client_id: clientId, driver_id: driverId, zone_id: zoneId, payload, updated_at: updatedAt });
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

async function seedDrivers(db) {
    await db.upsertDevice(deviceFromBody('online', {
        token: `${TOKEN}-on`, role: 'driver', online: true, zoneId: 'comayagua',
        vehicleType: 'auto', approvalStatus: 'approved',
    }, now));
    await db.upsertDevice(deviceFromBody('offline', {
        token: `${TOKEN}-off`, role: 'driver', online: false, zoneId: 'comayagua',
        vehicleType: 'auto', approvalStatus: 'approved',
    }, now));
    await db.upsertDevice(deviceFromBody('moto', {
        token: `${TOKEN}-moto`, role: 'driver', online: true, zoneId: 'comayagua',
        vehicleType: 'moto', approvalStatus: 'approved',
    }, now));
}

test('subir el precio avisa a conductores en línea y fuera de línea, y cada subida vuelve a avisar', async () => {
    const db = createMemoryPushDb();
    await seedDrivers(db);
    const sent = [];
    const alerts = createPushAlerts({
        db,
        now: () => now,
        sendBatch: async (jobs) => {
            sent.push(jobs);
            return jobs.map((j) => ({ driverId: j.driverId, sent: 1, tokens: j.tokens.length }));
        },
    });
    await db.putTrip({
        id: 't_boost', status: 'pending', driver_id: '',
        payload: JSON.stringify({
            id: 't_boost', status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
            origin: 'Parque', price: 'L. 120', priceNum: 120, previousPriceNum: 100, priceBoostCount: 1,
        }),
    });
    const first = await alerts.notifyPriceBoost({
        id: 't_boost', status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
        origin: 'Parque', price: 'L. 120', priceNum: 120, previousPriceNum: 100, priceBoostCount: 1,
    }, { price: 'L. 100', priceNum: 100 });
    assert.equal(first.pushed, 2);
    const ids = sent[0].map((j) => j.driverId).sort();
    assert.deepEqual(ids, ['offline', 'online']);
    assert.equal(sent[0][0].data.type, 'trip_price_boost');
    assert.equal(sent[0][0].title, '🔥 Cliente subió el precio');
    assert.match(sent[0][0].body, /L\. 100 → L\. 120 · Parque\. ¡Entrá ya!/);
    assert.equal(sent[0][0].data.tag, 'trip-boost-t_boost-1');
    assert.equal(sent[0][0].data.toneEvent, 'trip_price_boost');
    await db.putTrip({
        id: 't_boost', status: 'pending', driver_id: '',
        payload: JSON.stringify({
            id: 't_boost', status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
            origin: 'Parque', price: 'L. 120', priceNum: 120, priceBoostCount: 1,
        }),
    });
    const again = await alerts.notifyPriceBoost({
        id: 't_boost', status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
        origin: 'Parque', price: 'L. 120', priceNum: 120, priceBoostCount: 1,
    }, { priceNum: 100 });
    assert.equal(again.skipped, 'already-sent');
    await db.putTrip({
        id: 't_boost', status: 'pending', driver_id: '',
        payload: JSON.stringify({
            id: 't_boost', status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
            origin: 'Parque', price: 'L. 150', priceNum: 150, previousPriceNum: 120, priceBoostCount: 2,
        }),
    });
    const second = await alerts.notifyPriceBoost({
        id: 't_boost', status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
        origin: 'Parque', price: 'L. 150', priceNum: 150, previousPriceNum: 120, priceBoostCount: 2,
    }, { price: 'L. 120', priceNum: 120 });
    assert.equal(second.pushed, 2);
    assert.equal(sent.length, 2);
    assert.equal(sent[1][0].data.boostCount, '2');
    const logs = await db.listAlertLogs();
    assert.ok(logs.some((row) => row.kind === 'trip_price_boost' && row.ok === 1));
});

test('no avisa si el viaje ya fue aceptado o cancelado', async () => {
    const db = createMemoryPushDb();
    await seedDrivers(db);
    const sent = [];
    const alerts = createPushAlerts({
        db,
        sendBatch: async (jobs) => {
            sent.push(...jobs);
            return jobs.map((j) => ({ driverId: j.driverId, sent: 1, tokens: j.tokens.length }));
        },
    });
    await db.putTrip({ id: 't_acc', status: 'accepted', driver_id: 'online', payload: JSON.stringify({ id: 't_acc', status: 'accepted', driverId: 'online' }) });
    const accepted = await alerts.notifyPriceBoost({
        id: 't_acc', status: 'accepted', driverId: 'online', priceNum: 140, priceBoostCount: 1, serviceZoneId: 'comayagua', serviceType: 'auto',
    }, { priceNum: 100 });
    assert.equal(accepted.skipped, 'trip-closed');
    await db.putTrip({ id: 't_can', status: 'cancelled', driver_id: '', payload: JSON.stringify({ id: 't_can', status: 'cancelled' }) });
    const cancelled = await alerts.notifyPriceBoost({
        id: 't_can', status: 'cancelled', priceNum: 140, priceBoostCount: 1, serviceZoneId: 'comayagua', serviceType: 'auto',
    }, { priceNum: 100 });
    assert.equal(cancelled.skipped, 'trip-closed');
    assert.equal(sent.length, 0);
});

test('el PATCH del pasajero sube el precio en D1 y dispara el aviso', async () => {
    const store = createTripStore(memoryD1(), { now: () => now, newId: () => 't_patch' });
    await store.create({
        origin: 'Parque', destination: 'Mercado', priceNum: 100, price: 'L. 100',
        serviceType: 'auto', serviceZoneId: 'comayagua',
    }, { uid: 'pax' });
    const calls = [];
    const http = createTripHttp({
        store,
        verifyIdToken: async () => ({ uid: 'pax' }),
        notifyPriceBoost: async (trip, before) => { calls.push({ trip, before }); },
    });
    const res = await http(new Request('https://w/v1/trips/t_patch/status', {
        method: 'POST',
        headers: { authorization: 'Bearer ok', 'content-type': 'application/json' },
        body: JSON.stringify({ patch: { priceNum: 130, price: 'L. 130' } }),
    }), new Headers(), '/v1/trips/t_patch/status');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.trip.priceNum, 130);
    assert.equal(body.trip.priceBoostCount, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].before.priceNum, 100);
});

test('al subir la tarifa se actualiza el aviso de viaje nuevo que sigue en cola', async () => {
    const db = createMemoryPushDb();
    await seedDrivers(db);
    const tripId = 't_patchqueue';
    await db.putTrip({
        id: tripId, status: 'pending', driver_id: '',
        payload: JSON.stringify({
            id: tripId, status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
            origin: 'Parque', price: 'L. 100', priceNum: 100,
        }),
    });
    await db.saveOutbox({
        kind: 'trip', id: tripId,
        payload: { status: 'pending', price: 'L. 100', priceNum: 100, serviceType: 'auto', serviceZoneId: 'comayagua' },
        created_at: now, done: 0, tries: 1, claim_at: 0, last_error: '',
    });
    const alerts = createPushAlerts({
        db,
        now: () => now,
        sendBatch: async (jobs) => jobs.map((j) => ({ driverId: j.driverId, sent: 1, tokens: j.tokens.length })),
    });
    await db.putTrip({
        id: tripId, status: 'pending', driver_id: '',
        payload: JSON.stringify({
            id: tripId, status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
            origin: 'Parque', price: 'L. 130', priceNum: 130, previousPriceNum: 100, priceBoostCount: 1,
        }),
    });
    await alerts.notifyPriceBoost({
        id: tripId, status: 'pending', serviceType: 'auto', serviceZoneId: 'comayagua',
        origin: 'Parque', price: 'L. 130', priceNum: 130, previousPriceNum: 100, priceBoostCount: 1,
    }, { price: 'L. 100', priceNum: 100 });
    const queued = await db.getOutbox('trip', tripId);
    assert.equal(queued.payload.priceNum, 130);
    assert.equal(queued.payload.price, 'L. 130');
});
