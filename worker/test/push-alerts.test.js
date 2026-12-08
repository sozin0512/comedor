import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../src/handler.js';
import { createMemoryPushDb, deviceFromBody, driversFromDeviceRows, statusFromBody } from '../src/push-directory.js';
import { createPushAlerts, sampleTripPushMessage } from '../src/push-alerts.js';

const now = Date.now();
const TOKEN = 'tok-android-comayagua-abcdefghijklmnopqrstuvwxyz';

function seed(db) {
    return Promise.all([
        db.upsertDevice(deviceFromBody('city', {
            token: `${TOKEN}-city`, platform: 'android', role: 'driver', online: true,
            zoneId: 'tegucigalpa', vehicleType: 'moto', approvalStatus: 'approved',
        }, now)),
        db.upsertDevice(deviceFromBody('far', {
            token: `${TOKEN}-far`, platform: 'android', role: 'driver', online: true,
            zoneId: 'san-pedro-sula', vehicleType: 'moto', approvalStatus: 'approved',
        }, now)),
        db.upsertDevice(deviceFromBody('shop', {
            token: `${TOKEN}-shop`, platform: 'android', role: 'merchant', online: true,
            storeId: 'tienda1', approvalStatus: 'approved',
        }, now)),
    ]);
}

test('el mensaje FCM sigue siendo data-only, prioridad alta y canal de despertar', () => {
    const msg = sampleTripPushMessage();
    assert.equal(msg.android.priority, 'HIGH');
    assert.equal(msg.data.wake, '1');
    assert.equal(msg.data.channelId, 'hondu_wa_alert_v10');
    assert.equal(msg.data.sound, 'hondu_iconic');
    assert.equal(msg.data.type, 'trip_offer');
    assert.equal(msg.notification, undefined);
    assert.ok(Object.values(msg.data).every((v) => typeof v === 'string'));
});

test('avisa desde D1 con el viaje del cuerpo y no repite', async () => {
    const db = createMemoryPushDb();
    await seed(db);
    const sent = [];
    const alerts = createPushAlerts({
        db,
        now: () => now,
        sendBatch: async (jobs) => {
            sent.push(...jobs);
            return jobs.map((j) => ({ driverId: j.driverId, sent: j.tokens.length ? 1 : 0, tokens: j.tokens.length }));
        },
    });
    const trip = {
        status: 'pending', serviceType: 'moto', serviceZoneId: 'tegucigalpa',
        origin: 'Mall Multiplaza', price: 'L 80', createdAt: now - 5000,
    };
    const first = await alerts.notifyTrip('viaje1234', trip);
    assert.equal(first.city, 1);
    assert.equal(first.pushed, 1);
    assert.deepEqual(sent.map((j) => j.driverId), ['city']);
    const msg = (await import('../src/fcm.js')).buildPushMessage(sent[0]);
    assert.equal(msg.data.wake, '1');
    assert.equal(msg.android.priority, 'HIGH');
    const second = await alerts.notifyTrip('viaje1234', trip);
    assert.equal(second.skipped, 'already-sent');
    assert.equal(sent.length, 1);
});

test('pedido nuevo despierta solo al dueño de la tienda', async () => {
    const db = createMemoryPushDb();
    await seed(db);
    const sent = [];
    const alerts = createPushAlerts({
        db,
        now: () => now,
        sendBatch: async (jobs) => {
            sent.push(...jobs);
            return jobs.map((j) => ({ driverId: j.driverId, sent: 1, tokens: j.tokens.length }));
        },
    });
    const result = await alerts.notifyOrder('pedido123', {
        ownerId: 'shop', status: 'pending', storeName: 'Pupusas', clientName: 'Ana',
        items: [{ qty: 2, name: 'pupusa' }], itemsTotal: 80, storeId: 'tienda1',
    });
    assert.equal(result.pushed, 1);
    assert.equal(sent[0].data.type, 'store_order');
    assert.equal(sent[0].data.openMerchant, 'true');
    assert.deepEqual(sent[0].tokens, [`${TOKEN}-shop`]);
});

test('estado en línea se guarda sin token nuevo', async () => {
    const db = createMemoryPushDb();
    await db.upsertDevice(deviceFromBody('city', { token: TOKEN, role: 'driver', online: true, zoneId: 'comayagua' }, now));
    const n = await db.updateStatus('city', statusFromBody({ online: false, lat: 14.45, lng: -87.64 }, now));
    assert.equal(n, 1);
    const [driver] = driversFromDeviceRows(await db.listDevices(), now);
    assert.equal(driver.loc.online, false);
    assert.equal(driver.loc.lat, 14.45);
});

test('registrar y avisar no consulta el rol en Firestore', async () => {
    const db = createMemoryPushDb();
    let roleReads = 0;
    const sent = [];
    const alerts = createPushAlerts({
        db,
        now: () => now,
        sendBatch: async (jobs) => {
            sent.push(...jobs);
            return jobs.map((j) => ({ driverId: j.driverId, sent: 1, tokens: j.tokens.length }));
        },
    });
    const handler = createHandler({
        config: { origins: [] },
        verifyIdToken: async (t) => (t === 'good' ? { uid: 'city' } : null),
        getRoleDoc: async () => { roleReads += 1; throw new Error('429 RESOURCE_EXHAUSTED'); },
        registerPushDevice: async (uid, body) => db.upsertDevice(deviceFromBody(uid, body, now)),
        updatePushStatus: async (uid, body) => db.updateStatus(uid, statusFromBody(body, now)),
        processTripAlert: (id, trip) => alerts.notifyTrip(id, trip),
        processOrderAlert: (id, order) => alerts.notifyOrder(id, order),
    });
    const post = (path, body) => new Request(`https://x${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
        body: JSON.stringify(body),
    });
    const reg = await handler(post('/v1/push/register', {
        token: TOKEN, role: 'driver', online: true, zoneId: 'tegucigalpa', vehicleType: 'moto', platform: 'android',
    }));
    assert.equal(reg.status, 200);
    const tripRes = await handler(post('/v1/trips/notify-new', {
        tripId: 'viaje9999',
        trip: { status: 'pending', serviceType: 'moto', serviceZoneId: 'tegucigalpa', origin: 'Centro', price: 'L 40', createdAt: now - 1000 },
    }));
    assert.equal(tripRes.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(roleReads, 0);
});
