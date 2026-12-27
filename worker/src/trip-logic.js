/** Reglas del viaje. Firestore no interviene. */
import { priceWithinOfferRange, resolveDriverAcceptPrice } from '../../js/accept-price.mjs';

const CLIENT_CANCEL = ['pending', 'scheduled', 'accepted', 'in_progress'];
const DRIVER_CANCEL = ['accepted', 'in_progress', 'scheduled'];
const STAFF_CANCEL = ['pending', 'accepted', 'in_progress', 'scheduled', 'verifying'];
const OPEN = ['pending', 'scheduled'];
const ACTIVE = ['pending', 'scheduled', 'accepted', 'in_progress'];

const IMMUTABLE = new Set(['id', 'clientId', 'backend', 'createdAt']);

export function newTripId() {
    const bytes = crypto.getRandomValues(new Uint8Array(9));
    let hex = '';
    for (const b of bytes) hex += b.toString(16).padStart(2, '0');
    return `t_${hex}`;
}

function stampValue(value, now) {
    if (Array.isArray(value)) return value.map((item) => stampValue(item, now));
    if (value && typeof value === 'object') {
        if (value.$ts === 1 && Object.keys(value).length === 1) return now;
        const out = {};
        for (const [k, v] of Object.entries(value)) out[k] = stampValue(v, now);
        return out;
    }
    return value;
}

export function fail(status, code, message) {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    return err;
}

function stripHeavy(value) {
    if (Array.isArray(value)) return value.map(stripHeavy);
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (typeof v === 'string' && v.startsWith('data:')) continue;
            out[k] = stripHeavy(v);
        }
        return out;
    }
    return value;
}

export function createTripRecord(input, actor, now, id) {
    const src = input && typeof input === 'object' ? input : {};
    let trip = stripHeavy(stampValue(src, now));
    trip.id = id;
    trip.backend = 'd1';
    trip.status = 'pending';
    trip.clientId = actor.uid;
    trip.driverId = null;
    trip.driverFinishingOtherTrip = false;
    trip.driverBusyOnTripId = null;
    trip.createdAt = now;
    trip.updatedAt = now;
    if (!trip.origin && !trip.destination) {
        throw fail(400, 'invalid-argument', 'Falta el origen o el destino.');
    }
    if (JSON.stringify(trip).length > 100_000) {
        for (const key of ['clientPhoto', 'vehiclePhotos', 'documentsPhotos', 'cascoPhotos', 'chat', 'routePoints', 'polyline']) {
            delete trip[key];
        }
    }
    if (JSON.stringify(trip).length > 120_000) throw fail(413, 'payload-too-large', 'El viaje es demasiado grande.');
    return trip;
}

