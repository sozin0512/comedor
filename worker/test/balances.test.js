import test from 'node:test';
import assert from 'node:assert/strict';
import { createBalanceStore, tripCommissionAmount } from '../src/balance-store.js';
import { createBalanceHttp } from '../src/balance-http.js';
import { createTripStore } from '../src/trip-store.js';

function memoryD1() {
    const trips = new Map();
    const balances = new Map();
    const ledger = new Map();
    const staff = new Set(['sup']);
    function exec(sql, args) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('INSERT INTO trips')) {
            const [id, status, clientId, driverId, zoneId, payload, updatedAt, createdAt] = args;
            trips.set(id, { id, status, client_id: clientId, driver_id: driverId, zone_id: zoneId, payload, updated_at: updatedAt, created_at: createdAt });
            return { meta: { changes: 1 } };
        }
        if (q.startsWith('UPDATE trips')) {
            const [status, clientId, driverId, zoneId, payload, updatedAt, id, prev] = args;
            const row = trips.get(id);
            if (!row || row.updated_at !== prev) return { meta: { changes: 0 } };
            trips.set(id, { ...row, status, client_id: clientId, driver_id: driverId, zone_id: zoneId, payload, updated_at: updatedAt });
            return { meta: { changes: 1 } };
        }
        if (q.includes('FROM trips WHERE id')) return trips.get(args[0]) || null;
        if (q.includes("FROM trips WHERE status = 'completed'")) {
            return { results: [...trips.values()].filter((r) => r.status === 'completed') };
        }
        if (q.includes('driver_id = ?') && q.includes('id != ?')) return null;
        if (q.startsWith('INSERT OR IGNORE INTO driver_balance_ledger')) {
            const key = `${args[1]}\0${args[2]}`;
            if (ledger.has(key)) return { meta: { changes: 0 } };
            ledger.set(key, { driver_id: args[0], kind: args[1], ref_id: args[2], amount: args[3], note: args[4], created_by: args[5], created_by_email: args[6], created_at: args[7] });
            return { meta: { changes: 1 } };
        }
        if (q.startsWith('INSERT INTO driver_balances')) {
            balances.set(args[0], {
                driver_id: args[0], driver_name: args[1], driver_phone: args[2],
                total_commissions: args[3], total_payments: args[4], balance_owed: args[5],
                trip_count: args[6], updated_at: args[7],
            });
            return { meta: { changes: 1 } };
        }
        if (q.includes('FROM driver_balances WHERE driver_id')) return balances.get(args[0]) || null;
        if (q.includes('FROM driver_balances ORDER')) {
            return { results: [...balances.values()].sort((a, b) => b.balance_owed - a.balance_owed) };
        }
        if (q.includes('FROM driver_balance_ledger')) {
            return { results: [...ledger.values()].filter((r) => r.driver_id === args[0]) };
        }
        if (q.includes('FROM staff_allow')) return staff.has(args[0]) ? { role: 'supervisor' } : null;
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

test('la comisión respeta el monto, el porcentaje y el cumpleaños', () => {
    assert.equal(tripCommissionAmount({ commissionAmount: 12.5, priceNum: 100, commissionPercent: 10 }), 12.5);
    assert.equal(tripCommissionAmount({ priceNum: 200, commissionPercent: 15 }), 30);
    assert.equal(tripCommissionAmount({ commissionAmount: 20, commissionWaivedBirthday: true }), 0);
    assert.equal(tripCommissionAmount({ priceNum: 100, commissionPercent: 10, birthdayFree: true }), 0);
});

test('completar un viaje cobra una sola vez y el abono baja la deuda', async () => {
    const d1 = memoryD1();
    const balances = createBalanceStore(d1);
    const store = createTripStore(d1, { now: () => 1000, newId: () => 't_fee', balances });
    await store.create({ origin: 'A', destination: 'B', priceNum: 100 }, { uid: 'pax' });
    await store.accept('t_fee', { uid: 'drv' }, { driverName: 'Denis', driverPhone: '9999' });
    await store.patch('t_fee', { uid: 'drv' }, { status: 'completed', commissionAmount: 18, commissionPercent: 18 });
    let bal = await balances.getBalance('drv');
    assert.equal(bal.balance_owed, 18);
    assert.equal(bal.trip_count, 1);
    const again = await balances.chargeTrip({ id: 't_fee', driverId: 'drv', status: 'completed', commissionAmount: 18 }, 2000);
    assert.equal(again.inserted, false);
    bal = await balances.getBalance('drv');
    assert.equal(bal.balance_owed, 18);
    await balances.addEntry('drv', { kind: 'payment', amount: 8, refId: 'dep1', note: 'Abono' }, { uid: 'sup', email: 's@x.com' }, 3000);
    bal = await balances.getBalance('drv');
    assert.equal(bal.balance_owed, 10);
    assert.equal(bal.total_payments, 8);
    const backfill = await balances.backfillCompleted(4000);
    assert.equal(backfill.charged, 0);
    assert.equal((await balances.getBalance('drv')).balance_owed, 10);
});

test('el conductor ve su saldo y un pasajero no lista los de todos', async () => {
    const d1 = memoryD1();
    const store = createBalanceStore(d1);
    await store.chargeTrip({ id: 't1', driverId: 'drv', driverName: 'Denis', status: 'completed', commissionAmount: 15 }, 10);
    const http = createBalanceHttp({
        store,
        db: d1,
        verifyIdToken: async (token) => {
            if (token === 'drv') return { uid: 'drv', email: 'd@x.com', role: 'driver' };
            if (token === 'sup') return { uid: 'sup', email: 's@x.com', role: '' };
            return { uid: 'pax', email: 'p@x.com', role: '' };
        },
    });
    const mine = await http(new Request('https://x/v1/balances/me', { headers: { Authorization: 'Bearer drv' } }), {}, '/v1/balances/me');
    assert.equal(mine.status, 200);
    assert.equal((await mine.json()).balance.balance_owed, 15);
    const denied = await http(new Request('https://x/v1/balances', { headers: { Authorization: 'Bearer pax' } }), {}, '/v1/balances');
    assert.equal(denied.status, 403);
    const list = await http(new Request('https://x/v1/balances', { headers: { Authorization: 'Bearer sup' } }), {}, '/v1/balances');
    assert.equal(list.status, 200);
    assert.equal((await list.json()).totalOwed, 15);
    const pay = await http(new Request('https://x/v1/balances/drv/payment', {
        method: 'POST',
        headers: { Authorization: 'Bearer sup', 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 5, refId: 'abono-1', note: 'BAC' }),
    }), {}, '/v1/balances/drv/payment');
    assert.equal(pay.status, 200);
    assert.equal((await pay.json()).balance.balance_owed, 10);
});
