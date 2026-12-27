import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../src/handler.js';
import { normalizePhoneKey, phoneVariants } from '../src/phone-normalize.js';
import { createPhoneAuthStore, createMemoryRateLimiter } from '../src/phone-auth-store.js';
import { createPhoneAuthHttp } from '../src/phone-auth-http.js';
import { createFirebasePhoneLookup } from '../src/phone-auth-firebase.js';

function memoryD1() {
    const index = new Map();
    const rate = new Map();
    const verifications = new Map();
    function exec(sql, args) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX') || q.startsWith('DELETE FROM auth_phone_rate')) {
            return { meta: { changes: 0 } };
        }
        if (q.includes('FROM auth_phone_index WHERE phone_key')) return index.get(args[0]) || null;
        if (q.startsWith('INSERT INTO auth_phone_index')) {
            const [phoneKey, email, uid, source, updatedAt] = args;
            const prev = index.get(phoneKey);
            if (prev?.uid && uid && prev.uid !== uid) return { meta: { changes: 0 } };
            index.set(phoneKey, {
                phone_key: phoneKey, email, uid: uid || prev?.uid || '', source, updated_at: updatedAt,
            });
            return { meta: { changes: 1 } };
        }
        if (q.includes('FROM verifications WHERE phone IN')) {
            const hits = [...verifications.values()].filter((r) => args.includes(r.phone));
            return { results: hits };
        }
        if (q.includes('FROM verifications WHERE uid')) return verifications.get(args[0]) || null;
        if (q.includes('FROM auth_phone_rate WHERE key')) return rate.get(args[0]) || null;
        if (q.startsWith('INSERT INTO auth_phone_rate')) {
            rate.set(args[0], { window_start: args[1], hits: args[2] });
            return { meta: { changes: 1 } };
        }
        throw new Error(q);
    }
    return {
        verifications,
        index,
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

function cors() {
    return new Headers();
}

async function call(handler, { path, body, token, ip = '1.1.1.1' }) {
    const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await handler(new Request(`https://honduraite-storage.test${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body ?? {}),
    }), cors(), path);
    const json = await res.json();
    return { status: res.status, json };
}

test('normaliza teléfonos hondureños de 8 dígitos, 504 y +504', () => {
    assert.equal(normalizePhoneKey('9999-8888'), '50499998888');
    assert.equal(normalizePhoneKey('50499998888'), '50499998888');
    assert.equal(normalizePhoneKey('+504 9999-8888'), '50499998888');
    assert.equal(normalizePhoneKey('0050499998888'), '50499998888');
    assert.ok(phoneVariants('50499998888').includes('99998888'));
    assert.ok(phoneVariants('50499998888').includes('+504 9999-8888'));
});

test('D1 encuentra el correo y no pisa el teléfono de otro uid', async () => {
    const db = memoryD1();
    const store = createPhoneAuthStore(db, { now: () => 1000 });
    assert.equal(await store.upsert({ phoneKey: '50499998888', email: 'Ana@Mail.com', uid: 'u1', source: 'sync' }), true);
    const hit = await store.getByPhone('50499998888');
    assert.equal(hit.email, 'ana@mail.com');
    assert.equal(await store.upsert({ phoneKey: '50499998888', email: 'otro@mail.com', uid: 'u2', source: 'sync' }), false);
    assert.equal((await store.getByPhone('50499998888')).email, 'ana@mail.com');
});

test('el límite por teléfono corta al noveno intento', async () => {
    const db = memoryD1();
    let now = 1_000_000;
    const store = createPhoneAuthStore(db, { now: () => now });
    for (let i = 0; i < 8; i += 1) {
        assert.equal(await store.rateHit('ph:50499998888', 8), true);
    }
    assert.equal(await store.rateHit('ph:50499998888', 8), false);
    now += 11 * 60 * 1000;
    assert.equal(await store.rateHit('ph:50499998888', 8), true);
});

test('resolve-phone: D1, no encontrado, 503 si Firebase no concluye, y rate limit', async () => {
    const db = memoryD1();
    const store = createPhoneAuthStore(db, { now: () => 5_000_000 });
    await store.upsert({ phoneKey: '50499998888', email: 'ana@gmail.com', uid: 'u1', source: 'sync' });

    const firebase = {
        resolve: async (phoneKey) => {
            if (phoneKey === '50491111111') return { found: false, incomplete: true };
            if (phoneKey === '50492222222') return { found: true, email: 'beto@gmail.com', uid: 'u2' };
            return { found: false, incomplete: false };
        },
        profilePhoneKey: async () => ({ phoneKey: '', incomplete: false }),
        authPhoneKey: async () => ({ phoneKey: '', email: '', incomplete: false }),
    };

    const http = createPhoneAuthHttp({
        store,
        firebase,
        verifyIdToken: async (token) => (token === 'u2' ? { uid: 'u2', email: 'beto@gmail.com' } : null),
        memoryHit: createMemoryRateLimiter({ now: () => 5_000_000 }),
    });

    const found = await call(http, { path: '/v1/auth/resolve-phone', body: { phone: '+504 9999-8888' } });
    assert.equal(found.status, 200);
    assert.deepEqual(found.json, { ok: true, found: true, email: 'ana@gmail.com' });

    const missing = await call(http, { path: '/v1/auth/resolve-phone', body: { phone: '93333333' }, ip: '2.2.2.2' });
    assert.equal(missing.status, 200);
    assert.deepEqual(missing.json, { ok: true, found: false });

    const down = await call(http, { path: '/v1/auth/resolve-phone', body: { phone: '91111111' }, ip: '3.3.3.3' });
    assert.equal(down.status, 503);
    assert.equal(down.json.ok, false);
    assert.equal(down.json.found, undefined);

    const cached = await call(http, { path: '/v1/auth/resolve-phone', body: { phone: '92222222' }, ip: '4.4.4.4' });
    assert.equal(cached.json.email, 'beto@gmail.com');
    assert.equal((await store.getByPhone('50492222222')).email, 'beto@gmail.com');

    let limited = null;
    for (let i = 0; i < 9; i += 1) {
        limited = await call(http, { path: '/v1/auth/resolve-phone', body: { phone: '99998888' }, ip: '9.9.9.9' });
    }
    assert.equal(limited.status, 429);
    assert.equal(limited.json.error, 'rate-limited');
});

test('sync-phone exige sesión y que el teléfono sea del perfil', async () => {
    const db = memoryD1();
    db.verifications.set('u2', { uid: 'u2', email: 'beto@gmail.com', phone: '9222-2222' });
    const store = createPhoneAuthStore(db);
    const http = createPhoneAuthHttp({
        store,
        firebase: {
            resolve: async () => ({ found: false, incomplete: false }),
            profilePhoneKey: async (uid) => ({ phoneKey: uid === 'u3' ? '50493333333' : '', incomplete: false }),
            authPhoneKey: async () => ({ phoneKey: '', email: '', incomplete: false }),
        },
        verifyIdToken: async (token) => {
            if (token === 'u2') return { uid: 'u2', email: 'beto@gmail.com' };
            if (token === 'u3') return { uid: 'u3', email: 'carla@gmail.com' };
            return null;
        },
    });

    assert.equal((await call(http, { path: '/v1/auth/sync-phone', body: { phone: '92222222' } })).status, 401);

    const stolen = await call(http, { path: '/v1/auth/sync-phone', token: 'u2', body: { phone: '93333333' } });
    assert.equal(stolen.status, 403);

    const ok = await call(http, { path: '/v1/auth/sync-phone', token: 'u2', body: { phone: '9222-2222' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.synced, true);
    assert.equal((await store.getByPhone('50492222222')).email, 'beto@gmail.com');

    const profile = await call(http, { path: '/v1/auth/sync-phone', token: 'u3', body: { phone: '93333333' } });
    assert.equal(profile.status, 200);
    assert.equal((await store.getByPhone('50493333333')).uid, 'u3');
});

test('si Firestore da 429, Auth todavía puede resolver y no se marca como no encontrado', async () => {
    const fs = {
        async getDoc() { throw new Error('firestore get 429'); },
        async runQuery() { throw new Error('firestore query 429'); },
    };
    const lookup = createFirebasePhoneLookup({
        projectId: 'comedor-86278',
        appId: 'comayagua-vip-pro-v4',
        getToken: async () => 'tok',
        fs,
        fetchImpl: async (url, init) => {
            const body = JSON.parse(init.body);
            if (body.phoneNumber?.[0] === '+50494444444') {
                return new Response(JSON.stringify({ users: [{ localId: 'u4', email: 'dina@gmail.com' }] }), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        },
    });
    const hit = await lookup.resolve('50494444444');
    assert.equal(hit.found, true);
    assert.equal(hit.email, 'dina@gmail.com');

    const miss = await lookup.resolve('50495555555');
    assert.equal(miss.found, false);
    assert.equal(miss.incomplete, true);
});

test('el handler expone resolve-phone sin sesión', async () => {
    const http = createPhoneAuthHttp({
        store: {
            getByPhone: async () => ({ email: 'ana@gmail.com', uid: 'u1' }),
            rateHit: async () => true,
        },
        firebase: { resolve: async () => ({ found: false, incomplete: false }) },
        verifyIdToken: async () => null,
    });
    const handler = createHandler({
        config: { origins: ['https://honduraite.com'], appId: 'app', publicUrl: 'https://pub.example' },
        phoneAuthRequest: http,
        verifyIdToken: async () => null,
        getRoleDoc: async () => null,
        presignUpload: async () => ({}),
        presignRead: async () => ({}),
        deleteObject: async () => {},
    });
    const res = await handler(new Request('https://honduraite-storage.test/v1/auth/resolve-phone', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://honduraite.com' },
        body: JSON.stringify({ phone: '99998888' }),
    }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://honduraite.com');
    const json = await res.json();
    assert.equal(json.found, true);
    assert.equal(json.email, 'ana@gmail.com');
});