export function acceptTrip(trip, actor, fields, otherActive, now) {
    if (!trip) throw fail(404, 'not-found', 'El viaje no existe.');
    if (actor.uid === trip.clientId) throw fail(403, 'permission-denied', 'No puedes tomar tu propio viaje.');
    if (!OPEN.includes(trip.status) || (trip.driverId && trip.driverId !== actor.uid)) {
        throw fail(409, 'failed-precondition', 'Otro conductor ya tomó este viaje.');
    }
    const patch = stampValue(fields || {}, now);
    const next = { ...trip };
    const allowed = [
        'status', 'driverId', 'driverName', 'driverPhone', 'driverPhoto', 'driverVehicle',
        'driverVehiclePhotos', 'driverVehicleType', 'serviceType', 'driverRating', 'pin',
        'driverArrived', 'acceptedAt', 'offeredToDriverId', 'offeredToDriverName', 'offerSentAt',
        'offerDistanceKm', 'candidateDriverIds', 'scheduledDriverReserved', 'scheduledReservedAt',
    ];
    for (const key of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
    }
    // El precio lo calcula el viaje guardado. price / priceNum del cliente se ignoran.
    const agreed = resolveDriverAcceptPrice(trip, actor.uid, now);
    if (negotiationAllowed(trip)) {
        const suggested = Number(trip.suggestedPriceNum || trip.originalPriceNum || 0);
        if (suggested > 0 && !priceWithinOfferRange(suggested, agreed.priceNum)) {
            throw fail(400, 'invalid-argument', 'El precio acordado está fuera del rango permitido.');
        }
    }
    next.priceNum = agreed.priceNum;
    if (agreed.priceNum > 0) next.price = `L. ${agreed.priceNum}`;
    if (agreed.source === 'published') {
        next.negotiatedPrice = null;
        next.negotiatedBy = null;
    } else {
        next.negotiatedPrice = agreed.priceNum;
        next.negotiatedBy = 'agreed';
    }
    next.driverId = actor.uid;
    next.status = patch.status === 'scheduled' ? 'scheduled' : 'accepted';
    next.driverArrived = false;
    next.acceptedAt = next.acceptedAt || now;
    next.pin = tripPin(next);
    const ownBid = trip.driverBids?.[actor.uid];
    if (ownBid) {
        next.driverName = next.driverName || ownBid.name || null;
        next.driverPhone = next.driverPhone || ownBid.phone || null;
        next.driverPhoto = next.driverPhoto || ownBid.photo || null;
        next.driverVehicle = next.driverVehicle || ownBid.vehicle || null;
        next.driverVehicleType = next.driverVehicleType || ownBid.vehicleType || trip.serviceType || 'auto';
        next.driverRating = next.driverRating || ownBid.rating || '5.0';
    }
    // El otro viaje puede seguir en Firestore durante el cambio. Si D1 no lo ve, vale lo que dice el conductor.
    next.driverFinishingOtherTrip = !!otherActive || !!patch.driverFinishingOtherTrip;
    next.driverBusyOnTripId = otherActive ? otherActive.id : (patch.driverBusyOnTripId || null);
    next.updatedAt = now;
    next.backend = 'd1';
    return next;
}

function clearPendingOffers(trip) {
    return {
        ...trip,
        offeredToDriverId: null,
        offeredToDriverName: null,
        candidateDriverIds: [],
        offerSentAt: null,
        offerDistanceKm: null,
        offerToBusyDriver: false,
        offerSearchTier: null,
        driverBids: {},
    };
}

function cancelReasonOf(extra) {
    const reason = String(extra?.reason || '').trim().slice(0, 300);
    return reason || null;
}

export function cancelTrip(trip, actor, now, extra = {}) {
    if (!trip) throw fail(404, 'not-found', 'El viaje no existe.');
    const isClient = trip.clientId === actor.uid;
    const isDriver = !!trip.driverId && trip.driverId === actor.uid;
    const isStaff = actor?.staff === true;
    if (!isClient && !isDriver && !isStaff) {
        throw fail(403, 'permission-denied', 'No participas en este viaje.');
    }
    const allowed = isStaff ? STAFF_CANCEL : (isClient ? CLIENT_CANCEL : DRIVER_CANCEL);
    if (!allowed.includes(trip.status)) {
        throw fail(403, 'permission-denied', 'Este viaje ya no se puede cancelar.');
    }
    const reason = cancelReasonOf(extra);
    const next = {
        ...clearPendingOffers(trip),
        status: 'cancelled',
        cancelledBy: actor.uid,
        cancelledFromStatus: trip.status,
        cancelledAt: now,
        lastDriverId: trip.driverId || trip.lastDriverId || null,
        lastDriverName: trip.driverName || trip.lastDriverName || null,
        driverFinishingOtherTrip: false,
        updatedAt: now,
        backend: 'd1',
    };
    if (isStaff) {
        next.cancelledByStaff = true;
        next.cancelledByRole = actor.staffRole || actor.role || 'supervisor';
        next.cancelledByEmail = actor.email || '';
        next.cancelReason = reason;
    } else if (reason) {
        next.cancelReason = reason;
    }
    return next;
}

const DRIVER_STATUS = new Set(['accepted', 'in_progress', 'completed', 'cancelled', 'scheduled']);

function sameUnionItem(a, b) {
    if (a && b && typeof a === 'object' && typeof b === 'object' && a.id != null && b.id != null && a.id === b.id) {
        return true;
    }
    if (a === b) return true;
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch (_) {
        return false;
    }
}

