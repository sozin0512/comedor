import test from 'node:test';
import assert from 'node:assert/strict';
import { tripAlertPlan, pickRecipients, buildTripOfferCopy, createTripAlerts } from '../src/trip-alerts.js';
import { buildPushMessage } from '../src/fcm.js';
import { decodeFields, encodeFields, FsTimestamp, fieldPath } from '../src/firestore-rest.js';
import { createHandler } from '../src/handler.js';

const now = Date.now();
const baseTrip = {
    status: 'pending', serviceType: 'moto', serviceZoneId: 'tegucigalpa',
    origin: 'Mall Multiplaza, Tegucigalpa', destination: 'Kennedy', price: 'L 80',
    createdAt: new FsTimestamp(now - 5000),
};

test('plan: solo viajes pendientes, recientes y sin avisar', () => {
    assert.deepEqual(tripAlertPlan(baseTrip, now), { mode: 'all', waitMs: 0 });
    assert.equal(tripAlertPlan({ ...baseTrip, driverId: 'd1' }, now), null);
    assert.equal(tripAlertPlan({ ...baseTrip, status: 'accepted' }, now), null);
    assert.equal(tripAlertPlan({ ...baseTrip, eligibleDriverAlertSent: true }, now), null);
    assert.equal(tripAlertPlan({ ...baseTrip, trashedAtMs: 1 }, now), null);
    assert.equal(tripAlertPlan({ ...baseTrip, staffCreatedBy: 'x' }, now), null);
    assert.equal(tripAlertPlan({ ...baseTrip, createdAt: new FsTimestamp(now - 30 * 60000) }, now), null);
    assert.equal(tripAlertPlan({ ...baseTrip, createdAt: null }, now), null);
    assert.equal(tripAlertPlan({ ...baseTrip, workerAlertClaimAtMs: now - 1000 }, now), null);
    assert.deepEqual(tripAlertPlan({ ...baseTrip, workerAlertClaimAtMs: now - 120000 }, now), { mode: 'all', waitMs: 0 });
});

test('plan: VIP espera a que la app lo muestre; tienda en rotación avisa solo al de turno', () => {
    const vip = tripAlertPlan({ ...baseTrip, serviceType: 'vip' }, now);
    assert.equal(vip.mode, 'all');
    assert.ok(vip.waitMs > 10000 && vip.waitMs <= 18000);
    const store = { ...baseTrip, serviceType: 'delivery', storeDelivery: true, merchantId: 'm', offerPhase: 'exclusive', offeredToDriverId: 'd9' };
    assert.deepEqual(tripAlertPlan(store, now), { mode: 'offered', driverId: 'd9' });
    assert.equal(tripAlertPlan({ ...store, workerOfferPushedIds: ['d9'] }, now), null);
    assert.deepEqual(tripAlertPlan({ ...store, offerExpiresAtMs: now + 10000 }, now), { mode: 'offered', driverId: 'd9' });
    assert.equal(tripAlertPlan({ ...store, offerExpiresAtMs: now - 10000 }, now), null);
});

test('elige conductores de la ciudad, del departamento y con el vehículo correcto', () => {
    const drivers = [
        { uid: 'city', user: { role: 'driver', vehicleType: 'moto', serviceZoneId: 'tegucigalpa' }, loc: {} },
        { uid: 'metro', user: { role: 'driver', vehicleType: 'moto', serviceZoneId: 'comayaguela' }, loc: {} },
        { uid: 'car', user: { role: 'driver', vehicleType: 'auto', serviceZoneId: 'tegucigalpa' }, loc: {} },
        { uid: 'far', user: { role: 'driver', vehicleType: 'moto', serviceZoneId: 'san-pedro-sula' }, loc: {} },
        { uid: 'susp', user: { role: 'driver', vehicleType: 'moto', serviceZoneId: 'tegucigalpa', approvalStatus: 'suspended' }, loc: {} },
        { uid: 'client', user: { role: 'client', serviceZoneId: 'tegucigalpa' }, loc: { serviceZoneId: 'tegucigalpa' } },
        { uid: 'boss', user: { role: 'supervisor', serviceZoneId: 'tegucigalpa' }, loc: { serviceZoneId: 'tegucigalpa', online: true } },
        { uid: 'declined', user: { role: 'driver', vehicleType: 'moto', serviceZoneId: 'tegucigalpa' }, loc: {} },
    ];
    const { cityList, nearbyList } = pickRecipients({ ...baseTrip, declinedDriverIds: ['declined'] }, drivers);
    assert.deepEqual(cityList.sort(), ['city', 'metro']);
    assert.deepEqual(nearbyList, []);
});

test('texto y mensaje FCM iguales al servidor viejo', () => {
    const copy = buildTripOfferCopy(baseTrip);
    assert.match(copy.titleCity, /^🆕 .* en tu ciudad$/);
    assert.equal(copy.body, 'L 80 · Mall Multiplaza, Tegucigalpa — ¡Entrá a aceptar!');
    const msg = buildPushMessage({ title: copy.titleCity, body: copy.body, data: { type: 'trip_offer', tripId: 't1', openDriver: 'true' } });
    assert.equal(msg.android.priority, 'HIGH');
    assert.equal(msg.android.ttl, '3600s');
    assert.equal(msg.android.collapse_key, 'trip-t1-new');
    assert.equal(msg.apns.headers['apns-collapse-id'], 'trip-t1-new');
    const boostMsg = buildPushMessage({
        title: '🔥 Cliente subió el precio',
        body: 'L. 100 → L. 120',
        data: { type: 'trip_price_boost', tripId: 't1', openDriver: 'true', tag: 'trip-boost-t1-1', toneEvent: 'trip_price_boost' },
    });
    assert.equal(boostMsg.android.collapse_key, 'trip-t1-boost');
    assert.equal(boostMsg.webpush.notification.tag, 'trip-boost-t1-1');
    assert.notEqual(boostMsg.android.collapse_key, msg.android.collapse_key);
    assert.equal(boostMsg.data.toneEvent, 'trip_price_boost');
    assert.equal(boostMsg.data.channelId, msg.data.channelId);
    assert.equal(msg.webpush.fcm_options.link, 'https://honduraite.com/#driver');
    assert.equal(msg.data.type, 'trip_offer');
    assert.equal(msg.data.wake, '1');
    assert.equal(msg.notification, undefined, 'Android data-only: sin notification de raíz');
    assert.ok(Object.values(msg.data).every((v) => typeof v === 'string'));
});

