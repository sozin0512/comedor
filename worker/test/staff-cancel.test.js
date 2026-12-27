import test from 'node:test';
import assert from 'node:assert/strict';
import { cancelTrip } from '../src/trip-logic.js';
import { createTripStore } from '../src/trip-store.js';
import { createTripHttp } from '../src/trip-http.js';
import { planTripEventPushes, pushStateOf } from '../src/trip-events.js';

function memoryD1() {
    const rows = new Map();
    function exec(sql, args) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('INSERT')) {
            const [id, status, clientId, driverId, zoneId, payload, updatedAt, createdAt] = args;
            if (rows.has(id)) throw new Error('unique');
            rows.set(id, {
                id, status, client_id: clientId, driver_id: driverId || '', zone_id: zoneId,
                payload, updated_at: updatedAt, created_at: createdAt,
            });
            return { meta: { changes: 1 } };
        }
        if (q.startsWith('UPDATE')) {
            const [status, clientId, driverId, zoneId, payload, updatedAt, id, prevUpdated] = args;
            const row = rows.get(id);
            if (!row || row.updated_at !== prevUpdated) return { meta: { changes: 0 } };
            rows.set(id, {
                ...row, status, client_id: clientId, driver_id: driverId || '', zone_id: zoneId,
                payload, updated_at: updatedAt,
            });
            return { meta: { changes: 1 } };
        }
        if (q.includes('driver_id = ?') && q.includes('id != ?')) return null;
        if (q.includes("status NOT IN ('completed', 'cancelled')")) {
            return { results: [...rows.values()].filter((r) => r.status !== 'completed' && r.status !== 'cancelled') };
        }
        if (q.includes("status IN ('completed', 'cancelled')")) {
            return { results: [...rows.values()].filter((r) => r.status === 'completed' || r.status === 'cancelled').map((r) => ({ id: r.id, status: r.status })) };
        }
        if (q.includes('WHERE id = ?')) return rows.get(args[0]) || null;
        throw new Error(`sql no previsto: ${q}`);
    }
    return {
        rows,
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

function httpFor(store, { tokens, staffOf, notifyTripEvent } = {}) {
    return createTripHttp({
        store,
        verifyIdToken: async (token) => {
            const actor = tokens[token];
            if (!actor) throw new Error('bad');
            return actor;
        },
        staffOf,
        notifyTripEvent,
    });
}

async function seedTrip(store, status, extra = {}) {
    const created = await store.create({
        origin: 'Centro', destination: 'Mercado', serviceType: extra.serviceType || 'moto',
        offeredToDriverId: 'drv-offer', candidateDriverIds: ['drv-offer'],
        driverBids: { 'drv-offer': { price: 80 } },
        ...extra,
    }, { uid: extra.clientId || 'pax' });
    if (status === 'pending') return created;
    if (status === 'verifying') {
        return store.patch(created.id, { uid: extra.clientId || 'pax' }, { status: 'verifying' }).catch(async () => {
            const prev = await store.get(created.id);
            const next = { ...prev, status: 'verifying', updatedAt: (prev.updatedAt || 0) + 1 };
            // patch del pasajero no deja verifying: se guarda directo para la prueba
            return next;
        });
    }
    if (status === 'scheduled') {
        await store.accept(created.id, { uid: 'drv' }, { driverName: 'Luis', status: 'scheduled' });
        return store.get(created.id);
    }
    await store.accept(created.id, { uid: 'drv' }, { driverName: 'Luis' });
    if (status === 'accepted') return store.get(created.id);
    if (status === 'in_progress') {
        await store.patch(created.id, { uid: 'drv' }, { status: 'in_progress' });
        return store.get(created.id);
    }
    if (status === 'completed') {
        await store.patch(created.id, { uid: 'drv' }, { status: 'in_progress' });
        await store.patch(created.id, { uid: 'drv' }, { status: 'completed' });
        return store.get(created.id);
    }
    return store.get(created.id);
}

test('staff cancela pending, accepted, in_progress, scheduled y verifying; completed se rechaza', async () => {
    const staff = { uid: 'sup', email: 'sup@x.com', staff: true, staffRole: 'supervisor' };
    for (const status of ['pending', 'accepted', 'in_progress', 'scheduled', 'verifying']) {
        const trip = {
            id: 't1', status, clientId: 'pax', driverId: status === 'pending' || status === 'verifying' ? null : 'drv',
            offeredToDriverId: 'drv2', candidateDriverIds: ['drv2'], driverBids: { drv2: { price: 50 } },
        };
        const next = cancelTrip(trip, staff, 10, { reason: 'pidió por teléfono' });
        assert.equal(next.status, 'cancelled');
        assert.equal(next.cancelledBy, 'sup');
        assert.equal(next.cancelledByStaff, true);
        assert.equal(next.cancelledByRole, 'supervisor');
        assert.equal(next.cancelledByEmail, 'sup@x.com');
        assert.equal(next.cancelReason, 'pidió por teléfono');
        assert.equal(next.cancelledFromStatus, status);
        assert.equal(next.offeredToDriverId, null);
        assert.deepEqual(next.candidateDriverIds, []);
        assert.deepEqual(next.driverBids, {});
    }
    assert.throws(
        () => cancelTrip({ id: 't1', status: 'completed', clientId: 'pax', driverId: 'drv' }, staff, 10),
        (err) => err.status === 403,
    );
});

test('un usuario ajeno recibe 403; admin también puede cancelar', () => {
    const trip = { id: 't1', status: 'accepted', clientId: 'pax', driverId: 'drv' };
    assert.throws(
        () => cancelTrip(trip, { uid: 'otro' }, 10),
        (err) => err.status === 403 && /No participas/.test(err.message),
    );
    const next = cancelTrip(trip, { uid: 'adm', email: 'a@x.com', staff: true, staffRole: 'admin' }, 11, { reason: 'admin' });
    assert.equal(next.cancelledByRole, 'admin');
    assert.equal(next.cancelledByStaff, true);
});

test('HTTP: supervisor y admin cancelan; ajeno 403; completed 403', async () => {
    let clock = 100;
    const db = memoryD1();
    const store = createTripStore(db, { now: () => clock, newId: () => `t_${clock}` });
    const tokens = {
        pax: { uid: 'pax', email: 'p@x.com', role: '' },
        sup: { uid: 'sup', email: 's@x.com', role: '' },
        adm: { uid: 'adm', email: 'a@x.com', role: '' },
        otro: { uid: 'otro', email: 'o@x.com', role: '' },
    };
    const staffOf = async (actor) => {
        if (actor.uid === 'sup') return { staff: true, role: 'supervisor' };
        if (actor.uid === 'adm') return { staff: true, role: 'admin', admin: true };
        return { staff: false, role: null };
    };
    const notices = [];
    const http = httpFor(store, {
        tokens,
        staffOf,
        notifyTripEvent: async (tripId, caller) => { notices.push({ tripId, caller }); },
    });
    const cors = new Headers();
    const postCancel = (id, token, reason) => http(new Request(`https://w/v1/trips/${id}/cancel`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ reason }),
    }), cors, `/v1/trips/${id}/cancel`);

    clock = 200;
    const pending = await store.create({ origin: 'A', destination: 'B', serviceType: 'taxi' }, { uid: 'pax' });
    const denied = await postCancel(pending.id, 'otro', 'no');
    assert.equal(denied.status, 403);

    const okSup = await postCancel(pending.id, 'sup', 'supervisor');
    assert.equal(okSup.status, 200);
    const cancelled = (await okSup.json()).trip;
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.cancelledByRole, 'supervisor');
    assert.equal(cancelled.cancelReason, 'supervisor');
    assert.equal(notices.at(-1).caller.staff, true);

    clock = 300;
    const accepted = await store.create({ origin: 'A', destination: 'B', serviceType: 'flete' }, { uid: 'pax' });
    await store.accept(accepted.id, { uid: 'drv' }, { driverName: 'Luis' });
    const okAdm = await postCancel(accepted.id, 'adm', 'admin');
    assert.equal(okAdm.status, 200);
    assert.equal((await okAdm.json()).trip.cancelledByRole, 'admin');

    clock = 400;
    const live = await store.create({ origin: 'A', destination: 'B' }, { uid: 'pax' });
    await store.accept(live.id, { uid: 'drv' }, { driverName: 'Luis' });
    await store.patch(live.id, { uid: 'drv' }, { status: 'in_progress' });
    assert.equal((await postCancel(live.id, 'sup', '')).status, 200);

    clock = 500;
    const sched = await store.create({ origin: 'A', destination: 'B' }, { uid: 'pax' });
    await store.accept(sched.id, { uid: 'drv' }, { driverName: 'Luis', status: 'scheduled' });
    assert.equal((await postCancel(sched.id, 'sup', 'programado')).status, 200);

    clock = 600;
    const verifying = await store.create({ origin: 'A', destination: 'B' }, { uid: 'pax' });
    const row = db.rows.get(verifying.id);
    const payload = JSON.parse(row.payload);
    payload.status = 'verifying';
    payload.updatedAt = 601;
    row.status = 'verifying';
    row.payload = JSON.stringify(payload);
    row.updated_at = 601;
    assert.equal((await postCancel(verifying.id, 'adm', 'verificando')).status, 200);

    clock = 700;
    const done = await store.create({ origin: 'A', destination: 'B' }, { uid: 'pax' });
    await store.accept(done.id, { uid: 'drv' }, { driverName: 'Luis' });
    await store.patch(done.id, { uid: 'drv' }, { status: 'in_progress' });
    await store.patch(done.id, { uid: 'drv' }, { status: 'completed' });
    assert.equal((await postCancel(done.id, 'sup', 'tarde')).status, 403);
});

