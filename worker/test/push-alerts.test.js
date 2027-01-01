import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../src/handler.js';
import { createMemoryPushDb, deviceFromBody, driversFromDeviceRows, statusFromBody } from '../src/push-directory.js';
import { asTrip, createPushAlerts, sampleTripPushMessage } from '../src/push-alerts.js';
import { invalidFcmTokenCode, sendToTokens } from '../src/fcm.js';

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
    assert.equal(msg.android.collapse_key, 'trip-viaje1234-new');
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
    assert.equal(sent[0].data.toneEvent, 'store_order');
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

function alertsWith(db, sent, clock = () => now) {
    return createPushAlerts({
        db,
        now: clock,
        sendBatch: async (jobs) => {
            sent.push(...jobs);
            return jobs.map((j) => ({ driverId: j.driverId, sent: j.tokens.length ? 1 : 0, tokens: j.tokens.length, invalid: [] }));
        },
    });
}

test('viaje auto espera el turno VIP y después avisa solo a conductores', async () => {
    let clock = now;
    const db = createMemoryPushDb();
    await db.upsertDevice(deviceFromBody('carro', {
        token: `${TOKEN}-carro`, platform: 'android', role: 'driver', online: false,
        zoneId: 'tegucigalpa', vehicleType: 'auto', approvalStatus: 'approved',
    }, now));
    await db.upsertDevice(deviceFromBody('viejo', {
        token: `${TOKEN}-viejo`, platform: 'android', role: '', online: true,
        zoneId: 'tegucigalpa', vehicleType: 'auto', approvalStatus: 'approved',
    }, now));
    await db.upsertDevice(deviceFromBody('cliente', {
        token: `${TOKEN}-cliente`, platform: 'android', role: 'client', online: true,
        zoneId: 'tegucigalpa', vehicleType: '', approvalStatus: 'approved',
    }, now));
    await db.upsertDevice(deviceFromBody('jefe', {
        token: `${TOKEN}-jefe`, platform: 'android', role: 'supervisor', online: true,
        zoneId: 'tegucigalpa', approvalStatus: 'approved',
    }, now));
    const sent = [];
    const alerts = alertsWith(db, sent, () => clock);
    const trip = {
        status: 'pending', serviceType: 'auto', serviceZoneId: 'tegucigalpa',
        origin: 'Boulevard Morazán', price: 'L 120', createdAt: clock - 1000,
    };
    const waiting = await alerts.notifyTrip('auto1', trip);
    assert.equal(waiting.skipped, 'vip-wait');
    assert.equal(sent.length, 0);
    const raw = await db.rawOutboxPayload('trip', 'auto1');
    assert.equal(typeof raw, 'string');
    assert.equal(typeof JSON.parse(raw), 'object');
    const stored = await db.getOutbox('trip', 'auto1');
    assert.equal(stored.payload.serviceType, 'auto');
    clock += 20_000;
    const sentAlert = await alerts.notifyTrip('auto1', stored.payload);
    assert.equal(sentAlert.pushed, 2);
    assert.deepEqual(sent.map((j) => j.driverId).sort(), ['carro', 'viejo']);
    const logs = await db.listAlertLogs();
    assert.equal(logs.filter((row) => row.ok === 1 && row.kind === 'trip').length, 2);
    assert.ok(logs.every((row) => row.token_suffix && row.token_suffix.length <= 12));
});

test('un payload doblemente codificado y uno viejo no se pierden ni se mandan tarde', async () => {
    const db = createMemoryPushDb();
    await seed(db);
    const sent = [];
    const alerts = alertsWith(db, sent);
    const trip = {
        status: 'pending', serviceType: 'auto', serviceZoneId: 'tegucigalpa',
        origin: 'Centro', price: 'L 90', createdAt: now - 30_000,
    };
    assert.equal(asTrip(JSON.stringify(JSON.stringify(trip)), 'doble').serviceType, 'auto');
    await db.saveOutbox({
        kind: 'trip', id: 'doble', payload: JSON.stringify(trip),
        created_at: now - 30_000, done: 0, tries: 1, claim_at: 0, last_error: '',
    });
    const raw = await db.rawOutboxPayload('trip', 'doble');
    assert.equal(typeof JSON.parse(raw), 'string');
    const recovered = await alerts.notifyTrip('doble', (await db.getOutbox('trip', 'doble')).payload);
    assert.equal(recovered.skipped, undefined);
    assert.equal(typeof recovered.city, 'number');
    assert.equal((await db.getOutbox('trip', 'doble')).done, 1);

    const late = await db.saveOutbox({
        kind: 'trip', id: 'viejo', payload: trip,
        created_at: now - 11 * 60 * 1000, done: 0, tries: 1, claim_at: 0, last_error: '',
    });
    void late;
    const before = sent.length;
    const skipped = await alerts.notifyTrip('viejo', trip);
    assert.equal(skipped.skipped, 'too-old');
    assert.equal(sent.length, before);
    assert.equal((await db.getOutbox('trip', 'viejo')).done, 1);
});

