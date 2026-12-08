/**
 * Aviso de viaje nuevo y de pedido nuevo sin leer Firestore.
 * El cuerpo trae el viaje o el pedido. Los teléfonos salen de D1.
 * El mensaje lo arma el mismo buildPushMessage de siempre.
 */
import { tripAlertPlan, pickRecipients, buildTripOfferCopy, pushDataFor } from './trip-alerts.js';
import { driversFromDeviceRows } from './push-directory.js';
import { buildPushMessage } from './fcm.js';

const CLAIM_STALE_MS = 90 * 1000;
const OUTBOX_MAX_AGE_MS = 20 * 60 * 1000;

function asTrip(raw, tripId) {
    const trip = raw && typeof raw === 'object' ? { ...raw } : null;
    if (!trip) return null;
    if (!trip.status) trip.status = 'pending';
    if (!trip.createdAt) trip.createdAt = Date.now();
    trip.id = tripId;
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

export function createPushAlerts({ db, sendBatch, log = () => {}, now = () => Date.now() }) {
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
            last_error: patch.last_error || '',
        });
    }

    async function jobsFor(ids, drivers, buildJob) {
        const byId = new Map(drivers.map((d) => [d.uid, d]));
        return ids.map((id) => {
            const driver = byId.get(id);
            const built = buildJob(id);
            return { ...built, driverId: id, tokens: driver?.tokens || [] };
        });
    }

    async function notifyTrip(tripId, rawTrip) {
        const trip = asTrip(rawTrip, tripId);
        if (!trip) return { skipped: 'no-trip' };
        const gate = await claim('trip', tripId, trip);
        if (gate.skip) return { skipped: gate.skip, tripId };
        try {
            const plan = tripAlertPlan(trip, now());
            if (!plan) {
                await finish('trip', tripId, { done: 1 });
                return { skipped: 'nothing-to-do', tripId };
            }
            if (plan.mode === 'all' && plan.waitMs > 0) {
                await finish('trip', tripId, { done: 0, claim_at: 0 });
                return { skipped: 'vip-wait', tripId, waitMs: plan.waitMs };
            }
            const drivers = driversFromDeviceRows(await db.listDevices(), now());
            if (plan.mode === 'offered') {
                const copy = buildTripOfferCopy(trip);
                const [job] = await jobsFor([plan.driverId], drivers, () => ({
                    title: copy.titleCity,
                    body: copy.body,
                    data: pushDataFor(tripId, trip, plan.driverId, copy.storeTrip),
                }));
                const [sent] = await sendBatch([job]);
                await finish('trip', tripId, { done: 1 });
                const summary = { tripId, offered: plan.driverId, pushed: sent?.sent > 0 ? 1 : 0 };
                log('notifyOffered', JSON.stringify(summary));
                return summary;
            }
            const { cityList, nearbyList } = pickRecipients(trip, drivers);
            const ids = [...cityList, ...nearbyList];
            const copy = buildTripOfferCopy(trip);
            const jobs = await jobsFor(ids, drivers, (id) => ({
                title: cityList.includes(id) ? copy.titleCity : copy.titleNearby,
                body: copy.body,
                data: pushDataFor(tripId, trip, id, copy.storeTrip),
            }));
            const results = await sendBatch(jobs);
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
            const [sent] = await sendBatch([job]);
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
        const pending = await db.pendingOutbox(now(), OUTBOX_MAX_AGE_MS);
        const out = [];
        for (const row of pending) {
            try {
                if (row.kind === 'order') out.push(await notifyOrder(row.id || row.ref_id, row.payload));
                else out.push(await notifyTrip(row.id || row.ref_id, row.payload));
            } catch (err) {
                console.error('[push] sweep', row.kind, row.id || row.ref_id, err?.message || err);
                out.push({ error: String(err?.message || err), id: row.id || row.ref_id });
            }
        }
        return out;
    }

    return { notifyTrip, notifyOrder, sweep, storeOrderCopy };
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
