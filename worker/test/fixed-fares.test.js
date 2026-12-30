import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixedFaresStore, validateFixedFares } from '../src/fixed-fares-store.js';
import { createFixedFaresHttp } from '../src/fixed-fares-http.js';
import { FIXED_FARES_SEED } from '../src/fixed-fares-seed.js';
import { JOSUE_UID } from '../src/verification-access.js';

function memoryD1() {
    const rows = new Map();
    const staff = new Map([
        ['sup', { uid: 'sup', email: 's@x.com', role: 'supervisor' }],
    ]);
    function exec(sql, args) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX')) {
            return { meta: { changes: 0 } };
        }
        if (q.includes('FROM staff_allow')) {
            const [uid, email] = args;
            return [...staff.values()].find((s) => s.uid === uid || s.email === email) || null;
        }
        if (q.includes('FROM fixed_fares WHERE id')) return rows.get(args[0]) || null;
        if (q.startsWith('INSERT INTO fixed_fares')) {
            const [id, payload, updatedBy, email, updatedAt] = args;
            rows.set(id, {
                id, payload, updated_by: updatedBy, updated_by_email: email, updated_at: updatedAt,
            });
            return { meta: { changes: 1 } };
        }
        throw new Error(q);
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

function tokens() {
    return async (token) => {
        if (token === 'admin') return { uid: JOSUE_UID, email: 'josuesoza0513@gmail.com', role: 'admin' };
        if (token === 'sup') return { uid: 'sup', email: 's@x.com', role: 'supervisor' };
        if (token === 'pax') return { uid: 'pax', email: 'p@x.com', role: '' };
        throw new Error('bad token');
    };
}

test('D1 vacío siembra y sirve la configuración vigente', async () => {
    const d1 = memoryD1();
    const store = createFixedFaresStore(d1, { now: () => 5000 });
    const first = await store.get();
    assert.equal(first.source, 'seed');
    assert.equal(first.fixedFares.minFare, 33.63);
    assert.equal(first.fixedFares.serviceRates.economico.perKm, 15.97);
    assert.equal(first.fixedFares.serviceRates.moto.perKm, 9.41);
    assert.equal(first.fixedFares.nightSurchargeEnabled, false);
    assert.equal(first.fixedFares.categoryUplifts.taxi_vip, 14.98);
    assert.equal(first.fixedFares.routes[0].price, 400);
    const second = await store.get();
    assert.equal(second.source, 'd1');
    assert.equal(second.fixedFares.minFare, FIXED_FARES_SEED.minFare);
});

test('GET público lee D1 con caché corta', async () => {
    const d1 = memoryD1();
    const store = createFixedFaresStore(d1, { now: () => 1 });
    const http = createFixedFaresHttp({ store, db: d1, verifyIdToken: tokens() });
    const res = await http(new Request('https://x/v1/settings/fixed-fares'), {}, '/v1/settings/fixed-fares');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Cache-Control') || '', /max-age=30/);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.fixedFares.serviceRates.auto.base, 0);
    assert.equal(body.fixedFares.places.find((p) => p.id === 'cipreses').fixedPrice, 500);
});

test('el admin guarda y queda quién y cuándo', async () => {
    const d1 = memoryD1();
    const store = createFixedFaresStore(d1, { now: () => 9000 });
    const http = createFixedFaresHttp({ store, db: d1, verifyIdToken: tokens() });
    const next = {
        ...FIXED_FARES_SEED,
        minFare: 40,
        serviceRates: { ...FIXED_FARES_SEED.serviceRates, moto: { base: 0, perKm: 10 } },
    };
    const saved = await http(new Request('https://x/v1/settings/fixed-fares', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fixedFares: next }),
    }), {}, '/v1/settings/fixed-fares');
    assert.equal(saved.status, 200);
    const body = await saved.json();
    assert.equal(body.fixedFares.minFare, 40);
    assert.equal(body.updatedBy, JOSUE_UID);
    assert.equal(body.updatedAt, 9000);
    const read = await store.get();
    assert.equal(read.source, 'd1');
    assert.equal(read.fixedFares.serviceRates.moto.perKm, 10);
    assert.equal(read.updatedByEmail, 'josuesoza0513@gmail.com');
});

test('supervisor y pasajero reciben 403; sin sesión 401', async () => {
    const d1 = memoryD1();
    const store = createFixedFaresStore(d1);
    const http = createFixedFaresHttp({ store, db: d1, verifyIdToken: tokens() });
    const payload = JSON.stringify({ fixedFares: FIXED_FARES_SEED });
    const sup = await http(new Request('https://x/v1/settings/fixed-fares', {
        method: 'POST',
        headers: { Authorization: 'Bearer sup', 'Content-Type': 'application/json' },
        body: payload,
    }), {}, '/v1/settings/fixed-fares');
    assert.equal(sup.status, 403);
    const pax = await http(new Request('https://x/v1/settings/fixed-fares', {
        method: 'POST',
        headers: { Authorization: 'Bearer pax', 'Content-Type': 'application/json' },
        body: payload,
    }), {}, '/v1/settings/fixed-fares');
    assert.equal(pax.status, 403);
    const anon = await http(new Request('https://x/v1/settings/fixed-fares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
    }), {}, '/v1/settings/fixed-fares');
    assert.equal(anon.status, 401);
});

test('la escritura rechaza una forma inválida', async () => {
    assert.throws(() => validateFixedFares(null), (err) => err.status === 400);
    assert.throws(() => validateFixedFares({ minFare: 10 }), (err) => err.status === 400);
    assert.throws(
        () => validateFixedFares({ serviceRates: { auto: { base: -1, perKm: 15 } } }),
        (err) => err.status === 400
    );
    const d1 = memoryD1();
    const store = createFixedFaresStore(d1);
    const http = createFixedFaresHttp({ store, db: d1, verifyIdToken: tokens() });
    const bad = await http(new Request('https://x/v1/settings/fixed-fares', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fixedFares: { serviceRates: { auto: { base: 'x', perKm: 1 } } } }),
    }), {}, '/v1/settings/fixed-fares');
    assert.equal(bad.status, 400);
});
