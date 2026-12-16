/**
 * Precio con el que un conductor acepta un viaje en regateo.
 * Solo cuenta la contraoferta o la oferta de ESE conductor.
 * El negotiatedPrice del viaje puede ser la contraoferta a otro.
 */

export const BID_TTL_MS = 4 * 60 * 1000;
export const OFFER_MIN_RATIO = 0.7;
export const OFFER_MAX_RATIO = 2.5;

function roundMoney(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
}

function moneyFromText(value) {
    const raw = String(value || '').replace(/[^\d.,]/g, '').replace(/,/g, '').replace(/^\.+/, '');
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? roundMoney(n) : 0;
}

/** Lo que publicó el pasajero. No usa negotiatedPrice. */
export function publishedTripPrice(trip) {
    const n = Number(trip?.priceNum);
    if (Number.isFinite(n) && n > 0) return roundMoney(n);
    const text = moneyFromText(trip?.price);
    if (text > 0) return text;
    return Number.isFinite(n) ? roundMoney(n) : 0;
}

function counterIsFresh(bid, now) {
    const price = Number(bid?.passengerCounterPrice);
    if (!Number.isFinite(price) || price <= 0) return false;
    const exp = Number(bid.counterExpiresAt || 0);
    if (exp) return now <= exp;
    const at = Number(bid.passengerCounterAt || 0);
    if (at) return now - at < BID_TTL_MS;
    return true;
}

/**
 * Contraoferta vigente de este conductor, si no su oferta, si no el precio publicado.
 * @returns {{ priceNum: number, source: 'counter' | 'offer' | 'published' }}
 */
export function resolveDriverAcceptPrice(trip, driverId, now = Date.now()) {
    const published = publishedTripPrice(trip);
    const bid = driverId ? trip?.driverBids?.[driverId] : null;
    if (bid && counterIsFresh(bid, now)) {
        return { priceNum: roundMoney(bid.passengerCounterPrice), source: 'counter' };
    }
    const offer = Number(bid?.price);
    if (bid && Number.isFinite(offer) && offer > 0) {
        return { priceNum: roundMoney(offer), source: 'offer' };
    }
    return { priceNum: published, source: 'published' };
}

export function priceWithinOfferRange(suggested, price) {
    const s = Number(suggested);
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) return false;
    if (!Number.isFinite(s) || s <= 0) return true;
    const min = Math.max(1, Math.round(s * OFFER_MIN_RATIO));
    const max = Math.max(min, Math.round(s * OFFER_MAX_RATIO));
    return p >= min && p <= max;
}
