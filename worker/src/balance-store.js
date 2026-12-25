/**
 * Comisión que el conductor le debe a HonduRaite.
 * Un viaje completado y un abono no se cuentan dos veces: UNIQUE (kind, ref_id).
 */

function money(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
}

export function tripCommissionAmount(trip) {
    if (!trip) return 0;
    if (trip.commissionWaivedBirthday || trip.birthdayFree || trip.paymentMethod === 'birthday_gift' || trip.commissionFreeDay) {
        return 0;
    }
    const stored = Number(trip.commissionAmount);
    if (Number.isFinite(stored) && stored >= 0) return money(stored);
    const price = Number(trip.priceNum);
    const pct = Number(trip.commissionPercent);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(pct) || pct <= 0) return 0;
    return money((price * pct) / 100);
}

function emptyBalance(driverId) {
    return {
        driver_id: driverId,
        driver_name: '',
        driver_phone: '',
        total_commissions: 0,
        total_payments: 0,
        balance_owed: 0,
        trip_count: 0,
        updated_at: 0,
    };
}

export function createBalanceStore(d1) {
    async function getBalance(driverId) {
        const row = await d1.prepare('SELECT * FROM driver_balances WHERE driver_id = ?').bind(driverId).first();
        return row || emptyBalance(driverId);
    }

    async function listLedger(driverId, limit = 40) {
        const res = await d1.prepare(
            `SELECT id, driver_id, kind, ref_id, amount, note, created_by, created_by_email, created_at
             FROM driver_balance_ledger WHERE driver_id = ? ORDER BY created_at DESC LIMIT ?`
        ).bind(driverId, limit).all();
        return res?.results || [];
    }

    async function applyEntry({ driverId, kind, refId, amount, note, createdBy, createdByEmail, driverName, driverPhone, now, tripDelta }) {
        const inserted = await d1.prepare(
            `INSERT OR IGNORE INTO driver_balance_ledger
             (driver_id, kind, ref_id, amount, note, created_by, created_by_email, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(driverId, kind, refId, amount, note || '', createdBy || '', createdByEmail || '', now).run();
        if (!Number(inserted?.meta?.changes || 0)) {
            return { inserted: false, balance: await getBalance(driverId) };
        }
        const prev = await getBalance(driverId);
        const commissionAdd = kind === 'trip_commission' || (kind === 'legacy_firestore_import' && amount > 0) || (kind === 'adjustment' && amount > 0)
            ? Math.max(0, amount)
            : 0;
        const paymentAdd = kind === 'payment' || (kind === 'adjustment' && amount < 0) || (kind === 'legacy_firestore_import' && amount < 0)
            ? Math.abs(amount)
            : 0;
        // trip_commission amount is positive debt. payment amount is positive and reduces debt.
        const debtDelta = kind === 'payment' ? -Math.abs(amount) : amount;
        const next = {
            driver_id: driverId,
            driver_name: driverName || prev.driver_name || '',
            driver_phone: driverPhone || prev.driver_phone || '',
            total_commissions: money((prev.total_commissions || 0) + commissionAdd),
            total_payments: money((prev.total_payments || 0) + paymentAdd),
            balance_owed: money(Math.max(0, (prev.balance_owed || 0) + debtDelta)),
            trip_count: (prev.trip_count || 0) + (tripDelta || 0),
            updated_at: now,
        };
        await d1.prepare(
            `INSERT INTO driver_balances
             (driver_id, driver_name, driver_phone, total_commissions, total_payments, balance_owed, trip_count, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(driver_id) DO UPDATE SET
               driver_name=excluded.driver_name,
               driver_phone=excluded.driver_phone,
               total_commissions=excluded.total_commissions,
               total_payments=excluded.total_payments,
               balance_owed=excluded.balance_owed,
               trip_count=excluded.trip_count,
               updated_at=excluded.updated_at`
        ).bind(
            next.driver_id, next.driver_name, next.driver_phone, next.total_commissions,
            next.total_payments, next.balance_owed, next.trip_count, next.updated_at
        ).run();
        return { inserted: true, balance: next };
    }

    return {
        getBalance,
        listLedger,
        async listBalances() {
            const res = await d1.prepare(
                'SELECT * FROM driver_balances ORDER BY balance_owed DESC, updated_at DESC LIMIT 500'
            ).bind().all();
            const rows = res?.results || [];
            const totalOwed = money(rows.reduce((sum, row) => sum + (Number(row.balance_owed) || 0), 0));
            return { drivers: rows, totalOwed };
        },
        async chargeTrip(trip, now = Date.now()) {
            if (!trip?.id || !trip.driverId || trip.status !== 'completed') return { inserted: false };
            const amount = tripCommissionAmount(trip);
            return applyEntry({
                driverId: String(trip.driverId),
                kind: 'trip_commission',
                refId: String(trip.id),
                amount,
                note: amount > 0 ? 'Comisión del viaje' : 'Viaje sin comisión',
                createdBy: 'worker',
                driverName: trip.driverName || '',
                driverPhone: trip.driverPhone || '',
                now,
                tripDelta: 1,
            });
        },
        async addEntry(driverId, body, actor, now = Date.now()) {
            const kind = String(body?.kind || '');
            if (!['payment', 'adjustment', 'legacy_firestore_import'].includes(kind)) {
                const err = new Error('El movimiento tiene que ser abono, ajuste o importe.');
                err.status = 400;
                throw err;
            }
            const amount = money(body?.amount);
            if (kind === 'payment' && !(amount > 0)) {
                const err = new Error('El abono tiene que ser mayor que cero.');
                err.status = 400;
                throw err;
            }
            const refId = String(body?.refId || body?.ref_id || `${kind}:${driverId}:${now}`);
            return applyEntry({
                driverId,
                kind,
                refId,
                amount: kind === 'payment' ? amount : amount,
                note: String(body?.note || '').slice(0, 240),
                createdBy: actor?.uid || '',
                createdByEmail: actor?.email || '',
                driverName: body?.driverName || '',
                driverPhone: body?.driverPhone || '',
                now,
                tripDelta: 0,
            });
        },
        async backfillCompleted(now = Date.now()) {
            const res = await d1.prepare(`SELECT payload FROM trips WHERE status = 'completed'`).bind().all();
            let charged = 0;
            let skipped = 0;
            for (const row of res?.results || []) {
                let trip = null;
                try { trip = JSON.parse(row.payload); } catch (_) { trip = null; }
                if (!trip) { skipped += 1; continue; }
                const result = await this.chargeTrip({ ...trip, status: 'completed' }, now);
                if (result.inserted) charged += 1;
                else skipped += 1;
            }
            return { charged, skipped };
        },
    };
}
