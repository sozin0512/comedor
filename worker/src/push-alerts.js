/**
 * Aviso de viaje nuevo y de pedido nuevo sin leer Firestore.
 * El cuerpo trae el viaje o el pedido. Los teléfonos salen de D1.
 * El mensaje lo arma el mismo buildPushMessage de siempre.
 */
import { tripAlertPlan, pickRecipients, buildTripOfferCopy, pushDataFor, tripPriceLabel, tripWithLivePrice } from './trip-alerts.js';
import { driversFromDeviceRows } from './push-directory.js';
import { buildPushMessage } from './fcm.js';

const CLAIM_STALE_MS = 90 * 1000;
const OUTBOX_MAX_AGE_MS = 20 * 60 * 1000;
const SEND_MAX_AGE_MS = 10 * 60 * 1000;
const ALERT_LOG_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

export function asTrip(raw, tripId) {
    let value = raw;
    for (let i = 0; i < 3 && typeof value === 'string'; i += 1) {
        try { value = JSON.parse(value); } catch (_) { return null; }
    }
    const trip = value && typeof value === 'object' ? { ...value } : null;
    if (!trip.status) trip.status = 'pending';
    if (!trip.createdAt) trip.createdAt = Date.now();
    trip.id = tripId;
    return trip;
}

export function isD1TripId(id) {
    return String(id || '').startsWith('t_');
}

export function tripFromD1Row(row) {
    if (!row) return null;
    let payload = row.payload;
    if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch (_) { payload = {}; }
    }
    const trip = payload && typeof payload === 'object' ? { ...payload } : { ...row };
    trip.id = row.id || trip.id;
    if (row.status) trip.status = row.status;
    const driverId = String(row.driver_id || row.driverId || trip.driverId || '').trim();
    trip.driverId = driverId || null;
    return trip;
}

export function storeOrderCopy(orderId, order = {}) {
    const items = Array.isArray(order.items) ? order.items : [];
    const summary = items.slice(0, 3).map((i) => `${i.qty || 1}× ${i.name || 'producto'}`).join(', ');
    const total = Number(order.itemsTotal);
    const totalTxt = Number.isFinite(total) ? ` · L. ${total.toFixed(2)}` : '';
    const storeName = order.storeName ? String(order.storeName).slice(0, 40) : 'tu tienda';
    const clientName = order.clientName ? String(order.clientName).slice(0, 36) : 'Cliente';
    return {
        title: '🛒 ¡Nuevo pedido en tu tienda!',
        body: `${storeName}: ${clientName} · ${summary || 'Pedido nuevo'}${totalTxt}`.slice(0, 180),
        data: {
            type: 'store_order',
            toneEvent: 'store_order',
            orderId,
            storeId: order.storeId || '',
            tag: `store-order-${orderId}`,
            openMerchant: 'true',
            superVibrate: 'true',
        },
    };
}