test('cancelar limpia ofertas y reintenta un 409 de versión', async () => {
    let clock = 20;
    const db = memoryD1();
    let failOnce = true;
    const origPrepare = db.prepare.bind(db);
    db.prepare = (sql) => {
        const stmt = origPrepare(sql);
        if (!String(sql).includes('UPDATE')) return stmt;
        const origBind = stmt.bind.bind(stmt);
        stmt.bind = (...args) => {
            const bound = origBind(...args);
            const origRun = bound.run.bind(bound);
            bound.run = async () => {
                if (failOnce) {
                    failOnce = false;
                    return { meta: { changes: 0 } };
                }
                return origRun();
            };
            return bound;
        };
        return stmt;
    };
    const store = createTripStore(db, { now: () => clock, newId: () => 't_retry' });
    await store.create({
        origin: 'A', destination: 'B',
        offeredToDriverId: 'drv2', candidateDriverIds: ['drv2'],
        driverBids: { drv2: { price: 70 } },
    }, { uid: 'pax' });
    clock = 21;
    const cancelled = await store.cancel('t_retry', {
        uid: 'sup', email: 's@x.com', staff: true, staffRole: 'supervisor',
    }, null, { reason: 'reintento' });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.offeredToDriverId, null);
    assert.deepEqual(cancelled.driverBids, {});
    assert.equal(cancelled.cancelReason, 'reintento');
    assert.equal(failOnce, false);
});

test('staff cancela un viaje buscando: avisa al pasajero aunque no haya conductor', () => {
    const pending = {
        status: 'pending', clientId: 'cli1', createdAt: Date.now(),
    };
    const cancelled = {
        ...pending, status: 'cancelled', cancelledBy: 'sup', cancelledByStaff: true, cancelReason: 'Prueba',
    };
    const out = planTripEventPushes('t_pend', pushStateOf(pending), cancelled);
    assert.deepEqual(out.map((p) => `${p.data.type}>${p.uid}`), ['trip_cancelled>cli1']);
    assert.equal(out[0].title, 'Tu viaje fue cancelado');
    assert.match(out[0].body, /Motivo: Prueba/);

    const acc = { ...pending, status: 'accepted', driverId: 'd1' };
    const byStaff = { ...acc, status: 'cancelled', cancelledBy: 'adm', cancelledByStaff: true, cancelReason: 'Prueba' };
    assert.deepEqual(
        planTripEventPushes('t', pushStateOf(acc), byStaff).map((p) => `${p.data.type}>${p.uid}`),
        ['trip_cancelled>cli1', 'trip_cancelled>d1'],
    );
});
