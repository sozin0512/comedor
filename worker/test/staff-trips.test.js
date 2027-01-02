import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryPushDb, deviceFromBody } from '../src/push-directory.js';
import { createStaffTripAlerts, staffRecipients, staffTripPush } from '../src/staff-trip-alert.js';
import { createTripStore } from '../src/trip-store.js';
import { createTripHttp } from '../src/trip-http.js';

const now = Date.now();
const TOKEN = 'tok-staff-abcdefghijklmnopqrstuvwxyz';

test('el aviso de staff usa el mismo texto que la función vieja', () => {
    const push = staffTripPush('t1', { serviceType: 'flete_paila', price: 'L 400', origin: 'Comayagua centro largo de más' });
    assert.equal(push.title, '🆕 Flete paila pendiente');
    assert.match(push.body, /^L 400 · /);
    assert.equal(push.data.type, 'new_trip_staff');
    assert.equal(push.data.toneEvent, 'staff_trip');
    assert.equal(push.data.openAdmin, 'true');
    assert.equal(push.data.tag, 'staff-trip-t1');
    const live = staffTripPush('t1', { serviceType: 'auto', price: 'L 35', priceNum: 100, origin: 'Centro' });
    assert.match(live.body, /^L\. 100 · /);
});

test('staff sale por rol o por staff_allow, sin duplicar el token', () => {
    const rows = [
        { uid: 'sup', role: 'supervisor', token: `${TOKEN}-a` },
        { uid: 'adm', role: 'admin', token: `${TOKEN}-b` },
        { uid: 'josue', role: 'client', token: `${TOKEN}-c` },
        { uid: 'cli', role: 'client', token: `${TOKEN}-d` },
        { uid: 'sup', role: 'supervisor', token: `${TOKEN}-a` },
    ];
    const picked = staffRecipients(rows, ['josue']);
    assert.deepEqual(picked.map((r) => r.uid).sort(), ['adm', 'josue', 'sup']);
});

test('avisa a staff, borra token inválido y no repite', async () => {
    const db = createMemoryPushDb();
    await db.upsertDevice(deviceFromBody('sup', { token: `${TOKEN}-sup`, role: 'supervisor' }, now));
    await db.upsertDevice(deviceFromBody('drv', { token: `${TOKEN}-drv`, role: 'driver', zoneId: 'comayagua' }, now));
    await db.allowStaff('lista');
    await db.upsertDevice(deviceFromBody('lista', { token: `${TOKEN}-lista`, role: 'client' }, now));
    const sent = [];
    const alerts = createStaffTripAlerts({
        db,
        now: () => now,
        sendBatch: async (jobs) => {
            sent.push(...jobs);
            return jobs.map((j) => ({
                driverId: j.driverId,
                sent: j.driverId === 'sup' ? 0 : 1,
                tokens: 1,
                invalid: j.driverId === 'sup' ? j.tokens : [],
            }));
        },
    });
    await db.putTrip({
        id: 't_staff', status: 'pending', driver_id: '',
        payload: JSON.stringify({ id: 't_staff', status: 'pending', serviceType: 'moto', price: 'L 40', priceNum: 40, origin: 'Centro' }),
    });
    const trip = { serviceType: 'moto', price: 'L 40', origin: 'Centro' };
    const first = await alerts.notifyStaffNewTrip('t_staff', trip);
    assert.equal(first.staff, 2);
    assert.deepEqual(sent.map((j) => j.driverId).sort(), ['lista', 'sup']);
    const left = await db.listDevices();
    assert.equal(left.some((row) => row.uid === 'sup'), false);
    const logs = await db.listAlertLogs();
    assert.equal(logs.every((row) => row.kind === 'new_trip_staff'), true);
    const second = await alerts.notifyStaffNewTrip('t_staff', trip);
    assert.equal(second.skipped, 'already-sent');
    assert.equal(sent.length, 2);
});

function memoryD1() {
    const rows = new Map();
    function exec(sql, args) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('INSERT')) {
            const [id, status, clientId, driverId, zoneId, payload, updatedAt, createdAt] = args;
            rows.set(id, { id, status, client_id: clientId, driver_id: driverId, zone_id: zoneId, payload, updated_at: updatedAt, created_at: createdAt });
            return { meta: { changes: 1 } };
        }
        if (q.startsWith('UPDATE')) {
            const [status, clientId, driverId, zoneId, payload, updatedAt, id, prevUpdated] = args;
            const row = rows.get(id);
            if (!row || row.updated_at !== prevUpdated) return { meta: { changes: 0 } };
            rows.set(id, { ...row, status, client_id: clientId, driver_id: driverId, zone_id: zoneId, payload, updated_at: updatedAt });
            return { meta: { changes: 1 } };
        }
        if (q.includes('driver_id = ?') && q.includes('id != ?')) {
            const [driverId, exceptId] = args;
            return [...rows.values()].find((r) => r.driver_id === driverId
                && (r.status === 'accepted' || r.status === 'in_progress')
                && r.id !== exceptId) || null;
        }
        if (q.includes("status NOT IN ('completed', 'cancelled')")) {
            return { results: [...rows.values()].filter((r) => r.status !== 'completed' && r.status !== 'cancelled') };
        }
        if (q.includes("status IN ('completed', 'cancelled')")) {
            return { results: [...rows.values()].filter((r) => r.status === 'completed' || r.status === 'cancelled').map((r) => ({ id: r.id, status: r.status })) };
        }
        if (q.includes('WHERE id = ?')) return rows.get(args[0]) || null;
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

test('supervisión lee activos de D1 y un viaje completado no sigue en curso', async () => {
    const store = createTripStore(memoryD1(), { now: () => 50, newId: () => 't_live' });
    await store.create({ origin: 'A', destination: 'B', serviceType: 'auto' }, { uid: 'pax' });
    await store.accept('t_live', { uid: 'drv' }, { driverName: 'Denis' });
    await store.patch('t_live', { uid: 'drv' }, { status: 'in_progress' });
    let board = await store.listStaffBoard();
    assert.equal(board.trips.some((t) => t.id === 't_live' && t.status === 'in_progress'), true);
    await store.patch('t_live', { uid: 'drv' }, { status: 'completed' });
    board = await store.listStaffBoard();
    assert.equal(board.trips.some((t) => t.id === 't_live'), false);
    assert.equal(board.closed.some((t) => t.id === 't_live' && t.status === 'completed'), true);

    const http = createTripHttp({
        store,
        verifyIdToken: async (token) => (token === 'staff' ? { uid: 'sup', email: 's@x.com', role: '' } : { uid: 'pax', email: '', role: '' }),
        staffOf: async (actor) => ({ staff: actor.uid === 'sup' }),
    });
    const denied = await http(new Request('https://x/v1/trips?bucket=active', { headers: { Authorization: 'Bearer pax' } }), {}, '/v1/trips');
    assert.equal(denied.status, 403);
    const ok = await http(new Request('https://x/v1/trips?bucket=active', { headers: { Authorization: 'Bearer staff' } }), {}, '/v1/trips');
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.closed.some((t) => t.id === 't_live'), true);
});