export function createPushAlerts({ db, sendBatch, log = () => {}, now = () => Date.now(), tripStore = null }) {
    async function claim(kind, id, payload) {
        const existing = await db.getOutbox(kind, id);
        if (existing?.done) return { skip: 'already-sent' };
        const tries = Number(existing?.tries) || 0;
        const claimAt = Number(existing?.claim_at) || 0;
        if (tries > 0 && claimAt && now() - claimAt < CLAIM_STALE_MS) return { skip: 'claimed' };
        if (tries >= 3) return { skip: 'gave-up' };
        const row = {
            kind,
            id,
            payload: payload || existing?.payload || {},
            created_at: existing?.created_at || now(),
            done: 0,
            tries: tries + 1,
            claim_at: now(),
            last_error: '',
        };
        await db.saveOutbox(row);
        return { row };
    }

    async function finish(kind, id, patch) {
        const existing = await db.getOutbox(kind, id);
        if (!existing) return;
        await db.saveOutbox({
            kind,
            id,
            payload: existing.payload,
            created_at: existing.created_at,
            done: patch.done ? 1 : 0,
            tries: existing.tries,
            claim_at: patch.claim_at != null ? patch.claim_at : existing.claim_at,
            last_error: patch.last_error != null ? patch.last_error : '',
            // El payload ya está guardado. Volver a escribirlo lo codifica dos veces.
            keepPayload: true,
        });
    }

    async function resolveLiveTrip(tripId, snapshot) {
        const snap = snapshot && typeof snapshot === 'object' ? snapshot : null;
        if (typeof db.getTripRow !== 'function') {
            if (!snap) return { skip: 'no-trip' };
            const trip = tripWithLivePrice(asTrip(snap, tripId));
            if (!trip) return { skip: 'no-trip' };
            if (trip.status !== 'pending' || trip.driverId) return { skip: 'trip-closed', trip };
            return { trip };
        }
        let row = null;
        let readFailed = false;
        try {
            row = await db.getTripRow(tripId);
        } catch (_) {
            readFailed = true;
        }
        if (readFailed) {
            if (!snap) return { skip: 'no-trip' };
            const trip = tripWithLivePrice(asTrip(snap, tripId));
            if (trip.status !== 'pending' || trip.driverId) return { skip: 'trip-closed', trip };
            return { trip };
        }
        if (!row) {
            if (isD1TripId(tripId)) return { skip: 'trip-missing' };
            if (!snap) return { skip: 'no-trip' };
            const trip = tripWithLivePrice(asTrip(snap, tripId));
            if (trip.status !== 'pending' || trip.driverId) return { skip: 'trip-closed', trip };
            return { trip };
        }
        const live = tripFromD1Row(row);
        if (!live) return { skip: 'trip-missing' };
        if (String(live.status || '') !== 'pending' || String(live.driverId || '').trim()) {
            return { skip: 'trip-closed', trip: live };
        }
        const merged = tripWithLivePrice(asTrip({ ...(snap || {}), ...live, id: tripId }, tripId));
        return { trip: merged };
    }

    async function discardOutbox(kind, id, reason) {
        const existing = await db.getOutbox(kind, id);
        if (!existing) {
            await db.saveOutbox({
                kind,
                id,
                payload: {},
                created_at: now(),
                done: 1,
                tries: 1,
                claim_at: now(),
                last_error: reason,
            });
            return;
        }
        await finish(kind, id, { done: 1, last_error: reason });
    }

    async function refreshQueuedTripPrice(trip) {
        if (!trip?.id) return false;
        const existing = await db.getOutbox('trip', trip.id);
        if (!existing || existing.done) return false;
        const payload = {
            ...(existing.payload && typeof existing.payload === 'object' ? existing.payload : {}),
            price: trip.price || tripPriceLabel(trip),
            priceNum: trip.priceNum ?? existing.payload?.priceNum ?? null,
            previousPriceNum: trip.previousPriceNum ?? existing.payload?.previousPriceNum ?? null,
            priceBoostCount: trip.priceBoostCount ?? existing.payload?.priceBoostCount ?? 0,
        };
        await db.saveOutbox({
            kind: 'trip',
            id: trip.id,
            payload,
            created_at: existing.created_at,
            done: 0,
            tries: existing.tries,
            claim_at: existing.claim_at,
            last_error: existing.last_error || '',
        });
        return true;
    }

    function logRows(kind, refId, jobs, results) {
        const byId = new Map((results || []).map((r) => [r.driverId, r]));
        const rows = [];
        for (const job of jobs || []) {
            const result = byId.get(job.driverId) || {};
            const invalid = new Set(result.invalid || []);
            const tokens = job.tokens || [];
            if (!tokens.length) {
                rows.push({ ref_id: refId, kind, uid: job.driverId, token_suffix: '', ok: 0, error: 'no-token', created_at: now() });
                continue;
            }
            tokens.forEach((token) => {
                const bad = invalid.has(token);
                const ok = !bad && Number(result.sent) > 0;
                rows.push({
                    ref_id: refId,
                    kind,
                    uid: job.driverId,
                    token_suffix: String(token).slice(-12),
                    ok: ok ? 1 : 0,
                    error: bad ? 'invalid-token' : (ok ? '' : 'failed'),
                    created_at: now(),
                });
            });
        }
        return rows;
    }

    async function recordSend(kind, refId, jobs, results) {
        const invalid = [...new Set((results || []).flatMap((r) => r.invalid || []))];
        if (invalid.length && typeof db.deleteTokens === 'function') {
            await db.deleteTokens(invalid).catch(() => {});
        }
        if (typeof db.insertAlertLogs === 'function') {
            await db.insertAlertLogs(logRows(kind, refId, jobs, results)).catch(() => {});
        }
        if (kind === 'trip' && tripStore && typeof tripStore.recordAlertStats === 'function') {
            const notifiedIds = (jobs || []).map((job) => job.driverId).filter(Boolean);
            const fcmOkIds = (results || []).filter((row) => Number(row?.sent) > 0).map((row) => row.driverId).filter(Boolean);
            await tripStore.recordAlertStats(refId, { notifiedIds, fcmOkIds }).catch((err) => {
                log('recordAlertStats', refId, err?.message || err);
            });
        }
    }

    async function jobsFor(ids, drivers, buildJob) {
        const byId = new Map(drivers.map((d) => [d.uid, d]));
        return ids.map((id) => {
            const driver = byId.get(id);
            const built = buildJob(id);
            return { ...built, driverId: id, tokens: driver?.tokens || [] };
        });
    }

    function boostRecipients(trip, drivers) {
        const { cityList, nearbyList } = pickRecipients(trip, drivers);
        const ids = new Set([...cityList, ...nearbyList]);
        Object.keys(trip.viewedBy || {}).forEach((id) => { if (id) ids.add(String(id)); });
        Object.keys(trip.driverBids || {}).forEach((id) => { if (id) ids.add(String(id)); });
        return [...ids].slice(0, 400);
    }

    function moneyLabel(value) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) return '';
        return `L. ${n.toFixed(n % 1 === 0 ? 0 : 2)}`;
    }

    async function notifyPriceBoost(rawTrip, rawBefore) {
        const incoming = asTrip(rawTrip, rawTrip?.id);
        if (!incoming?.id) return { skipped: 'no-trip' };
        await refreshQueuedTripPrice(tripWithLivePrice(incoming)).catch(() => {});
        const live = await resolveLiveTrip(incoming.id, incoming);
        if (live.skip) {
            return { skipped: live.skip, tripId: incoming.id };
        }
        const trip = live.trip;
        if (trip.status !== 'pending' || trip.driverId) return { skipped: 'trip-closed', tripId: trip.id };
        const boostCount = Number(trip.priceBoostCount) || 0;
        const refId = `${trip.id}:${boostCount || trip.priceNum}`;
        const gate = await claim('trip_price_boost', refId, trip);
        if (gate.skip) return { skipped: gate.skip, tripId: trip.id, boostCount };
        try {
            const again = await resolveLiveTrip(trip.id, trip);
            if (again.skip) {
                await finish('trip_price_boost', refId, { done: 1, last_error: again.skip });
                return { skipped: again.skip, tripId: trip.id };
            }
            const current = again.trip;
            const before = rawBefore && typeof rawBefore === 'object' ? rawBefore : {};
            const priceLabel = tripPriceLabel(current) || 'Más tarifa';
            const fromLabel = tripPriceLabel(before) !== 'Nuevo'
                ? tripPriceLabel(before)
                : (before.price || moneyLabel(before.priceNum || current.previousPriceNum));
            const originShort = String(current.origin || trip.origin || '').slice(0, 42);
            const title = '🔥 Cliente subió el precio';
            const body = `${fromLabel ? `${fromLabel} → ` : ''}${priceLabel}${originShort ? ` · ${originShort}` : ''}. ¡Entrá ya!`;
            const drivers = driversFromDeviceRows(await db.listDevices(), now());
            const ids = boostRecipients(current, drivers);
            const jobs = await jobsFor(ids, drivers, () => ({
                title,
                body,
                data: {
                    type: 'trip_price_boost',
                    tripId: String(current.id),
                    serviceType: String(current.serviceType || ''),
                    price: String(priceLabel),
                    boostCount: String(boostCount),
                    tag: `trip-boost-${current.id}-${boostCount}`,
                    superVibrate: 'true',
                    url: 'https://honduraite.com/',
                    openDriver: 'true',
                    toneEvent: 'trip_price_boost',
                },
            }));
            const results = await sendBatch(jobs);
            await recordSend('trip_price_boost', refId, jobs, results);
            const pushed = results.filter((r) => r.sent > 0).length;
            await finish('trip_price_boost', refId, { done: 1 });
            return { tripId: trip.id, boostCount, pushed, recipients: ids.length };
        } catch (err) {
            const msg = String(err?.message || err).slice(0, 200);
            await finish('trip_price_boost', refId, { done: 0, claim_at: 0, last_error: msg }).catch(() => {});
            throw err;
        }
    }

    async function notifyTrip(tripId, rawTrip) {
        const snapshot = asTrip(rawTrip, tripId);
        if (!snapshot) return { skipped: 'no-trip' };
        const existing = await db.getOutbox('trip', tripId);
        if (existing && !existing.done && now() - Number(existing.created_at) > SEND_MAX_AGE_MS) {
            await finish('trip', tripId, { done: 1, last_error: 'too-old' });
            return { skipped: 'too-old', tripId };
        }
        const live = await resolveLiveTrip(tripId, snapshot);
        if (live.skip) {
            await discardOutbox('trip', tripId, live.skip);
            return { skipped: live.skip, tripId };
        }
        const trip = live.trip;
        const gate = await claim('trip', tripId, trip);
        if (gate.skip) return { skipped: gate.skip, tripId };
        try {
            const plan = tripAlertPlan(trip, now());
            if (!plan) {
                await finish('trip', tripId, { done: 1, last_error: 'nothing-to-do' });
                return { skipped: 'nothing-to-do', tripId };
            }
            if (plan.mode === 'all' && plan.waitMs > 0) {
                await finish('trip', tripId, { done: 0, claim_at: 0 });
                return { skipped: 'vip-wait', tripId, waitMs: plan.waitMs };
            }
            const beforeSend = await resolveLiveTrip(tripId, trip);
            if (beforeSend.skip) {
                await finish('trip', tripId, { done: 1, last_error: beforeSend.skip });
                return { skipped: beforeSend.skip, tripId };
            }
            const current = beforeSend.trip;
            const drivers = driversFromDeviceRows(await db.listDevices(), now());
            if (plan.mode === 'offered') {
                const copy = buildTripOfferCopy(current);
                const [job] = await jobsFor([plan.driverId], drivers, () => ({
                    title: copy.titleCity,
                    body: copy.body,
                    data: pushDataFor(tripId, current, plan.driverId, copy.storeTrip),
                }));
                const results = await sendBatch([job]);
                await recordSend('trip', tripId, [job], results);
                await finish('trip', tripId, { done: 1 });
                const sent = results[0];
                const summary = { tripId, offered: plan.driverId, pushed: sent?.sent > 0 ? 1 : 0 };
                log('notifyOffered', JSON.stringify(summary));
                return summary;
            }
            const { cityList, nearbyList } = pickRecipients(current, drivers);
            const ids = [...cityList, ...nearbyList];
            const copy = buildTripOfferCopy(current);
            const jobs = await jobsFor(ids, drivers, (id) => ({
                title: cityList.includes(id) ? copy.titleCity : copy.titleNearby,
                body: copy.body,
                data: pushDataFor(tripId, current, id, copy.storeTrip),
            }));
            const results = await sendBatch(jobs);
            await recordSend('trip', tripId, jobs, results);
            const pushed = results.filter((r) => r.sent > 0).length;
            await finish('trip', tripId, { done: 1 });
            const summary = { tripId, city: cityList.length, nearby: nearbyList.length, pushed, noToken: results.filter((r) => !r.tokens).length };
            log('notifyAll', JSON.stringify(summary));
            return summary;
        } catch (err) {
            const msg = String(err?.message || err).slice(0, 200);
            log('notifyTrip error', tripId, msg);
            console.error('[trip-alert] notify-new', tripId, err?.stack || msg);
            await finish('trip', tripId, { done: 0, claim_at: 0, last_error: msg }).catch(() => {});
            throw err;
        }
    }

    async function notifyOrder(orderId, rawOrder) {
        const order = rawOrder && typeof rawOrder === 'object' ? rawOrder : null;
        const ownerId = String(order?.ownerId || '').trim();
        if (!order || !ownerId) return { skipped: 'no-order' };
        if (order.status && order.status !== 'pending') return { skipped: 'not-pending' };
        const gate = await claim('order', orderId, order);
        if (gate.skip) return { skipped: gate.skip, orderId };
        try {
            const drivers = driversFromDeviceRows(await db.listDevices(), now());
            const copy = storeOrderCopy(orderId, order);
            const [job] = await jobsFor([ownerId], drivers, () => copy);
            const results = await sendBatch([job]);
            await recordSend('order', orderId, [job], results);
            const sent = results[0];
            await finish('order', orderId, { done: 1 });
            const summary = { orderId, ownerId, pushed: sent?.sent > 0 ? 1 : 0 };
            log('notifyOrder', JSON.stringify(summary));
            return summary;
        } catch (err) {
            const msg = String(err?.message || err).slice(0, 200);
            console.error('[order-alert] notify-new', orderId, err?.stack || msg);
            await finish('order', orderId, { done: 0, claim_at: 0, last_error: msg }).catch(() => {});
            throw err;
        }
    }

    async function sweep() {
        if (typeof db.pruneAlertLog === 'function') {
            await db.pruneAlertLog(now() - ALERT_LOG_KEEP_MS).catch(() => {});
        }
        const pending = await db.pendingOutbox(now(), OUTBOX_MAX_AGE_MS);
        const out = [];
        for (const row of pending) {
            try {
                if (row.kind === 'order') out.push(await notifyOrder(row.id || row.ref_id, row.payload));
                else if (row.kind === 'staff_trip') continue;
                else if (row.kind === 'trip_price_boost') {
                    const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
                    out.push(await notifyPriceBoost(payload, { priceNum: payload.previousPriceNum, price: payload.previousPrice }));
                } else out.push(await notifyTrip(row.id || row.ref_id, row.payload));
            } catch (err) {
                console.error('[push] sweep', row.kind, row.id || row.ref_id, err?.message || err);
                out.push({ error: String(err?.message || err), id: row.id || row.ref_id });
            }
        }
        return out;
    }

    return { notifyTrip, notifyPriceBoost, notifyOrder, sweep, storeOrderCopy, refreshQueuedTripPrice };
}

/** Ejemplo del mensaje que sale a FCM. Lo usa la prueba y el informe. */
export function sampleTripPushMessage() {
    const copy = buildTripOfferCopy({
        serviceType: 'moto',
        price: 'L 80',
        origin: 'Parque Central, Comayagua',
    });
    return buildPushMessage({
        title: copy.titleCity,
        body: copy.body,
        data: pushDataFor('viaje123', { serviceType: 'moto' }, 'conductor1', false),
    });
}
