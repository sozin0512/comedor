import test from 'node:test';
import assert from 'node:assert/strict';
import { createTripStore } from '../src/trip-store.js';
import { createTripHttp } from '../src/trip-http.js';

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
        if (q.includes("driver_id = ? AND status IN")) {
            const list = [...rows.values()].filter((r) => r.driver_id === args[0] && ['accepted', 'in_progress', 'scheduled'].includes(r.status));
            return { results: list };
        }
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

function httpFor(store, pushes) {
    return createTripHttp({
        store,
        verifyIdToken: async (token) => ({ uid: token }),
        notifyUser: async (uid, job) => { pushes.push({ uid, ...job }); },
    });
}

async function post(http, path, token, body) {
    return http(new Request(`https://w${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
    }), new Headers(), path);
}

test('el pasajero rechaza una oferta en D1 y las demás siguen', async () => {
    const store = createTripStore(memoryD1(), { now: () => 5000, newId: () => 't_multi' });
    await store.create({ origin: 'A', destination: 'B', priceNum: 80, suggestedPriceNum: 100, negotiationEnabled: true, serviceType: 'auto' }, { uid: 'pax' });
    await store.bid('t_multi', { uid: 'd1' }, { price: 90, name: 'Ana' });
    await store.bid('t_multi', { uid: 'd2' }, { price: 95, name: 'Luis' });
    const http = httpFor(store, []);
    const res = await post(http, '/v1/trips/t_multi/decline-bid', 'pax', { driverId: 'd1' });
    assert.equal(res.status, 200);
    const trip = (await res.json()).trip;
    assert.equal(trip.driverBids.d1, undefined);
    assert.equal(trip.driverBids.d2.price, 95);
});

test('elegir una oferta guarda PIN y avisa al ganador y a los demás', async () => {
    const store = createTripStore(memoryD1(), { now: () => 8000, newId: () => 't_pick' });
    await store.create({ origin: 'A', destination: 'B', priceNum: 80, suggestedPriceNum: 100, negotiationEnabled: true, serviceType: 'auto' }, { uid: 'pax' });
    await store.bid('t_pick', { uid: 'd1' }, { price: 90, name: 'Ana', phone: '9999', photo: 'foto', vehicleType: 'auto' });
    await store.bid('t_pick', { uid: 'd2' }, { price: 100, name: 'Luis' });
    const pushes = [];
    const http = httpFor(store, pushes);
    const res = await post(http, '/v1/trips/t_pick/take', 'pax', { driverId: 'd1' });
    assert.equal(res.status, 200);
    const trip = (await res.json()).trip;
    assert.equal(trip.status, 'accepted');
    assert.equal(trip.driverId, 'd1');
    assert.equal(trip.driverName, 'Ana');
    assert.equal(trip.driverPhone, '9999');
    assert.equal(String(trip.pin).length, 4);
    const win = pushes.find((p) => p.uid === 'd1');
    assert.equal(win.data.openDriver, 'true');
    assert.equal(win.data.type, 'trip_accepted');
    assert.equal(win.data.toneEvent, 'driver_bid_chosen');
    assert.equal(win.title, '🎉 ¡El cliente eligió tu oferta!');
    const other = pushes.find((p) => p.uid === 'd2');
    assert.equal(other.data.type, 'trip_taken_other');
    assert.equal(other.title, 'Viaje tomado');
});

test('si el conductor acepta la contraoferta, el pasajero recibe el aviso', async () => {
    const store = createTripStore(memoryD1(), { now: () => 9000, newId: () => 't_acc' });
    await store.create({ origin: 'A', destination: 'B', priceNum: 80, suggestedPriceNum: 100, negotiationEnabled: true, serviceType: 'auto' }, { uid: 'pax' });
    await store.bid('t_acc', { uid: 'd1' }, { price: 90, name: 'Ana' });
    await store.counter('t_acc', { uid: 'pax' }, 'd1', 85);
    const pushes = [];
    const http = httpFor(store, pushes);
    const res = await post(http, '/v1/trips/t_acc/accept', 'd1', { fields: { driverName: 'Ana' } });
    assert.equal(res.status, 200);
    const trip = (await res.json()).trip;
    assert.equal(trip.driverId, 'd1');
    assert.equal(String(trip.pin).length, 4);
    const pax = pushes.find((p) => p.uid === 'pax');
    assert.equal(pax.data.openPassenger, 'true');
    assert.equal(pax.data.type, 'trip_accepted');
    assert.equal(pax.title, '🚗 ¡Conductor en camino!');
    assert.match(pax.body, /Aceptó tu oferta de L\. 85/);
});

test('cada oferta al pasajero lleva el nombre del conductor y un tag propio', async () => {
    const store = createTripStore(memoryD1(), { now: () => 3000, newId: () => 't_bid' });
    await store.create({ origin: 'A', destination: 'B', priceNum: 80, suggestedPriceNum: 100, negotiationEnabled: true, serviceType: 'auto' }, { uid: 'pax' });
    const pushes = [];
    const http = httpFor(store, pushes);
    await post(http, '/v1/trips/t_bid/bid', 'd1', { price: 90, name: 'Ana' });
    await post(http, '/v1/trips/t_bid/bid', 'd2', { price: 95, name: 'Luis' });
    assert.equal(pushes.length, 2);
    assert.equal(pushes[0].title, '💰 Nueva oferta');
    assert.equal(pushes[0].body, 'Ana ofrece L. 90');
    assert.equal(pushes[0].data.tag, 'trip-bid-t_bid-d1');
    assert.equal(pushes[1].data.tag, 'trip-bid-t_bid-d2');
    assert.notEqual(pushes[0].data.tag, pushes[1].data.tag);
    await post(http, '/v1/trips/t_bid/counter', 'pax', { driverId: 'd1', price: 85 });
    const counter = pushes.find((p) => p.uid === 'd1' && p.data.type === 'passenger_counter');
    assert.equal(counter.title, '💬 Contraoferta del cliente');
    assert.equal(counter.data.openDriver, 'true');
});
