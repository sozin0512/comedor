import test from 'node:test';
import assert from 'node:assert/strict';
import { createTripStore } from '../src/trip-store.js';
import { createTripHttp, matchTripRoute } from '../src/trip-http.js';

function memoryD1() {
    const rows = new Map();
    function exec(sql, args, mode) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('INSERT')) {
            const [id, status, clientId, driverId, zoneId, payload, updatedAt, createdAt] = args;
            if (rows.has(id)) throw new Error('unique');
            rows.set(id, {
                id, status, client_id: clientId, driver_id: driverId, zone_id: zoneId,
                payload, updated_at: updatedAt, created_at: createdAt,
            });
            return { meta: { changes: 1 } };
        }
        if (q.startsWith('UPDATE')) {
            const [status, clientId, driverId, zoneId, payload, updatedAt, id, prevUpdated] = args;
            const row = rows.get(id);
            if (!row || row.updated_at !== prevUpdated) return { meta: { changes: 0 } };
            rows.set(id, {
                ...row, status, client_id: clientId, driver_id: driverId, zone_id: zoneId,
                payload, updated_at: updatedAt,
            });
            return { meta: { changes: 1 } };
        }
        if (q.includes('driver_id = ?') && q.includes('id != ?')) {
            const [driverId, exceptId] = args;
            return [...rows.values()].find((r) => r.driver_id === driverId
                && (r.status === 'accepted' || r.status === 'in_progress')
                && r.id !== exceptId) || null;
        }
        if (q.includes("status NOT IN ('completed', 'cancelled')")) {
            const list = [...rows.values()]
                .filter((r) => r.status !== 'completed' && r.status !== 'cancelled')
                .sort((a, b) => b.updated_at - a.updated_at);
            return { results: list };
        }
        if (q.includes("status IN ('completed', 'cancelled')")) {
            const list = [...rows.values()]
                .filter((r) => r.status === 'completed' || r.status === 'cancelled')
                .sort((a, b) => b.updated_at - a.updated_at)
                .map((r) => ({ id: r.id, status: r.status }));
            return { results: list };
        }
        if (q.includes("driver_id = ''")) {
            const list = [...rows.values()]
                .filter((r) => (r.status === 'pending' || r.status === 'scheduled') && r.driver_id === '')
                .sort((a, b) => b.created_at - a.created_at);
            return { results: list };
        }
        if (q.includes('WHERE id = ?')) {
            return rows.get(args[0]) || null;
        }
        throw new Error(`sql no previsto: ${q}`);
    }
    return {
        prepare(sql) {
            return {
                bind(...args) {
                    return {
                        run: async () => exec(sql, args, 'run'),
                        first: async () => exec(sql, args, 'first'),
                        all: async () => exec(sql, args, 'all'),
                    };
                },
            };
        },
    };
}

test('la ruta de avisos no se confunde con un viaje', () => {
    assert.equal(matchTripRoute('/v1/trips/notify-new'), null);
    assert.equal(matchTripRoute('/v1/trips/notify-event'), null);
    assert.deepEqual(matchTripRoute('/v1/trips'), { id: '', action: '' });
    assert.deepEqual(matchTripRoute('/v1/trips/t_ab/cancel'), { id: 't_ab', action: 'cancel' });
    assert.deepEqual(matchTripRoute('/v1/trips/t_ab/ws'), { id: 't_ab', action: 'ws' });
});

