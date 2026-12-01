/**
 * Cotización por calle con OSRM (sin Google Routes) y ajuste al final del viaje.
 * APP_CONFIG.osrmUrl: base del servidor. Mientras no haya uno propio, la vista
 * previa usa el demo público https://router.project-osrm.org
 */

export const PUBLIC_OSRM = 'https://router.project-osrm.org';
export const STRAIGHT_FACTOR = 1.35;
export const DRIVEN_MAX_KMH = 150;
export const DRIVEN_MAX_ACCURACY_M = 80;
export const QUOTE_OVERAGE = 0.15;

export function osrmBase(config) {
    const raw = config?.osrmUrl || (typeof window !== 'undefined' ? window.APP_CONFIG?.osrmUrl : '') || PUBLIC_OSRM;
    return String(raw || PUBLIC_OSRM).replace(/\/$/, '');
}

/** lon,lat;lon,lat — OSRM pide longitud primero. overview=false no trae geometría. */
export function osrmRouteUrl(base, from, to, { overview = false } = {}) {
    const ov = overview ? 'full' : 'false';
    const geo = overview ? '&geometries=geojson' : '';
    return `${osrmBase({ osrmUrl: base })}/route/v1/driving/${Number(toCoord(from).lng)},${Number(toCoord(from).lat)};${Number(toCoord(to).lng)},${Number(toCoord(to).lat)}?overview=${ov}${geo}`;
}

function toCoord(p) {
    if (!p) return { lat: NaN, lng: NaN };
    const lat = Number(p.lat ?? p.latLng?.lat ?? p.latitude);
    const lng = Number(p.lng ?? p.latLng?.lng ?? p.longitude);
    return { lat, lng };
}

export function haversineMeters(a, b) {
    const A = toCoord(a);
    const B = toCoord(b);
    if (![A.lat, A.lng, B.lat, B.lng].every(Number.isFinite)) return Infinity;
    const R = 6371000;
    const dLat = (B.lat - A.lat) * Math.PI / 180;
    const dLng = (B.lng - A.lng) * Math.PI / 180;
    const s = Math.sin(dLat / 2) ** 2
        + Math.cos(A.lat * Math.PI / 180) * Math.cos(B.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function straightRoute(from, to, factor = STRAIGHT_FACTOR) {
    const A = toCoord(from);
    const B = toCoord(to);
    const meters = haversineMeters(A, B);
    if (!Number.isFinite(meters)) return null;
    const distanceMeters = Math.round(meters * factor);
    const durationMillis = Math.round((distanceMeters / 1000 / 28) * 3600 * 1000);
    return {
        distanceMeters,
        durationMillis,
        staticDurationMillis: durationMillis,
        path: [A, B],
        legs: [{ distanceMeters, durationMillis, staticDurationMillis: durationMillis }],
        estimated: true,
        quoteSource: 'straight'
    };
}

export function parseOsrmRoute(json, from, to) {
    const route = json?.routes?.[0];
    if (!route || json.code !== 'Ok') return null;
    const distanceMeters = Math.round(Number(route.distance) || 0);
    const durationMillis = Math.round((Number(route.duration) || 0) * 1000);
    if (!(distanceMeters > 0)) return null;
    let path = [toCoord(from), toCoord(to)];
    const coords = route.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
        path = coords.map(([lng, lat]) => ({ lat: Number(lat), lng: Number(lng) })).filter((p) => Number.isFinite(p.lat));
    }
    return {
        distanceMeters,
        durationMillis,
        staticDurationMillis: durationMillis,
        path: path.length >= 2 ? path : [toCoord(from), toCoord(to)],
        legs: [{ distanceMeters, durationMillis, staticDurationMillis: durationMillis }],
        estimated: false,
        quoteSource: 'osrm'
    };
}

export async function fetchOsrmRoute(from, to, { base, overview = false, fetchImpl = fetch, retries = 1 } = {}) {
    const url = osrmRouteUrl(base, from, to, { overview });
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const res = await fetchImpl(url);
            if (!res?.ok) throw new Error(`osrm ${res?.status || 'fail'}`);
            const json = await res.json();
            const parsed = parseOsrmRoute(json, from, to);
            if (parsed) return parsed;
            throw new Error(json?.code || 'osrm empty');
        } catch (err) {
            lastErr = err;
        }
    }
    const fallback = straightRoute(from, to, STRAIGHT_FACTOR);
    if (fallback) fallback.osrmError = String(lastErr?.message || lastErr || 'osrm');
    return fallback;
}

