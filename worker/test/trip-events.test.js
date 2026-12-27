import test from 'node:test';
import assert from 'node:assert/strict';
import {
    pushStateOf, previousStateOf, planTripEventPushes, isTripParty, createTripEvents, sameState,
} from '../src/trip-events.js';
import { buildPushMessage } from '../src/fcm.js';
import { FsTimestamp } from '../src/firestore-rest.js';
import { createHandler } from '../src/handler.js';

const now = Date.now();
const base = {
    status: 'pending', serviceType: 'moto', clientId: 'cli1', price: 'L 80',
    createdAt: new FsTimestamp(now - 60000),
};
const types = (list) => list.map((p) => `${p.data.type}>${p.uid}`);

test('estado: viaje nuevo sin estado guardado arranca en «buscando»; viaje viejo toma el actual', () => {
    const fresh = { ...base, status: 'accepted', driverId: 'd1' };
    assert.equal(previousStateOf(fresh).s, 'pending');
    const old = { ...fresh, createdAt: new FsTimestamp(Date.parse('2026-11-01T00:00:00Z')) };
    assert.equal(previousStateOf(old).s, 'accepted');
    assert.ok(sameState(previousStateOf(old), pushStateOf(old)));
});

test('conductor aceptó → aviso al pasajero (mismo texto que el servidor viejo)', () => {
    const t = { ...base, status: 'accepted', driverId: 'd1', driverName: 'Juan Pérez' };
    const out = planTripEventPushes('trip123', previousStateOf(t), t);
    assert.deepEqual(types(out), ['trip_accepted>cli1']);
    assert.equal(out[0].title, '¡Conductor asignado!');
    assert.equal(out[0].body, 'Juan Pérez aceptó tu viaje y va en camino.');
    assert.equal(out[0].data.tripId, 'trip123');
});

test('oferta del conductor → pasajero; contraoferta del pasajero → conductor', () => {
    const bid = { ...base, driverBids: { d1: { price: 120, name: 'Ana López', at: now } } };
    const out1 = planTripEventPushes('t1', pushStateOf(base), bid);
    assert.deepEqual(types(out1), ['driver_bid>cli1']);
    assert.equal(out1[0].body, 'Ana ofrece L. 120 por tu viaje. Ábrelo para aceptar o negociar.');

    const counter = { ...base, driverBids: { d1: { price: 120, name: 'Ana', at: now, passengerCounterPrice: 100 } } };
    const out2 = planTripEventPushes('t1', pushStateOf(bid), counter);
    assert.deepEqual(types(out2), ['passenger_counter>d1']);
    assert.equal(out2[0].body, 'El pasajero ofrece L. 100. Acepta o pide más.');

    // Sin negociación activa no se avisa
    const off = { ...bid, negotiationEnabled: false };
    assert.equal(planTripEventPushes('t1', pushStateOf(base), off).length, 0);
});

test('llegó e inició; en envío de tienda avisa también al negocio y al cliente', () => {
    const acc = { ...base, status: 'accepted', driverId: 'd1' };
    const arr = { ...acc, driverArrived: true };
    assert.deepEqual(types(planTripEventPushes('t', pushStateOf(acc), arr)), ['trip_arrived>cli1']);
    const started = { ...arr, status: 'in_progress' };
    assert.deepEqual(types(planTripEventPushes('t', pushStateOf(arr), started)), ['trip_started>d1']);

    const deliv = { ...acc, serviceType: 'delivery', merchantId: 'm1', storeOrderId: 'o1', deliveryDetails: { storeName: 'Pupusas' } };
    const delivArr = { ...deliv, driverArrived: true };
    const o = planTripEventPushes('t', pushStateOf(deliv), delivArr);
    assert.deepEqual(types(o), ['trip_arrived>cli1', 'trip_arrived_store>m1']);
    assert.equal(o[0].title, '🏪 El repartidor llegó a Pupusas');
    const delivGo = { ...delivArr, status: 'in_progress' };
    assert.deepEqual(types(planTripEventPushes('t', pushStateOf(delivArr), delivGo)), ['trip_started>d1', 'trip_picked_up>cli1']);
    // «Llegó» tardío en viaje ya terminado: no se manda
    const done = { ...arr, status: 'completed' };
    assert.equal(planTripEventPushes('t', pushStateOf(acc), done).length, 0);
});

test('chat: solo el último mensaje, a la otra parte', () => {
    const acc = { ...base, status: 'accepted', driverId: 'd1', chat: [{ sender: 'cli1', text: 'hola' }] };
    const more = { ...acc, chat: [...acc.chat, { sender: 'd1', senderName: 'Juan', text: 'voy llegando' }] };
    const out = planTripEventPushes('t', pushStateOf(acc), more);
    assert.deepEqual(types(out), ['chat>cli1']);
    assert.equal(out[0].title, 'Juan');
    assert.equal(out[0].body, 'voy llegando');
    assert.equal(out[0].data.openChat, 'true');
    const m = buildPushMessage(out[0]);
    assert.equal(m.webpush.fcm_options.link, 'https://honduraite.com/');
    assert.equal(m.android.collapse_key, undefined);
});

