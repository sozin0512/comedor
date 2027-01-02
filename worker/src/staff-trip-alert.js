/**
 * Aviso a supervisión cuando nace un viaje en D1.
 * No espera a los conductores ni al turno VIP.
 */
import { buildPushMessage } from './fcm.js';
import { isD1TripId, tripFromD1Row } from './push-alerts.js';

export function staffTripNotificationLabel(serviceType) {
    const trip = String(serviceType || 'auto').toLowerCase();
    if (trip === 'auto' || trip === 'vip' || trip === 'taxi_vip') return 'Taxi VIP';
    if (trip === 'taxi') return 'Taxi tradicional';
    if (trip === 'moto') return 'Viaje en moto';
    if (trip === 'delivery') return 'Envío/Comida';
    if (trip === 'flete_paila') return 'Flete paila';
    if (trip === 'flete_camion') return 'Flete camión';
    if (trip === 'grua') return 'Grúa';
    return 'Viaje';
}

function staffPriceLabel(trip = {}) {
    const n = Number(trip?.priceNum);
    if (Number.isFinite(n) && n > 0) {
        const fromText = Number(String(trip?.price || '').replace(/[^\d.]/g, ''));
        if (trip?.price && Number.isFinite(fromText) && Math.abs(fromText - n) < 0.001) {
            return String(trip.price);
        }
        return `L. ${n.toFixed(n % 1 === 0 ? 0 : 2)}`;
    }
    return trip?.price || 'Nuevo';
}

export function staffTripPush(tripId, trip = {}) {
    const price = staffPriceLabel(trip);
    const originShort = String(trip.origin || '').slice(0, 42);
    const svcLabel = staffTripNotificationLabel(trip.serviceType);
    return {
        title: `🆕 ${svcLabel} pendiente`,
        body: `${price} · ${originShort || 'Ubicación'}`,
        data: {
            type: 'new_trip_staff',
            toneEvent: 'staff_trip',
            tripId,
            serviceType: trip.serviceType || '',
            tag: `staff-trip-${tripId}`,
            openAdmin: 'true',
            superVibrate: 'true',
            url: 'https://honduraite.com/',
        },
    };
}

export function staffRecipients(rows, staffUids) {
    const allow = new Set((staffUids || []).map(String));
    const seen = new Set();
    const out = [];
    for (const row of rows || []) {
        const role = String(row?.role || '').toLowerCase();
        const staff = role === 'supervisor' || role === 'admin' || allow.has(String(row?.uid || ''));
        if (!staff || !row?.token || seen.has(row.token)) continue;
        seen.add(row.token);
        out.push(row);
    }
    return out;
}

export function createStaffTripAlerts({ db, sendBatch, now = () => Date.now(), log = () => {} }) {
    async function liveStaffTrip(tripId, snapshot) {
        const snap = snapshot && typeof snapshot === 'object' ? snapshot : null;
        if (typeof db.getTripRow !== 'function') return { trip: snap };
        let row = null;
        try {
            row = await db.getTripRow(tripId);
        } catch (_) {
            return { trip: snap };
        }
        if (!row) {
            if (isD1TripId(tripId)) return { skip: 'trip-missing' };
            return { trip: snap };
        }
        const live = tripFromD1Row(row);
        if (!live) return { skip: 'trip-missing' };
        if (String(live.status || '') !== 'pending' || String(live.driverId || '').trim()) {
            return { skip: 'trip-closed', trip: live };
        }
        return { trip: { ...(snap || {}), ...live, id: tripId } };
    }

    async function discardStaff(tripId, reason, existing) {
        await db.saveOutbox({
            kind: 'staff_trip',
            id: tripId,
            payload: existing?.payload || { tripId },
            created_at: existing?.created_at || now(),
            done: 1,
            tries: (Number(existing?.tries) || 0) + 1,
            claim_at: now(),
            last_error: reason,
            keepPayload: !!existing,
        });
    }

    async function notifyStaffNewTrip(tripId, trip) {
        if (!tripId || !trip) return { skipped: 'no-trip' };
        const existing = await db.getOutbox('staff_trip', tripId);
        if (existing?.done) return { skipped: 'already-sent', tripId };
        const live = await liveStaffTrip(tripId, trip);
        if (live.skip) {
            await discardStaff(tripId, live.skip, existing);
            return { skipped: live.skip, tripId };
        }
        const current = live.trip || trip;
        await db.saveOutbox({
            kind: 'staff_trip',
            id: tripId,
            payload: { tripId },
            created_at: existing?.created_at || now(),
            done: 0,
            tries: (Number(existing?.tries) || 0) + 1,
            claim_at: now(),
            last_error: '',
        });
        const staffUids = typeof db.listStaffUids === 'function' ? await db.listStaffUids() : [];
        const recipients = staffRecipients(await db.listDevices(), staffUids);
        const copy = staffTripPush(tripId, current);
        const jobs = recipients.map((row) => ({
            driverId: row.uid,
            title: copy.title,
            body: copy.body,
            data: copy.data,
            tokens: [row.token],
        }));
        const results = jobs.length ? await sendBatch(jobs) : [];
        const invalid = [...new Set(results.flatMap((r) => r.invalid || []))];
        if (invalid.length && typeof db.deleteTokens === 'function') await db.deleteTokens(invalid);
        if (typeof db.insertAlertLogs === 'function') {
            const byToken = new Map();
            results.forEach((r, i) => {
                const token = jobs[i]?.tokens?.[0];
                if (token) byToken.set(token, r);
            });
            await db.insertAlertLogs(recipients.map((row) => {
                const result = byToken.get(row.token) || {};
                const bad = (result.invalid || []).includes(row.token);
                const ok = !bad && Number(result.sent) > 0;
                return {
                    ref_id: tripId,
                    kind: 'new_trip_staff',
                    uid: row.uid,
                    token_suffix: String(row.token).slice(-12),
                    ok: ok ? 1 : 0,
                    error: bad ? 'invalid-token' : (ok ? '' : 'failed'),
                    created_at: now(),
                };
            }));
        }
        await db.saveOutbox({
            kind: 'staff_trip',
            id: tripId,
            payload: { tripId },
            created_at: existing?.created_at || now(),
            done: 1,
            tries: (Number(existing?.tries) || 0) + 1,
            claim_at: now(),
            last_error: '',
            keepPayload: true,
        });
        const summary = { tripId, staff: recipients.length, pushed: results.filter((r) => r.sent > 0).length };
        log('staffTrip', JSON.stringify(summary));
        return summary;
    }

    async function sweep(maxAgeMs = 20 * 60 * 1000) {
        if (typeof db.pendingOutbox !== 'function') return [];
        const pending = await db.pendingOutbox(now(), maxAgeMs);
        const out = [];
        for (const row of pending) {
            if (row.kind !== 'staff_trip') continue;
            const tripId = row.id || row.ref_id;
            try {
                const live = await liveStaffTrip(tripId, row.payload);
                if (live.skip) {
                    await discardStaff(tripId, live.skip, row);
                    out.push({ skipped: live.skip, tripId });
                    continue;
                }
                out.push(await notifyStaffNewTrip(tripId, live.trip || { id: tripId }));
            } catch (err) {
                out.push({ error: String(err?.message || err), tripId });
            }
        }
        return out;
    }

    return { notifyStaffNewTrip, staffTripPush, buildPushMessage, sweep };
}