function applyArrayUnion(prev, items) {
    const next = Array.isArray(prev) ? [...prev] : [];
    for (const item of Array.isArray(items) ? items : []) {
        if (!next.some((existing) => sameUnionItem(existing, item))) next.push(item);
    }
    return next;
}

function applyArrayRemove(prev, items) {
    const base = Array.isArray(prev) ? prev : [];
    const remove = Array.isArray(items) ? items : [];
    return base.filter((existing) => !remove.some((item) => sameUnionItem(existing, item)));
}

function arraySentinel(value, key) {
    return !!(value && typeof value === 'object' && !Array.isArray(value)
        && Array.isArray(value[key]) && Object.keys(value).length === 1);
}

export function applyTripPatch(trip, actor, patch, now) {
    if (!trip) throw fail(404, 'not-found', 'El viaje no existe.');
    const isClient = trip.clientId === actor.uid;
    const isDriver = !!trip.driverId && trip.driverId === actor.uid;
    if (!isClient && !isDriver) throw fail(403, 'permission-denied', 'No participas en este viaje.');
    const src = stampValue(patch || {}, now);
    const next = { ...trip };
    for (const [key, value] of Object.entries(src)) {
        if (IMMUTABLE.has(key)) continue;
        if (/^driverLive/.test(key)) continue;
        if (arraySentinel(value, '$arrayUnion')) {
            next[key] = applyArrayUnion(next[key], value.$arrayUnion);
            continue;
        }
        if (arraySentinel(value, '$arrayRemove')) {
            next[key] = applyArrayRemove(next[key], value.$arrayRemove);
            continue;
        }
        next[key] = value;
    }
    if (src.priceNum != null && Number(src.priceNum) !== Number(trip.priceNum)) {
        const nextPrice = Math.round(Number(src.priceNum) * 100) / 100;
        const prevPrice = Math.round(Number(trip.priceNum) * 100) / 100;
        if (!isClient || trip.status !== 'pending' || trip.driverId) {
            throw fail(403, 'permission-denied', 'Solo el pasajero puede subir el precio de una solicitud pendiente.');
        }
        if (!(nextPrice > prevPrice)) {
            throw fail(409, 'failed-precondition', 'El nuevo precio tiene que ser mayor.');
        }
        next.priceNum = nextPrice;
        next.previousPriceNum = prevPrice;
        next.priceBoostCount = (Number(trip.priceBoostCount) || 0) + 1;
        next.priceBoostedAt = now;
        if (!src.price) next.price = `L. ${nextPrice}`;
    }
    if (src.status && src.status !== trip.status) {
        if (src.status === 'cancelled') return cancelTrip(trip, actor, now);
        if (!isDriver || !DRIVER_STATUS.has(src.status)) {
            throw fail(403, 'permission-denied', 'No puedes cambiar el viaje a ese estado.');
        }
        if (src.status === 'in_progress' && !['accepted', 'scheduled', 'in_progress'].includes(trip.status)) {
            throw fail(409, 'failed-precondition', 'El viaje no está listo para iniciar.');
        }
        if (src.status === 'completed' && !['accepted', 'in_progress', 'scheduled'].includes(trip.status)) {
            throw fail(409, 'failed-precondition', 'El viaje no se puede terminar desde aquí.');
        }
        next.status = src.status;
    } else if (!ACTIVE.includes(trip.status) && !isDriver) {
        throw fail(409, 'failed-precondition', 'Este viaje ya terminó.');
    }
    if (src.driverId && src.driverId !== trip.driverId && src.driverId !== actor.uid) {
        throw fail(403, 'permission-denied', 'No puedes reasignar el conductor.');
    }
    next.driverId = next.driverId || null;
    next.updatedAt = now;
    next.backend = 'd1';
    return next;
}

const BID_TTL_MS = 4 * 60 * 1000;
const OFFER_MIN_RATIO = 0.7;
const OFFER_MAX_RATIO = 2.5;

