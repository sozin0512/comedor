/**
 * Cliente del viaje en D1: bandera, parche y mezcla de ofertas.
 *   node scripts/test-trip-cloud.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { tripBackendMode, plainTripValue, mergeOfferDocs, createTripCloud, driverPollDecision, isD1CloudTrip, firestoreMirrorDecision } = await loadEsm('../js/trip-cloud.js');

assert.equal(tripBackendMode({}), 'auto');
assert.equal(tripBackendMode({ tripBackend: 'firestore' }), 'firestore');
assert.equal(tripBackendMode({ tripBackend: 'cloudflare' }), 'cloudflare');
assert.equal(tripBackendMode({ tripBackend: 'otra' }), 'auto');

const plain = plainTripValue({
    acceptedAt: { _methodName: 'serverTimestamp' },
    offeredToDriverId: { _methodName: 'deleteField' },
    createdAt: { toMillis: () => 1234 },
    origin: 'Centro',
});
assert.deepEqual(plain.acceptedAt, { $ts: 1 });
assert.equal(plain.offeredToDriverId, null);
assert.equal(plain.createdAt, 1234);
assert.deepEqual(
    plainTripValue({ chat: { _methodName: 'arrayUnion', _elements: [{ text: 'hola', time: 1 }] } }).chat,
    { $arrayUnion: [{ text: 'hola', time: 1 }] }
);
assert.deepEqual(
    plainTripValue({ chat: { _methodName: 'arrayUnion', elements: [{ text: 'adios' }] } }).chat,
    { $arrayUnion: [{ text: 'adios' }] }
);
assert.deepEqual(
    plainTripValue({ declinedDriverIds: { methodName: 'arrayUnion', _elements: ['d1'] } }).declinedDriverIds,
    { $arrayUnion: ['d1'] }
);
assert.deepEqual(
    plainTripValue({ chat: { _methodName: 'arrayRemove', _elements: [{ id: 'm1' }] } }).chat,
    { $arrayRemove: [{ id: 'm1' }] }
);
assert.equal(plainTripValue({ chat: { _methodName: 'arrayUnion' } }).chat.$arrayUnion.length, 0);
assert.notEqual(plainTripValue({ chat: { _methodName: 'arrayUnion', _elements: [{ text: 'x' }] } }).chat, undefined);

const merged = mergeOfferDocs(
    [{ id: 'a', data: () => ({ id: 'a', from: 'fs' }) }, { id: 'b', data: () => ({ id: 'b' }) }],
    [{ id: 'a', backend: 'd1', from: 'd1' }, { id: 'c', backend: 'd1' }]
);
assert.deepEqual(merged.docs.map((d) => d.id).sort(), ['a', 'b', 'c']);
assert.equal(merged.docs.find((d) => d.id === 'a').data().from, 'd1');

const calls = [];
const cloud = createTripCloud({
    config: () => ({ tripBackend: 'auto', storageServiceUrl: 'https://worker.test' }),
    getToken: async () => 'tok',
    storage: { getItem: () => null, setItem: () => {} },
    fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method, auth: init.headers.Authorization, body: init.body });
        return {
            ok: true,
            json: async () => ({ trip: { id: 't_1', backend: 'd1', status: 'pending' }, trips: [] }),
        };
    },
});
assert.equal(cloud.enabled(), true);
assert.equal(cloud.isCloud('t_x'), false);
const trip = await cloud.create({ origin: 'A', destination: 'B', createdAt: { _methodName: 'serverTimestamp' } });
assert.equal(trip.id, 't_1');
assert.equal(cloud.isCloud('t_1'), true);
assert.match(calls[0].url, /\/v1\/trips$/);
assert.equal(calls[0].auth, 'Bearer tok');
assert.equal(JSON.parse(calls[0].body).trip.createdAt.$ts, 1);
assert.equal(cloud.mode(), 'auto');
assert.equal(driverPollDecision({ trip: { status: 'cancelled' } }).message, 'El pasajero canceló el viaje.');
assert.equal(driverPollDecision({ missing: true, cloudTrip: true }).leave, true);
assert.equal(driverPollDecision({ missing: true, cloudTrip: false }).leave, false);
assert.equal(driverPollDecision({ trip: { status: 'accepted' } }).leave, false);

assert.equal(isD1CloudTrip({ id: 't_abc', backend: 'd1' }), true);
assert.equal(isD1CloudTrip({ id: 't_abc' }), true);
assert.equal(isD1CloudTrip({ id: 'legacy1' }), false);
assert.equal(isD1CloudTrip({ id: 'legacy1' }, { isCloud: true }), true);
assert.deepEqual(
    firestoreMirrorDecision({ id: 't_abc', backend: 'd1', viewedBy: { a: 1 } }, { subscribedTripId: 't_abc' }),
    { ignoreFirestore: true, subscribeD1: false }
);
assert.deepEqual(
    firestoreMirrorDecision({ id: 't_abc', backend: 'd1' }, { subscribedTripId: '' }),
    { ignoreFirestore: true, subscribeD1: true }
);
assert.deepEqual(
    firestoreMirrorDecision({ id: 'legacy1', driverBids: { d1: { price: 90 } } }),
    { ignoreFirestore: false, subscribeD1: false }
);

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const config = fs.readFileSync(new URL('../js/config.js', import.meta.url), 'utf8');
assert.match(app, /hrTripCloud\.create/);
assert.match(app, /firestoreMirrorDecision/);
assert.match(app, /window\.currentActiveTripData = activeTrip/);
assert.match(app, /hrTripCloud\.accept/);
assert.match(app, /hrTripCloud\.cancel/);
assert.match(config, /tripBackend: 'auto'/);

console.log('ok');