test('cancelado: avisa a la otra parte según quién canceló', () => {
    const acc = { ...base, status: 'accepted', driverId: 'd1' };
    const byClient = { ...acc, status: 'cancelled', cancelledBy: 'cli1' };
    assert.deepEqual(types(planTripEventPushes('t', pushStateOf(acc), byClient)), ['trip_cancelled>d1']);
    const byDriver = { ...acc, status: 'cancelled', cancelledBy: 'd1' };
    const o = planTripEventPushes('t', pushStateOf(acc), byDriver);
    assert.deepEqual(types(o), ['trip_cancelled>cli1']);
    assert.equal(o[0].title, 'Tu conductor canceló el viaje');
    const byStaff = { ...acc, status: 'cancelled', cancelledBy: 'adm', cancelledByStaff: true, cancelReason: 'Prueba' };
    assert.deepEqual(types(planTripEventPushes('t', pushStateOf(acc), byStaff)), ['trip_cancelled>cli1', 'trip_cancelled>d1']);
    // Cancelado mientras buscaba: el pasajero sí recibe aviso si lo canceló staff
    const staffSearch = planTripEventPushes('t', pushStateOf(base), { ...base, status: 'cancelled', cancelledBy: 'adm', cancelledByStaff: true });
    assert.deepEqual(types(staffSearch), ['trip_cancelled>cli1']);
    // Cancelado por el pasajero mientras buscaba: sin aviso (igual que antes)
    assert.equal(planTripEventPushes('t', pushStateOf(base), { ...base, status: 'cancelled', cancelledBy: 'cli1' }).length, 0);
});

test('invitados no reciben push; partes del viaje', () => {
    const t = { ...base, clientId: 'guest_abc', status: 'accepted', driverId: 'd1' };
    assert.equal(planTripEventPushes('t', pushStateOf(base), t).length, 0);
    const bids = { ...base, driverBids: { d7: { price: 1 } }, candidateDriverIds: ['d8'] };
    assert.ok(isTripParty(bids, 'cli1'));
    assert.ok(isTripParty(bids, 'd7'));
    assert.ok(isTripParty(bids, 'd8'));
    assert.ok(!isTripParty(bids, 'intruso'));
});

function fakeFs(trip) {
    const state = { trip: { ...trip }, updateTime: 'v1', patches: [] };
    return {
        state,
        async getDoc() { return { id: 'trip123', data: state.trip, updateTime: state.updateTime }; },
        async batchGet(paths) {
            const m = new Map();
            paths.filter((p) => p.includes('/public/data/users/')).forEach((p) => {
                m.set(p, { fcmTokens: { tok: { token: `tok-${p.split('/').pop()}-abcdefghijklmnopqrstuvwxyz0123456789:APA91b_xxxxxxxxxxxxxxxx`, platform: 'android', updatedAtMs: Date.now() } } });
            });
            return m;
        },
        async patchDoc(_path, patch, opts = {}) {
            if (opts.updateTime && opts.updateTime !== state.updateTime) return false;
            state.patches.push(patch);
            state.trip = { ...state.trip, ...patch };
            state.updateTime = `v${state.patches.length + 1}`;
            return true;
        },
    };
}

test('procesar: avisa una vez, guarda el estado y no repite', async () => {
    const fs = fakeFs({ ...base, status: 'accepted', driverId: 'd1', driverName: 'Juan' });
    const sent = [];
    const ev = createTripEvents({ fs, appId: 'app', sendBatch: async (jobs) => { sent.push(...jobs); return jobs.map((j) => ({ driverId: j.driverId, sent: j.tokens.length })); } });
    const r1 = await ev.processTripEvent('trip123', { uid: 'd1' });
    assert.deepEqual(r1.events, ['trip_accepted>cli1']);
    assert.equal(sent.length, 1);
    assert.equal(fs.state.trip.workerPushState.s, 'accepted');
    const r2 = await ev.processTripEvent('trip123', { uid: 'cli1' });
    assert.equal(r2.skipped, 'no-change');
    assert.equal(sent.length, 1);
    const r3 = await ev.processTripEvent('trip123', { uid: 'intruso' });
    assert.equal(r3.skipped, 'not-party');
});

test('endpoint /v1/trips/notify-event pide sesión y pasa quién llama', async () => {
    const calls = [];
    const handler = createHandler({
        config: { origins: ['https://honduraite.com'] },
        verifyIdToken: async (tok) => (tok === 'good' ? { uid: 'u1', email: 'x@y.z' } : null),
        getRoleDoc: async () => ({}),
        processTripEvent: async (tripId, caller) => { calls.push([tripId, caller]); return { ok: 1 }; },
    });
    const req = (auth) => new Request('https://w/v1/trips/notify-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        body: JSON.stringify({ tripId: 'abcdef123' }),
    });
    assert.equal((await handler(req(''))).status, 401);
    const ok = await handler(req('good'));
    assert.equal(ok.status, 200);
    assert.deepEqual(calls, [['abcdef123', { uid: 'u1', staff: false }]]);
});

test('lista pública: pide sesión, quita tokens y vuelve timestamps', async () => {
    const { toWire } = await import('../src/public-data.js');
    assert.deepEqual(
        toWire({ name: 'Ana', fcmTokens: { a: 1 }, fcmToken: 'x', createdAt: new FsTimestamp(5), v: [{ t: new FsTimestamp(7) }] }),
        { name: 'Ana', createdAt: { __ts: 5 }, v: [{ t: { __ts: 7 } }] }
    );
    const handler = createHandler({
        config: { origins: [] },
        verifyIdToken: async (tok) => (tok === 'good' ? { uid: 'u1' } : null),
        getRoleDoc: async () => ({}),
        loadPublicDataset: async (name) => (name === 'drivers-roster' ? { at: 1, items: [] } : null),
    });
    const req = (auth, name) => new Request('https://w/v1/public/dataset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        body: JSON.stringify({ name }),
    });
    assert.equal((await handler(req('', 'drivers-roster'))).status, 401);
    assert.equal((await handler(req('good', 'drivers-roster'))).status, 200);
    assert.equal((await handler(req('good', 'otra'))).status, 404);
});