export function negotiationAllowed(trip) {
    if (!trip || trip.status !== 'pending') return false;
    if (trip.birthdayFree || trip.paymentMethod === 'birthday_gift') return false;
    if (trip.paymentMethod === 'saldo') return false;
    if (trip.zoneBilling === true || trip.billingMode === 'zone') return false;
    if (trip.negotiationEnabled === false) return false;
    return true;
}

export function clampOffer(suggested, price) {
    const p = Math.round(Number(price));
    const s = Number(suggested);
    if (!Number.isFinite(p) || p <= 0) return { ok: false, message: 'Precio inválido.' };
    if (Number.isFinite(s) && s > 0) {
        const min = Math.max(1, Math.round(s * OFFER_MIN_RATIO));
        const max = Math.max(min, Math.round(s * OFFER_MAX_RATIO));
        if (p < min || p > max) return { ok: false, message: `El precio debe estar entre L. ${min} y L. ${max}.` };
    }
    return { ok: true, price: p };
}

export function placeDriverBid(trip, actor, fields, now) {
    if (!negotiationAllowed(trip)) throw fail(409, 'failed-precondition', 'Este viaje no se regatea.');
    if (!actor?.uid || actor.uid === trip.clientId) {
        throw fail(403, 'permission-denied', 'Solo un conductor puede ofertar.');
    }
    const suggested = Number(trip.suggestedPriceNum || trip.originalPriceNum || trip.priceNum);
    const check = clampOffer(suggested, fields?.price);
    if (!check.ok) throw fail(400, 'invalid-argument', check.message);
    const bids = { ...(trip.driverBids || {}) };
    const prev = bids[actor.uid] || {};
    bids[actor.uid] = {
        driverId: actor.uid,
        name: String(fields?.name || prev.name || 'Conductor').slice(0, 80),
        photo: fields?.photo || fields?.driverPhoto || prev.photo || null,
        rating: fields?.rating || prev.rating || '5.0',
        price: check.price,
        vehicleType: fields?.vehicleType || prev.vehicleType || 'auto',
        vehicle: fields?.vehicle || fields?.driverVehicle || prev.vehicle || null,
        phone: fields?.phone || fields?.driverPhone || prev.phone || null,
        plate: fields?.plate || prev.plate || null,
        distanceKm: fields?.distanceKm ?? prev.distanceKm ?? null,
        at: prev.at || now,
        updatedAt: now,
        expiresAt: now + BID_TTL_MS,
        passengerCounterPrice: null,
        passengerCounterAt: null,
    };
    return { ...trip, driverBids: bids, updatedAt: now, backend: 'd1' };
}

export function placePassengerCounter(trip, actor, driverId, price, now) {
    if (!negotiationAllowed(trip)) throw fail(409, 'failed-precondition', 'Este viaje no se regatea.');
    if (actor?.uid !== trip.clientId) throw fail(403, 'permission-denied', 'Solo el pasajero puede contraofertar.');
    const bid = trip.driverBids?.[driverId];
    if (!bid?.price) throw fail(404, 'not-found', 'Esa oferta ya no está.');
    if (bid.expiresAt && now > Number(bid.expiresAt)) {
        throw fail(409, 'failed-precondition', 'La oferta ya venció.');
    }
    const suggested = Number(trip.suggestedPriceNum || trip.originalPriceNum || trip.priceNum);
    const check = clampOffer(suggested, price);
    if (!check.ok) throw fail(400, 'invalid-argument', check.message);
    const bids = { ...trip.driverBids, [driverId]: { ...bid, passengerCounterPrice: check.price, passengerCounterAt: now, updatedAt: now, expiresAt: now + BID_TTL_MS } };
    return {
        ...trip,
        driverBids: bids,
        negotiatedPrice: check.price,
        negotiatedBy: 'passenger',
        passengerCounterTargetDriverId: driverId,
        updatedAt: now,
        backend: 'd1',
    };
}

function tripPin(trip) {
    const existing = String(trip?.pin || '').replace(/\D/g, '');
    if (existing.length === 4) return existing;
    return String(1000 + Math.floor(Math.random() * 9000));
}