test('no avisa un viaje auto que ya fue tomado', async () => {
    const db = createMemoryPushDb();
    await seed(db);
    const sent = [];
    const alerts = alertsWith(db, sent);
    await db.putTrip({ id: 'tomado', status: 'accepted', driver_id: 'city' });
    const result = await alerts.notifyTrip('tomado', {
        status: 'pending', serviceType: 'auto', serviceZoneId: 'tegucigalpa',
        origin: 'Centro', price: 'L 90', createdAt: now - 30_000,
    });
    assert.equal(result.skipped, 'trip-closed');
    assert.equal(sent.length, 0);
    assert.equal((await db.getOutbox('trip', 'tomado')).done, 1);
    assert.equal((await db.getOutbox('trip', 'tomado')).last_error, 'trip-closed');
});

test('el aviso en cola usa el precio actual de D1 tras una subida', async () => {
    let clock = now;
    const db = createMemoryPushDb();
    await db.upsertDevice(deviceFromBody('vipdrv', {
        token: `${TOKEN}-vip`, platform: 'android', role: 'driver', online: false,
        zoneId: 'tegucigalpa', vehicleType: 'auto', approvalStatus: 'approved',
    }, now));
    const sent = [];
    const alerts = alertsWith(db, sent, () => clock);
    const tripId = 't_5b51184e46c89e497d';
    const created = {
        id: tripId, status: 'pending', serviceType: 'auto', serviceZoneId: 'tegucigalpa',
        origin: 'Boulevard Morazán', price: 'L 35', priceNum: 35, createdAt: clock - 1000,
    };
    await db.putTrip({
        id: tripId, status: 'pending', driver_id: '',
        payload: JSON.stringify(created),
    });
    const waiting = await alerts.notifyTrip(tripId, created);
    assert.equal(waiting.skipped, 'vip-wait');
    assert.equal(sent.length, 0);
    await db.putTrip({
        id: tripId, status: 'pending', driver_id: '',
        payload: JSON.stringify({ ...created, price: 'L. 100', priceNum: 100, previousPriceNum: 35, priceBoostCount: 1 }),
    });
    clock += 20_000;
    const stale = (await db.getOutbox('trip', tripId)).payload;
    assert.equal(stale.price, 'L 35');
    const sentAlert = await alerts.notifyTrip(tripId, stale);
    assert.equal(sentAlert.pushed, 1);
    assert.match(sent[0].body, /L\. 100/);
    assert.equal(sent[0].data.price, 'L. 100');
    assert.equal(sent[0].data.toneEvent, 'driver_offer');
    const msg = (await import('../src/fcm.js')).buildPushMessage(sent[0]);
    assert.equal(msg.android.collapse_key, `trip-${tripId}-new`);
});

test('no envía el aviso en cola si el viaje ya no está pending', async () => {
    const db = createMemoryPushDb();
    await seed(db);
    const sent = [];
    const alerts = alertsWith(db, sent);
    const tripId = 't_closedqueue01';
    await db.saveOutbox({
        kind: 'trip', id: tripId,
        payload: {
            status: 'pending', serviceType: 'moto', serviceZoneId: 'tegucigalpa',
            origin: 'Centro', price: 'L 35', priceNum: 35, createdAt: now - 30_000,
        },
        created_at: now - 30_000, done: 0, tries: 1, claim_at: 0, last_error: '',
    });
    await db.putTrip({
        id: tripId, status: 'accepted', driver_id: 'city',
        payload: JSON.stringify({ id: tripId, status: 'accepted', driverId: 'city', priceNum: 100 }),
    });
    const swept = await alerts.sweep();
    assert.equal(swept[0].skipped, 'trip-closed');
    assert.equal(sent.length, 0);
    const row = await db.getOutbox('trip', tripId);
    assert.equal(row.done, 1);
    assert.equal(row.last_error, 'trip-closed');
});

