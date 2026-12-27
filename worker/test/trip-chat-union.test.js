import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTripPatch } from '../src/trip-logic.js';
import { createTripStore } from '../src/trip-store.js';
import { pushStateOf, planTripEventPushes, createTripEvents } from '../src/trip-events.js';

function memoryD1() {
    const rows = new Map();
    function exec(sql, args) {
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
                        run: async () => exec(sql, args),
                        first: async () => exec(sql, args),
                        all: async () => exec(sql, args),
                    };
                },
            };
        },
    };
}

const pax = { uid: 'cli1' };
const drv = { uid: 'd1' };

test('applyTripPatch: $arrayUnion agrega chat y no duplica el mismo mensaje', () => {
    const trip = {
        id: 't_chat', clientId: 'cli1', driverId: 'd1', status: 'accepted',
        chat: [{ sender: 'cli1', text: 'hola', time: 1 }],
        chatMerchant: [],
    };
    const msg = { sender: 'd1', senderName: 'Juan', text: 'voy', time: 2 };
    const once = applyTripPatch(trip, drv, { chat: { $arrayUnion: [msg] }, updatedAt: { $ts: 1 } }, 10);
    assert.equal(once.chat.length, 2);
    assert.equal(once.chat[1].text, 'voy');
    const retry = applyTripPatch(once, drv, { chat: { $arrayUnion: [msg] } }, 11);
    assert.equal(retry.chat.length, 2);
});

test('applyTripPatch: $arrayUnion en chatMerchant y declinedDriverIds', () => {
    const trip = {
        id: 't_m', clientId: 'cli1', driverId: 'd1', status: 'accepted',
        chatMerchant: [{ sender: 'm1', text: 'listo', time: 1 }],
        declinedDriverIds: ['x'],
    };
    const next = applyTripPatch(trip, pax, {
        chatMerchant: { $arrayUnion: [{ sender: 'cli1', text: 'gracias', time: 2 }] },
        declinedDriverIds: { $arrayUnion: ['d9'] },
    }, 20);
    assert.equal(next.chatMerchant.length, 2);
    assert.deepEqual(next.declinedDriverIds, ['x', 'd9']);
});

test('applyTripPatch: $arrayRemove quita el elemento', () => {
    const trip = {
        id: 't_r', clientId: 'cli1', driverId: 'd1', status: 'accepted',
        declinedDriverIds: ['a', 'b'],
    };
    const next = applyTripPatch(trip, pax, { declinedDriverIds: { $arrayRemove: ['a'] } }, 30);
    assert.deepEqual(next.declinedDriverIds, ['b']);
});

test('store.patch reintenta 409 y conserva los dos mensajes concurrentes', async () => {
    let clock = 1000;
    const store = createTripStore(memoryD1(), { now: () => clock, newId: () => 't_conc' });
    await store.create({ origin: 'A', destination: 'B' }, pax);
    clock = 2000;
    await store.accept('t_conc', drv, { driverName: 'Juan' });
    clock = 3000;
    const [a, b] = await Promise.all([
        store.patch('t_conc', pax, { chat: { $arrayUnion: [{ sender: 'cli1', text: 'hola', time: 3 }] } }),
        store.patch('t_conc', drv, { chat: { $arrayUnion: [{ sender: 'd1', text: 'voy', time: 4 }] } }),
    ]);
    const saved = await store.get('t_conc');
    assert.equal(saved.chat.length, 2);
    const texts = saved.chat.map((m) => m.text).sort();
    assert.deepEqual(texts, ['hola', 'voy']);
    assert.ok(a.chat.length >= 1 && b.chat.length >= 1);
});

test('chat D1 dispara el aviso push al crecer el arreglo', async () => {
    let clock = 1000;
    const store = createTripStore(memoryD1(), { now: () => clock, newId: () => 't_push' });
    await store.create({ origin: 'A', destination: 'B' }, pax);
    clock = 2000;
    const accepted = await store.accept('t_push', drv, { driverName: 'Juan' });
    const before = { ...accepted, chat: [] };
    clock = 3000;
    const after = await store.patch('t_push', pax, {
        chat: { $arrayUnion: [{ sender: 'cli1', senderName: 'Ana', text: '¿dónde vas?', time: 5 }] },
    });
    const out = planTripEventPushes('t_push', pushStateOf(before), after);
    assert.equal(out.length, 1);
    assert.equal(out[0].uid, 'd1');
    assert.equal(out[0].data.type, 'chat');
    assert.equal(out[0].body, '¿dónde vas?');
});

test('processTripEvent lee el chat de D1 y avisa a la otra parte', async () => {
    let clock = 1000;
    const store = createTripStore(memoryD1(), { now: () => clock, newId: () => 't_evt' });
    await store.create({ origin: 'A', destination: 'B' }, pax);
    clock = 2000;
    const accepted = await store.accept('t_evt', drv, { driverName: 'Juan' });
    await store.saveWorkerPushState('t_evt', pushStateOf({ ...accepted, chat: [] }));
    clock = 3000;
    await store.patch('t_evt', pax, {
        chat: { $arrayUnion: [{ sender: 'cli1', senderName: 'Ana', text: 'estoy afuera', time: 6 }] },
    });
    const sent = [];
    const fs = {
        async getDoc() { return null; },
        async batchGet(paths) {
            const m = new Map();
            paths.filter((p) => p.includes('/users/')).forEach((p) => {
                m.set(p, { fcmTokens: { tok: { token: `tok-${p.split('/').pop()}-abcdefghijklmnopqrstuvwxyz0123456789:APA91b_xxxxxxxxxxxxxxxx`, platform: 'android', updatedAtMs: Date.now() } } });
            });
            return m;
        },
        async patchDoc() { return true; },
    };
    const ev = createTripEvents({
        fs,
        appId: 'app',
        tripStore: store,
        sendBatch: async (jobs) => { sent.push(...jobs); return jobs.map((j) => ({ driverId: j.driverId, sent: j.tokens.length })); },
    });
    const r1 = await ev.processTripEvent('t_evt', { uid: 'cli1' });
    assert.ok((r1.events || []).some((e) => e.startsWith('chat>d1')));
    assert.equal(sent.some((j) => j.data.type === 'chat' && j.driverId === 'd1'), true);
    const r2 = await ev.processTripEvent('t_evt', { uid: 'cli1' });
    assert.equal(r2.skipped, 'no-change');
});

test('chatMerchant D1 dispara aviso al negocio o al repartidor', async () => {
    const prev = {
        status: 'accepted', driverId: 'd1', clientId: 'cli1', merchantId: 'm1',
        chatMerchant: [],
    };
    const next = {
        ...prev,
        chatMerchant: [{ sender: 'm1', senderName: 'Pupusas', text: 'ya está', time: 1 }],
        deliveryDetails: { storeName: 'Pupusas' },
        storeOrderId: 'o1',
    };
    const out = planTripEventPushes('t_merch', pushStateOf(prev), next);
    assert.equal(out[0].data.type, 'chat_merchant');
    assert.equal(out[0].uid, 'd1');
});