test('Firestore REST: ida y vuelta de valores', () => {
    const enc = encodeFields({ a: 1, b: 1.5, c: 'x', d: true, e: null, f: [1, 'y'], g: { h: 2 }, t: new FsTimestamp(1700000000000) });
    const dec = decodeFields(enc);
    assert.deepEqual({ ...dec, t: dec.t.toMillis() }, { a: 1, b: 1.5, c: 'x', d: true, e: null, f: [1, 'y'], g: { h: 2 }, t: 1700000000000 });
    assert.equal(Number(dec.t), 1700000000000);
    assert.equal(fieldPath('eligibleDriverAlertSent'), 'eligibleDriverAlertSent');
    assert.equal(fieldPath('fcmTokens.x'), '`fcmTokens.x`');
});

function fakeFs(trip) {
    const docs = new Map([['artifacts/app/public/data/trips/t1', { data: trip, updateTime: 'u1' }]]);
    const patches = [];
    return {
        patches,
        async getDoc(path) { const d = docs.get(path); return d ? { id: path.split('/').pop(), ...d } : null; },
        async batchGet(paths) {
            return new Map(paths.filter((p) => p.endsWith('/profile/data')).map((p) => [p, { fcmTokens: { k: { token: `tok-${p.split('/')[3]}-xxxxxxxxxxxxxxxxxxxx`, updatedAt: Date.now(), platform: 'android' } } }]));
        },
        async runQuery(_parent, q) {
            if (q.from[0].collectionId === 'drivers_location') return [{ id: 'd1', data: { vehicleType: 'moto', serviceZoneId: 'tegucigalpa' } }];
            if (q.from[0].collectionId === 'trips') return [{ id: 't1', data: docs.get('artifacts/app/public/data/trips/t1').data, updateTime: 'u1' }];
            return [{ id: 'd2', data: { role: 'driver', vehicleType: 'moto', serviceZoneId: 'tegucigalpa' } }];
        },
        async patchDoc(path, patch, opts = {}) {
            if (opts.updateTime && opts.updateTime !== docs.get(path).updateTime) return false;
            patches.push(patch);
            const d = docs.get(path);
            docs.set(path, { data: { ...d.data, ...patch }, updateTime: `u${patches.length + 1}` });
            return true;
        },
    };
}

test('avisa una sola vez: la segunda pasada (cron) no repite', async () => {
    const fs = fakeFs({ ...baseTrip });
    const sent = [];
    const alerts = createTripAlerts({
        fs, appId: 'app',
        sendBatch: async (jobs) => { sent.push(...jobs); return jobs.map((j) => ({ driverId: j.driverId, sent: 1, tokens: j.tokens.length })); },
    });
    const r = await alerts.processTrip('t1');
    assert.equal(r.city, 2);
    assert.equal(r.pushed, 2);
    assert.deepEqual(sent.map((j) => j.driverId).sort(), ['d1', 'd2']);
    const final = fs.patches.at(-1);
    assert.equal(final.eligibleDriverAlertSent, true);
    assert.deepEqual(final.alertFcmOkDriverIds.sort(), ['d1', 'd2']);
    assert.deepEqual(await alerts.sweep(), []);
    assert.equal((await alerts.processTrip('t1')).skipped, 'nothing-to-do');
    assert.equal(sent.length, 2);
});

test('si otro proceso ya reclamó el viaje, no avisa', async () => {
    const fs = fakeFs({ ...baseTrip });
    const sent = [];
    const alerts = createTripAlerts({ fs, appId: 'app', sendBatch: async (jobs) => { sent.push(...jobs); return []; } });
    const snap = await fs.getDoc('artifacts/app/public/data/trips/t1');
    await fs.patchDoc('artifacts/app/public/data/trips/t1', { workerAlertClaimAtMs: Date.now() });
    const r = await alerts.processTrip('t1', { snap });
    assert.equal(r.skipped, 'nothing-to-do');
    assert.equal(sent.length, 0);
});

test('endpoint /v1/trips/notify-new pide sesión y deja el trabajo en segundo plano', async () => {
    const calls = [];
    const handler = createHandler({
        config: { origins: [] },
        verifyIdToken: async (t) => (t === 'good' ? { uid: 'u1' } : null),
        getRoleDoc: async () => null,
        processTripAlert: async (id) => { calls.push(id); return { ok: 1 }; },
    });
    const req = (auth, body) => new Request('https://x/v1/trips/notify-new', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body),
    });
    assert.equal((await handler(req(null, { tripId: 'abcdef12' }))).status, 401);
    assert.equal((await handler(req('good', { tripId: '../x' }))).status, 400);
    const waits = [];
    const res = await handler(req('good', { tripId: 'abcdef12', trip: { serviceType: 'moto', origin: 'Centro' } }), { waitUntil: (p) => waits.push(p) });
    assert.equal(res.status, 202);
    await Promise.all(waits);
    assert.deepEqual(calls, ['abcdef12']);
    assert.equal((await handler(req('good', { tripId: 'abcdef12' }))).status, 400);
});
