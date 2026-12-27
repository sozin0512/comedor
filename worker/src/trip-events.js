/**
 * Etapa 2 de la salida de Cloud Functions: avisos push de lo que pasa en un viaje
 * (oferta de precio, contraoferta, aceptado, llegó, inició, cancelado, chat).
 *
 * Mismo texto y mismos datos que onTripUpdatePush (functions/index.js). Como ya no
 * hay trigger de Firestore, la app avisa «cambié este viaje» y el Worker compara
 * el viaje con lo último que ya avisó (`workerPushState`), manda solo lo nuevo y
 * guarda el estado nuevo con la precondición updateTime (no avisa dos veces).
 */
import schedCopy from '../../functions/scheduled-trip-driver-ui.js';
import storeRotation from '../../functions/store-delivery-rotation.js';
import { tokenRecordsFor } from './trip-alerts.js';

const { isStoreDeliveryTrip } = storeRotation;

/** Viajes creados antes de esto no tienen estado guardado: se toma el actual sin avisar. */
export const TRIP_EVENTS_START_MS = Date.parse('2026-12-04T00:00:00Z');
const ACTIVE = ['accepted', 'in_progress'];
const MAX_TRIES = 4;

function num(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

function timeMs(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    const n = Date.parse(v);
    return Number.isFinite(n) ? n : 0;
}

export function formatMoneyL(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '';
    return `L. ${v.toFixed(v % 1 === 0 ? 0 : 2)}`;
}

/** Lo mínimo del viaje para saber qué cambió. */
export function pushStateOf(t) {
    const b = {};
    if (t?.driverBids && typeof t.driverBids === 'object') {
        for (const [id, bid] of Object.entries(t.driverBids)) {
            if (!bid || typeof bid !== 'object') continue;
            b[id] = { p: num(bid.price), c: num(bid.passengerCounterPrice) };
        }
    }
    return {
        s: String(t?.status || ''),
        a: !!t?.driverArrived,
        c: Array.isArray(t?.chat) ? t.chat.length : 0,
        m: Array.isArray(t?.chatMerchant) ? t.chatMerchant.length : 0,
        b,
        n: t?.negotiatedBy === 'driver' ? num(t.negotiatedPrice) : null,
    };
}

const INITIAL_STATE = { s: 'pending', a: false, c: 0, m: 0, b: {}, n: null };

/** Estado «antes»: el guardado; si no hay, el inicial (viaje nuevo) o el actual (viaje viejo). */
export function previousStateOf(t) {
    const saved = t?.workerPushState;
    if (saved && typeof saved === 'object' && typeof saved.s === 'string') {
        return {
            s: saved.s,
            a: !!saved.a,
            c: Number(saved.c) || 0,
            m: Number(saved.m) || 0,
            b: saved.b && typeof saved.b === 'object' ? saved.b : {},
            n: num(saved.n),
        };
    }
    if (timeMs(t?.createdAt) >= TRIP_EVENTS_START_MS) return { ...INITIAL_STATE, b: {} };
    return pushStateOf(t);
}

export function sameState(x, y) {
    return JSON.stringify(normalize(x)) === JSON.stringify(normalize(y));
}

function normalize(st) {
    const b = {};
    Object.keys(st.b || {}).sort().forEach((k) => { b[k] = { p: num(st.b[k]?.p), c: num(st.b[k]?.c) }; });
    return { s: st.s, a: !!st.a, c: st.c, m: st.m, b, n: num(st.n) };
}

/** Quién participa en el viaje (puede pedir que se avise). */
export function isTripParty(t, uid) {
    if (!uid || !t) return false;
    const id = String(uid);
    const ids = [t.clientId, t.driverId, t.lastDriverId, t.merchantId, t.offeredToDriverId]
        .filter(Boolean).map(String);
    if (ids.includes(id)) return true;
    if (t.driverBids && typeof t.driverBids === 'object' && Object.prototype.hasOwnProperty.call(t.driverBids, id)) return true;
    if (Array.isArray(t.candidateDriverIds) && t.candidateDriverIds.map(String).includes(id)) return true;
    return false;
}

function isGuest(uid) {
    return !uid || String(uid).startsWith('guest_');
}

/**
 * Avisos que tocan al pasar de `prev` al viaje `t`.
 * Devuelve [{ uid, title, body, data }] (mismo copy que el servidor viejo).
 */
export function planTripEventPushes(tripId, prev, t) {
    const cur = pushStateOf(t);
    const out = [];
    const push = (uid, title, body, data) => {
        if (isGuest(uid)) return;
        out.push({ uid: String(uid), title, body, data: { tripId, ...data } });
    };

    // —— Chat con el negocio ——
    const chatMerchant = Array.isArray(t.chatMerchant) ? t.chatMerchant : [];
    if (cur.m > prev.m && chatMerchant.length) {
        const msg = chatMerchant[chatMerchant.length - 1] || {};
        const to = msg.sender === t.merchantId ? t.driverId : t.merchantId;
        if (to && msg.sender !== to) {
            const stName = t.deliveryDetails?.storeName || t.deliveryDetails?.restaurant || 'Negocio';
            push(to,
                msg.sender === t.merchantId
                    ? `🏪 ${stName}: ${msg.senderName || 'Mensaje'}`
                    : `🛵 Repartidor (${msg.senderName || t.driverName || 'Envío'})`,
                String(msg.text || '').slice(0, 180),
                {
                    type: 'chat_merchant',
                    storeOrderId: String(t.storeOrderId || ''),
                    openChat: 'true',
                    chatChannel: 'merchant',
                    tag: `chat-merch-${tripId}`,
                });
        }
    }

    // —— Chat del viaje ——
    const chat = Array.isArray(t.chat) ? t.chat : [];
    if (cur.c > prev.c && chat.length) {
        const msg = chat[chat.length - 1] || {};
        const isMerch = msg.channel === 'merchant' || msg.target === 'merchant';
        const to = isMerch
            ? (msg.sender === t.merchantId ? t.driverId : t.merchantId)
            : (msg.sender === t.clientId ? t.driverId : t.clientId);
        if (to && msg.sender !== to) {
            push(to, msg.senderName || 'Nuevo mensaje', String(msg.text || '').slice(0, 180), {
                type: 'chat',
                openChat: 'true',
                tag: `chat-${tripId}`,
            });
        }
    }

    // —— Negociación (viaje buscando conductor) ——
    if (cur.s === 'pending' && t.clientId && !t.driverId && t.negotiationEnabled !== false) {
        let newest = null;
        const bids = t.driverBids && typeof t.driverBids === 'object' ? t.driverBids : {};
        for (const [driverId, bid] of Object.entries(cur.b)) {
            const before = prev.b?.[driverId];
            const isNew = !before;
            const priceChanged = before && num(before.p) !== bid.p;
            if (!isNew && !priceChanged) continue;
            const raw = bids[driverId] || {};
            const at = Number(timeMs(raw.at || raw.updatedAt) || 0);
            if (!newest || at >= newest.at) {
                newest = { driverId, price: bid.p, name: raw.name || raw.driverName || '', at, isNew };
            }
        }
        if (cur.n != null && cur.n !== num(prev.n)) {
            newest = {
                driverId: t.offeredToDriverId || 'driver',
                price: cur.n,
                name: t.offeredToDriverName || t.negotiatedDriverName || 'Un conductor',
                at: Date.now(),
                isNew: true,
            };
        }
        if (newest && newest.price != null) {
            const name = String(newest.name || 'Un conductor').split(' ')[0];
            push(t.clientId,
                newest.isNew ? '💰 ¡Te ofrecieron un precio!' : '💰 Oferta actualizada',
                `${name} ofrece ${formatMoneyL(newest.price) || 'un precio'} por tu viaje. Ábrelo para aceptar o negociar.`,
                {
                    type: 'driver_bid',
                    driverId: newest.driverId || '',
                    driverName: name,
                    price: String(newest.price ?? ''),
                    toneEvent: 'passenger_offer',
                    tag: `driver-bid-${tripId}-${newest.driverId || 'x'}`,
                    openPassenger: 'true',
                    openClient: 'true',
                    superVibrate: 'true',
                });
        }
        for (const [driverId, bid] of Object.entries(cur.b)) {
            if (bid.c == null) continue;
            const before = prev.b?.[driverId];
            if (before && num(before.c) === bid.c) continue;
            push(driverId,
                '📨 Contraoferta del pasajero',
                `El pasajero ofrece ${formatMoneyL(bid.c) || 'otro precio'}. Acepta o pide más.`,
                {
                    type: 'passenger_counter',
                    price: String(bid.c),
                    tag: `passenger-counter-${tripId}-${driverId}`,
                    openDriver: 'true',
                    superVibrate: 'true',
                });
        }
    }

    const wasSearching = prev.s === 'pending' || prev.s === 'verifying' || prev.s === '';

    // —— Conductor aceptó ——
    if (wasSearching && cur.s === 'accepted' && t.clientId) {
        const busy = !!t.driverFinishingOtherTrip;
        push(t.clientId,
            busy ? '¡Conductor reservado!' : '¡Conductor asignado!',
            busy
                ? `${t.driverName || 'Tu conductor'} ya te reservó. Termina su viaje actual y va hacia ti.`
                : `${t.driverName || 'Un conductor'} aceptó tu viaje y va en camino.`,
            {
                type: 'trip_accepted',
                tag: `trip-accepted-${tripId}`,
                openPassenger: 'true',
                openClient: 'true',
                superVibrate: 'true',
            });
    }

    // —— Conductor reservó viaje programado ——
    if (wasSearching && cur.s === 'scheduled' && t.driverId && t.clientId) {
        const whenLabel = schedCopy.formatWeekdayClock(schedCopy.scheduledForMs(t));
        const drv = schedCopy.scheduledReservedDriverPush(t);
        push(t.clientId,
            '📅 Conductor confirmado para tu viaje programado',
            `${t.driverName || 'Un conductor'} te recogerá el ${whenLabel} Te avisaremos antes de la hora.`,
            {
                type: 'trip_scheduled_reserved',
                tag: `trip-sched-res-${tripId}`,
                openPassenger: 'true',
                superVibrate: 'true',
            });
        push(t.driverId, drv.title, drv.body, {
            type: 'trip_scheduled_reserved',
            tag: `trip-sched-drv-${tripId}`,
            openDriver: 'true',
            superVibrate: 'true',
        });
    }

    const isDeliv = isStoreDeliveryTrip(t) || t.serviceType === 'delivery';
    const storeName = t.deliveryDetails?.storeName || t.deliveryDetails?.restaurant || t.originPlaceName || 'el negocio';

    // —— Conductor llegó ——
    if (!prev.a && cur.a && t.clientId && ACTIVE.includes(cur.s)) {
        push(t.clientId,
            isDeliv ? `🏪 El repartidor llegó a ${storeName}` : 'Tu conductor llegó',
            isDeliv ? 'Está recogiendo tu pedido en el negocio para llevártelo.' : 'Ya está en el punto de encuentro.',
            {
                type: 'trip_arrived',
                tag: `trip-arrived-${tripId}`,
                openPassenger: 'true',
                openClient: 'true',
                superVibrate: 'true',
            });
        if (isDeliv && t.merchantId && t.merchantId !== t.clientId) {
            push(t.merchantId,
                '🛵 El repartidor llegó a tu negocio',
                `${t.driverName || 'El repartidor'} está afuera para recoger el pedido.`,
                {
                    type: 'trip_arrived_store',
                    storeOrderId: String(t.storeOrderId || ''),
                    tag: `trip-arrived-store-${tripId}`,
                    superVibrate: 'true',
                });
        }
    }

    // —— Viaje iniciado ——
    if (prev.s !== 'in_progress' && cur.s === 'in_progress' && t.driverId) {
        push(t.driverId,
            isDeliv ? '📦 Pedido recogido · Ruta al cliente' : 'Viaje iniciado',
            isDeliv ? 'Dirígete a la ubicación del cliente para entregar el pedido (sin PIN).' : 'El pasajero confirmó el PIN. Ve al destino.',
            {
                type: 'trip_started',
                tag: `trip-started-${tripId}`,
                openDriver: 'true',
                superVibrate: 'true',
            });
        if (isDeliv && t.clientId && t.clientId !== t.merchantId) {
            push(t.clientId,
                '🛵 ¡Tu pedido va en camino!',
                `${t.driverName || 'El repartidor'} ya recogió tu pedido en ${storeName} y se dirige a tu ubicación.`,
                {
                    type: 'trip_picked_up',
                    storeOrderId: String(t.storeOrderId || ''),
                    tag: `trip-picked-${tripId}`,
                    openPassenger: 'true',
                    openClient: 'true',
                    superVibrate: 'true',
                });
        }
    }

    // —— Cancelado ——
    const driverId = t.driverId || t.lastDriverId || '';
    const hadDriver = ACTIVE.includes(prev.s) || (prev.s === 'scheduled' && driverId);
    if (cur.s === 'cancelled' && prev.s !== 'cancelled') {
        const by = String(t.cancelledBy || '');
        const reason = String(t.cancelReason || '').slice(0, 120);
        const data = { type: 'trip_cancelled', tag: `trip-cancel-${tripId}` };
        if (t.cancelledByStaff) {
            push(t.clientId, 'Tu viaje fue cancelado',
                reason ? `HonduRaite canceló tu viaje. Motivo: ${reason}` : 'HonduRaite canceló tu viaje.',
                { ...data, openPassenger: 'true', openClient: 'true' });
            if (driverId) {
                push(driverId, 'Viaje cancelado por HonduRaite',
                    reason ? `Quedas libre. Motivo: ${reason}` : 'Quedas libre para otros viajes.', data);
            }
        } else if (hadDriver && driverId && by === String(driverId)) {
            push(t.clientId,
                isDeliv ? 'El repartidor canceló el envío' : 'Tu conductor canceló el viaje',
                'Puedes pedir otro desde la app.',
                { ...data, openPassenger: 'true', openClient: 'true' });
        } else if (hadDriver && driverId) {
            push(driverId, 'El pasajero canceló el viaje', 'Quedas libre para otros viajes.', data);
        }
    }

    return out;
}

/**
 * deps: { fs (firestore-rest), appId, sendBatch(jobs) → [{ driverId, sent, tokens }], log }
 */
export function createTripEvents({ fs, appId, sendBatch, log = () => {}, tripStore = null }) {
    const pub = `artifacts/${appId}/public/data`;

    async function tokensFor(uids) {
        const ids = [...new Set(uids)];
        const paths = ids.flatMap((id) => [`${pub}/users/${id}`, `artifacts/${appId}/users/${id}/profile/data`]);
        const got = paths.length ? await fs.batchGet(paths) : new Map();
        const out = new Map();
        ids.forEach((id) => {
            const recs = tokenRecordsFor(got.get(`${pub}/users/${id}`), got.get(`artifacts/${appId}/users/${id}/profile/data`));
            out.set(id, recs.map((r) => r.token));
        });
        return out;
    }

    async function loadTripForEvent(tripId) {
        if (tripStore && typeof tripStore.get === 'function') {
            const d1 = await tripStore.get(tripId);
            if (d1) return { source: 'd1', data: d1, updateTime: d1.updatedAt };
        }
        const snap = await fs.getDoc(`${pub}/trips/${tripId}`);
        if (!snap) return null;
        return { source: 'fs', data: snap.data, updateTime: snap.updateTime, path: `${pub}/trips/${tripId}` };
    }

    async function claimPushState(loaded, tripId, cur) {
        if (loaded.source === 'd1') {
            const latest = await tripStore.get(tripId);
            if (!latest || Number(latest.updatedAt) !== Number(loaded.updateTime)) return false;
            await tripStore.saveWorkerPushState(tripId, cur);
            return true;
        }
        return fs.patchDoc(loaded.path, { workerPushState: cur }, { updateTime: loaded.updateTime });
    }

    /** Revisa el viaje y avisa lo nuevo. `caller`: { uid, staff } de quien hizo el cambio. */
    async function processTripEvent(tripId, caller = {}) {
        for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
            const loaded = await loadTripForEvent(tripId);
            if (!loaded) return { skipped: 'not-found' };
            const t = loaded.data;
            if (!caller.staff && !isTripParty(t, caller.uid)) return { skipped: 'not-party' };
            if (t.isDemandSimulation) return { skipped: 'simulation' };
            const prev = previousStateOf(t);
            const cur = pushStateOf(t);
            const hasSaved = !!(t.workerPushState && typeof t.workerPushState === 'object');
            if (hasSaved && sameState(prev, cur)) return { skipped: 'no-change' };
            const pushes = planTripEventPushes(tripId, prev, t);
            const claimed = await claimPushState(loaded, tripId, cur);
            if (!claimed) continue;
            if (!pushes.length) return { tripId, pushed: 0 };
            const tokens = await tokensFor(pushes.map((p) => p.uid));
            const jobs = pushes.map((p) => ({
                driverId: p.uid,
                title: p.title,
                body: p.body,
                data: { ...p.data, notifiedBy: 'worker' },
                tokens: tokens.get(p.uid) || [],
            }));
            const results = await sendBatch(jobs.filter((j) => j.tokens.length)).catch((e) => {
                log('send error', e?.message || e);
                return [];
            });
            const summary = {
                tripId,
                events: pushes.map((p) => `${p.data.type}>${p.uid.slice(0, 6)}`),
                sent: results.reduce((n, r) => n + (r.sent || 0), 0),
                noToken: jobs.filter((j) => !j.tokens.length).length,
            };
            log('trip-event', JSON.stringify(summary));
            return summary;
        }
        return { skipped: 'busy' };
    }

    return { processTripEvent };
}