test('no envía si el viaje D1 ya no existe y lo marca descartado', async () => {
    const db = createMemoryPushDb();
    await seed(db);
    const sent = [];
    const alerts = alertsWith(db, sent);
    const result = await alerts.notifyTrip('t_missingtrip01', {
        status: 'pending', serviceType: 'moto', serviceZoneId: 'tegucigalpa',
        origin: 'Centro', price: 'L 40', createdAt: now - 1000,
    });
    assert.equal(result.skipped, 'trip-missing');
    assert.equal(sent.length, 0);
    assert.equal((await db.getOutbox('trip', 't_missingtrip01')).last_error, 'trip-missing');
});

test('la subida de tarifa actualiza la copia que sigue en cola', async () => {
    const db = createMemoryPushDb();
    await seed(db);
    const alerts = alertsWith(db, []);
    const tripId = 't_boostqueue01';
    await db.saveOutbox({
        kind: 'trip', id: tripId,
        payload: { status: 'pending', price: 'L 35', priceNum: 35, serviceType: 'auto' },
        created_at: now, done: 0, tries: 1, claim_at: 0, last_error: '',
    });
    const updated = await alerts.refreshQueuedTripPrice({
        id: tripId, price: 'L. 100', priceNum: 100, previousPriceNum: 35, priceBoostCount: 1,
    });
    assert.equal(updated, true);
    const stored = await db.getOutbox('trip', tripId);
    assert.equal(stored.done, 0);
    assert.equal(stored.payload.priceNum, 100);
    assert.equal(stored.payload.price, 'L. 100');
});

test('borra el token que FCM marca inválido y poda el registro a 14 días', async () => {
    const db = createMemoryPushDb();
    await seed(db);
    const alerts = createPushAlerts({
        db,
        now: () => now,
        sendBatch: async (jobs) => jobs.map((j) => ({
            driverId: j.driverId, sent: 0, tokens: j.tokens.length, invalid: j.tokens,
        })),
    });
    await alerts.notifyTrip('moto-malo', {
        status: 'pending', serviceType: 'moto', serviceZoneId: 'tegucigalpa',
        origin: 'Centro', price: 'L 40', createdAt: now - 1000,
    });
    const left = await db.listDevices();
    assert.equal(left.some((row) => row.uid === 'city'), false);
    const logs = await db.listAlertLogs();
    assert.equal(logs[0].ok, 0);
    assert.equal(logs[0].error, 'invalid-token');
    await db.insertAlertLogs([{
        ref_id: 'viejo', kind: 'trip', uid: 'city', token_suffix: 'abcdef', ok: 1, error: '',
        created_at: now - 15 * 24 * 60 * 60 * 1000,
    }]);
    await alerts.sweep();
    const kept = await db.listAlertLogs();
    assert.equal(kept.some((row) => row.ref_id === 'viejo'), false);
    assert.equal(kept.some((row) => row.ref_id === 'moto-malo'), true);
});

test('INVALID_ARGUMENT solo borra el token cuando el error habla del token', async () => {
    assert.equal(invalidFcmTokenCode('UNREGISTERED', ''), 'UNREGISTERED');
    assert.equal(invalidFcmTokenCode('NOT_FOUND', ''), 'NOT_FOUND');
    assert.equal(invalidFcmTokenCode('INVALID_ARGUMENT', 'The registration token is not a valid FCM registration token'), 'INVALID_ARGUMENT');
    assert.equal(invalidFcmTokenCode('INVALID_ARGUMENT', 'Request contains an invalid argument.'), '');
    const bad = await sendToTokens({
        projectId: 'p',
        getToken: async () => 'ya',
        fetchImpl: async () => ({
            ok: false,
            status: 400,
            json: async () => ({
                error: {
                    status: 'INVALID_ARGUMENT',
                    message: 'The registration token is not a valid FCM registration token',
                    details: [{ errorCode: 'INVALID_ARGUMENT' }],
                },
            }),
        }),
    }, { data: { type: 'trip_offer' } }, ['tok-invalido-abcdefghijklmnopqrstuvwxyz']);
    assert.deepEqual(bad.invalid, ['tok-invalido-abcdefghijklmnopqrstuvwxyz']);
});
