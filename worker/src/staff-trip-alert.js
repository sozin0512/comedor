/**
 * Aviso a supervisión cuando nace un viaje en D1.
 * No espera a los conductores ni al turno VIP.
 */
import { buildPushMessage } from './fcm.js';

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

export function staffTripPush(tripId, trip = {}) {
    const price = trip.price || 'Nuevo';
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
    async function notifyStaffNewTrip(tripId, trip) {
        if (!tripId || !trip) return { skipped: 'no-trip' };
        const existing = await db.getOutbox('staff_trip', tripId);
        if (existing?.done) return { skipped: 'already-sent', tripId };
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
        const copy = staffTripPush(tripId, trip);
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

    return { notifyStaffNewTrip, staffTripPush, buildPushMessage };
}
