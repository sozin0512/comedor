/**
 * Precio con el que un conductor toca ACEPTAR.
 * ACEPTAR cierra al precio que publicó el pasajero.
 * La oferta propia del conductor no cuenta: el pasajero la acepta desde su lista.
 * Sí cuenta la contraoferta vigente del pasajero a ESE conductor.
 * negotiatedPrice del viaje puede ser la contraoferta a otro.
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
 * Contraoferta vigente de este conductor, o el precio publicado por el pasajero.
 * @returns {{ priceNum: number, source: 'counter' | 'published' }}
 */
export function resolveDriverAcceptPrice(trip, driverId, now = Date.now()) {
    const published = publishedTripPrice(trip);
    const bid = driverId ? trip?.driverBids?.[driverId] : null;
    if (bid && counterIsFresh(bid, now)) {
        return { priceNum: roundMoney(bid.passengerCounterPrice), source: 'counter' };
    }
    return { priceNum: published, source: 'published' };
}

export function offerPriceBounds(suggested) {
    const s = Number(suggested);
    if (!Number.isFinite(s) || s <= 0) return null;
    const min = Math.max(1, Math.round(s * OFFER_MIN_RATIO));
    const max = Math.max(min, Math.round(s * OFFER_MAX_RATIO));
    return { min, max };
}

export function priceWithinOfferRange(suggested, price) {
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) return false;
    const bounds = offerPriceBounds(suggested);
    if (!bounds) return true;
    return p >= bounds.min && p <= bounds.max;
}

/** Mensaje en lempiras si el precio sale del 70%–250% del sugerido. */
export function offerOutOfRangeMessage(suggested, price) {
    const p = Math.round(Number(price));
    if (!Number.isFinite(p) || p <= 0) return 'Precio inválido.';
    const bounds = offerPriceBounds(suggested);
    if (!bounds) return '';
    if (p < bounds.min || p > bounds.max) {
        return `El precio debe estar entre L. ${bounds.min} y L. ${bounds.max}.`;
    }
    return '';
}

export function tripSuggestedFare(trip) {
    const s = Number(trip?.suggestedPriceNum || trip?.originalPriceNum || trip?.priceNum);
    return Number.isFinite(s) && s > 0 ? s : 0;
}