/**
 * Misma cuenta de hoy: base + km × tarifa + minutos × tarifa (0 si no hay tarifa por minuto)
 * y después el mínimo. La tarifa fija de zona, si existe, gana y aun así no baja del mínimo.
 */
export function quoteMeterFare({
    base = 0, perKm = 0, perMinute = 0, km = 0, minutes = 0, minFare = 0, fixedPrice = null
} = {}) {
    const min = Math.max(0, Number(minFare) || 0);
    if (Number(fixedPrice) > 0) {
        const fixed = Math.round(Number(fixedPrice) * 100) / 100;
        const price = Math.max(fixed, min);
        return {
            price,
            fixed: true,
            minApplied: min > 0 && fixed < min,
            km: Math.max(0, Number(km) || 0),
            minutes: Math.max(0, Number(minutes) || 0)
        };
    }
    const distance = Math.max(0, Number(km) || 0);
    const mins = Math.max(0, Number(minutes) || 0);
    let raw = (Number(base) || 0) + distance * (Number(perKm) || 0) + mins * (Number(perMinute) || 0);
    raw = Math.round(raw * 100) / 100;
    const minApplied = min > 0 && raw < min;
    return {
        price: minApplied ? min : raw,
        fixed: false,
        minApplied,
        km: distance,
        minutes: mins
    };
}

/**
 * Al final: si lo recorrido supera lo cotizado en más de 15 % o cambió el destino,
 * se recalcula. Si no, se honra la cotización. Nunca por debajo del mínimo.
 */
export function settleTripFare({
    quotedPrice = 0,
    quotedKm = 0,
    actualKm = 0,
    actualMinutes = 0,
    destChanged = false,
    base = 0,
    perKm = 0,
    perMinute = 0,
    minFare = 0,
    fixedPrice = null
} = {}) {
    const quoted = Math.max(0, Number(quotedPrice) || 0);
    const qKm = Math.max(0, Number(quotedKm) || 0);
    const aKm = Math.max(0, Number(actualKm) || 0);
    const longer = qKm > 0 && aKm > qKm * (1 + QUOTE_OVERAGE);
    if (!longer && !destChanged) {
        const price = Math.max(quoted, Math.max(0, Number(minFare) || 0));
        return {
            price,
            changed: price !== quoted,
            reason: price !== quoted ? 'Se aplicó la tarifa mínima' : '',
            honored: true
        };
    }
    const next = quoteMeterFare({
        base, perKm, perMinute, km: aKm, minutes: actualMinutes, minFare, fixedPrice: destChanged ? null : fixedPrice
    });
    const reason = destChanged
        ? 'Cambió el destino, se cobró la ruta real'
        : 'La ruta real superó la cotización en más de 15 %';
    return {
        price: next.price,
        changed: Math.abs(next.price - quoted) >= 0.5,
        reason,
        honored: false,
        minApplied: next.minApplied
    };
}

/** Un punto nuevo del GPS. null = no sumar (salto o precisión mala). */
export function drivenSegmentMeters(prev, next) {
    if (!next || next.lat == null || next.lng == null) return null;
    const acc = Number(next.accuracy);
    if (Number.isFinite(acc) && acc > DRIVEN_MAX_ACCURACY_M) return null;
    if (!prev || prev.lat == null) return 0;
    const meters = haversineMeters(prev, next);
    if (!Number.isFinite(meters)) return null;
    const dt = (Number(next.at) - Number(prev.at)) / 1000;
    if (dt > 0) {
        const kmh = (meters / 1000) / (dt / 3600);
        if (kmh > DRIVEN_MAX_KMH) return null;
    }
    return meters;
}

export function destinationMoved(quoted, current, thresholdM = 150) {
    if (!quoted || quoted.lat == null || !current || current.lat == null) return false;
    return haversineMeters(quoted, current) > thresholdM;
}

if (typeof window !== 'undefined') {
    window.hrOsrmDrivingRoute = async (from, to, opts = {}) => {
        try {
            const { APP_CONFIG } = await import('./config.js');
            return await fetchOsrmRoute(from, to, {
                base: APP_CONFIG.osrmUrl,
                overview: opts.path !== false,
                retries: 1
            });
        } catch (err) {
            console.warn('[osrm]', err?.message || err);
            return straightRoute(from, to, STRAIGHT_FACTOR);
        }
    };
    window.hrSettleTripFare = settleTripFare;
    window.hrQuoteMeterFare = quoteMeterFare;
    window.hrDrivenSegmentMeters = drivenSegmentMeters;
    window.hrDestinationMoved = destinationMoved;
}