/** El pasajero rechaza la oferta de un conductor. */
export function declineDriverBid(trip, actor, driverId, now) {
    if (!trip || trip.status !== 'pending') throw fail(409, 'failed-precondition', 'Este viaje ya no está disponible.');
    if (actor?.uid !== trip.clientId) throw fail(403, 'permission-denied', 'Solo el pasajero puede rechazar una oferta.');
    if (!driverId || !trip.driverBids?.[driverId]) throw fail(404, 'not-found', 'Esa oferta ya no está.');
    const bids = { ...trip.driverBids };
    delete bids[driverId];
    return { ...trip, driverBids: bids, updatedAt: now, backend: 'd1' };
}

/** El pasajero elige la oferta del conductor. El precio acordado queda en priceNum. */
export function takeDriverBid(trip, actor, driverId, now) {
    if (!trip || trip.status !== 'pending') throw fail(409, 'failed-precondition', 'Este viaje ya no está disponible.');
    if (actor?.uid !== trip.clientId) throw fail(403, 'permission-denied', 'Solo el pasajero puede aceptar.');
    const bid = trip.driverBids?.[driverId];
    if (!bid?.price) throw fail(404, 'not-found', 'Esa oferta ya no está.');
    if (bid.passengerCounterPrice) {
        throw fail(409, 'failed-precondition', 'Esperá a que el conductor acepte tu contraoferta.');
    }
    if (bid.expiresAt && now > Number(bid.expiresAt)) {
        throw fail(409, 'failed-precondition', 'La oferta ya venció.');
    }
    const priceNum = Number(bid.price);
    return {
        ...trip,
        status: 'accepted',
        driverId,
        driverName: bid.name || null,
        driverPhone: bid.phone || trip.driverPhone || null,
        driverPhoto: bid.photo || null,
        driverVehicle: bid.vehicle || trip.driverVehicle || null,
        driverVehicleType: bid.vehicleType || trip.serviceType || 'auto',
        driverRating: bid.rating || '5.0',
        pin: tripPin(trip),
        priceNum,
        price: `L. ${priceNum}`,
        negotiatedPrice: priceNum,
        negotiatedBy: 'agreed',
        acceptedAt: now,
        driverArrived: false,
        updatedAt: now,
        backend: 'd1',
    };
}

export const VIEWER_KEEP_MS = 45_000;

/** El conductor sigue mirando. No depende de Firestore. */
export function recordTripView(trip, actor, fields, now) {
    if (!trip) throw fail(404, 'not-found', 'El viaje no existe.');
    if (trip.status !== 'pending') throw fail(409, 'failed-precondition', 'Este viaje ya no se está buscando.');
    if (!actor?.uid || actor.uid === trip.clientId) {
        throw fail(403, 'permission-denied', 'No podés marcarte como quien mira.');
    }
    const prev = trip.viewedBy && typeof trip.viewedBy === 'object' && !Array.isArray(trip.viewedBy)
        ? { ...trip.viewedBy }
        : {};
    const old = prev[actor.uid] && typeof prev[actor.uid] === 'object' ? prev[actor.uid] : {};
    const lat = Number(fields?.lat);
    const lng = Number(fields?.lng);
    prev[actor.uid] = {
        driverId: actor.uid,
        name: String(fields?.name || old.name || 'Conductor').slice(0, 80),
        photo: fields?.photo || old.photo || null,
        rating: fields?.rating || old.rating || null,
        vehicleType: fields?.vehicleType || old.vehicleType || null,
        lat: Number.isFinite(lat) ? lat : (old.lat ?? null),
        lng: Number.isFinite(lng) ? lng : (old.lng ?? null),
        viewedAt: Number(old.viewedAt) || now,
        lastViewedAt: now,
    };
    const viewedBy = {};
    for (const [id, entry] of Object.entries(prev)) {
        const at = Number(entry?.lastViewedAt || entry?.viewedAt || 0);
        if (at && now - at <= VIEWER_KEEP_MS) viewedBy[id] = entry;
    }
    return { ...trip, viewedBy, updatedAt: now, backend: 'd1' };
}

export function canReadTrip(trip, uid) {
    if (!trip || !uid) return false;
    if (trip.clientId === uid || trip.driverId === uid) return true;
    return OPEN.includes(trip.status) && !trip.driverId;
}