test('crear, aceptar en cadena, llegar, iniciar, cancelar', async () => {
    let clock = 1_000;
    const store = createTripStore(memoryD1(), { now: () => clock, newId: () => 't_uno' });
    const pax = { uid: 'pax' };
    const drv = { uid: 'cecilio' };
    clock = 2_000;
    const created = await store.create({
        origin: 'El centro', destination: 'El mercado', serviceZoneId: 'comayagua', price: 'L 40',
    }, pax);
    assert.equal(created.status, 'pending');
    assert.equal(created.backend, 'd1');
    assert.equal(created.clientId, 'pax');

    const other = createTripStore(memoryD1(), { now: () => clock });
    await other.create({ origin: 'A', destination: 'B' }, { uid: 'otro' });

    clock = 3_000;
    const accepted = await store.accept('t_uno', drv, {
        driverName: 'cecilio',
        driverFinishingOtherTrip: true,
        driverBusyOnTripId: 'viaje-firestore',
        status: 'accepted',
    });
    assert.equal(accepted.status, 'accepted');
    assert.equal(accepted.driverFinishingOtherTrip, true);
    assert.equal(accepted.driverBusyOnTripId, 'viaje-firestore');
    assert.equal((await store.listPending()).length, 0);

    clock = 4_000;
    const arrived = await store.patch('t_uno', drv, { driverArrived: true, driverLiveLat: 14.1 });
    assert.equal(arrived.driverArrived, true);
    assert.equal(arrived.driverLiveLat, undefined);

    clock = 5_000;
    const started = await store.patch('t_uno', drv, { status: 'in_progress' });
    assert.equal(started.status, 'in_progress');

    await assert.rejects(() => store.patch('t_uno', pax, { status: 'completed' }), (err) => err.status === 403);

    clock = 6_000;
    const cancelled = await store.cancel('t_uno', pax);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.cancelledFromStatus, 'in_progress');
    await assert.rejects(() => store.cancel('t_uno', pax), (err) => err.status === 403);
});

test('el segundo viaje del conductor queda marcado en otro viaje', async () => {
    let n = 0;
    const store = createTripStore(memoryD1(), { now: () => 10 + n, newId: () => `t_${++n}` });
    await store.create({ origin: 'A', destination: 'B' }, { uid: 'pax1' });
    await store.accept('t_1', { uid: 'cecilio' }, { driverName: 'cecilio' });
    await store.create({ origin: 'C', destination: 'D' }, { uid: 'pax2' });
    const queued = await store.accept('t_2', { uid: 'cecilio' }, { driverName: 'cecilio' });
    assert.equal(queued.driverFinishingOtherTrip, true);
    assert.equal(queued.driverBusyOnTripId, 't_1');
});

test('cancelar un viaje que solo estaba en Firestore deja la fila cancelada', async () => {
    const store = createTripStore(memoryD1(), { now: () => 80 });
    const cancelled = await store.cancel('fsTrip1', { uid: 'pax' }, {
        clientId: 'pax', driverId: 'drv', status: 'accepted', origin: 'Centro', destination: 'Mercado',
    });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.cancelledBy, 'pax');
    assert.equal((await store.get('fsTrip1')).status, 'cancelled');
    await assert.rejects(
        () => store.cancel('otro', { uid: 'ajeno' }, { clientId: 'pax', driverId: 'drv' }),
        (err) => err.status === 404
    );
});

test('HTTP: sin sesión no crea, y el pasajero lee el suyo', async () => {
    const store = createTripStore(memoryD1(), { now: () => 50, newId: () => 't_http' });
    const http = createTripHttp({
        store,
        verifyIdToken: async (token) => {
            if (token !== 'ok') throw new Error('bad');
            return { uid: 'pax' };
        },
    });
    const cors = new Headers();
    const anon = await http(new Request('https://w/v1/trips', { method: 'POST', body: '{}' }), cors, '/v1/trips');
    assert.equal(anon.status, 401);
    const created = await http(new Request('https://w/v1/trips', {
        method: 'POST',
        headers: { authorization: 'Bearer ok' },
        body: JSON.stringify({ trip: { origin: 'A', destination: 'B' } }),
    }), cors, '/v1/trips');
    assert.equal(created.status, 200);
    const got = await http(new Request('https://w/v1/trips/t_http', {
        headers: { authorization: 'Bearer ok' },
    }), cors, '/v1/trips/t_http');
    const body = await got.json();
    assert.equal(body.trip.destination, 'B');
    const pending = await http(new Request('https://w/v1/trips?bucket=pending', {
        headers: { authorization: 'Bearer ok' },
    }), cors, '/v1/trips');
    assert.equal((await pending.json()).trips.length, 1);
});
