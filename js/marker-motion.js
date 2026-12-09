/**
 * ¿Hay que mover el carro en el mapa?
 * Un solo punto aceptado por marcador. Un fix más viejo se ignora.
 * Menos de 8 m (o velocidad ~0) no mueve el carro ni el inicio de la ruta:
 * el GPS quieto rebota y, si además se pega a la línea, el carro salta
 * entre dos puntos cercanos.
 */
export const MARKER_HOLD_METERS = 8;

export function markerMeters(a, b) {
    if (!a || !b || a.lat == null || b.lat == null) return Infinity;
    const R = 6371000;
    const toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR;
    const dLng = (b.lng - a.lng) * toR;
    const x = Math.sin(dLat / 2) ** 2
        + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

/**
 * prev: { lat, lng, heading, at, rawLat, rawLng } del último fix ACEPTADO
 * next: { lat, lng, heading, at, speed }
 * Devuelve { accept, reason, lat, lng, heading, at, rawLat, rawLng }
 */
export function decideMarkerMotion(prev, next, { holdMeters = MARKER_HOLD_METERS } = {}) {
    const lat = Number(next?.lat);
    const lng = Number(next?.lng);
    const at = Number(next?.at) || 0;
    const heading = Number.isFinite(Number(next?.heading)) ? Number(next.heading) : null;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return { accept: false, reason: 'bad', ...(prev || {}) };
    }
    if (!prev || prev.lat == null || !Number.isFinite(Number(prev.lat))) {
        return {
            accept: true, reason: 'first', lat, lng,
            heading: heading ?? 0, at: at || Date.now(), rawLat: lat, rawLng: lng,
        };
    }
    if (at && prev.at && at + 200 < prev.at) {
        return {
            accept: false, reason: 'stale',
            lat: prev.lat, lng: prev.lng, heading: prev.heading, at: prev.at,
            rawLat: prev.rawLat, rawLng: prev.rawLng,
        };
    }
    const raw = (prev.rawLat != null) ? { lat: prev.rawLat, lng: prev.rawLng } : prev;
    const dist = markerMeters(raw, { lat, lng });
    const dt = at && prev.at ? (at - prev.at) / 1000 : 0;
    const speed = Number.isFinite(Number(next?.speed))
        ? Number(next.speed)
        : (dt > 0.4 ? dist / dt : null);
    // Un salto de cientos de metros en un segundo no es la moto: es el otro extremo de la ruta.
    const tooFast = dt >= 0.3 && dist / dt > 45;
    const sameInstantJump = (dt === 0 || dt < 0.3) && dist > 80;
    if (tooFast || sameInstantJump) {
        return {
            accept: false, reason: 'teleport',
            lat: prev.lat, lng: prev.lng, heading: prev.heading, at: prev.at,
            rawLat: prev.rawLat, rawLng: prev.rawLng,
        };
    }
    const still = dist < holdMeters || (speed != null && speed < 0.8 && dist < holdMeters * 1.5);
    if (still) {
        return {
            accept: false, reason: 'still',
            lat: prev.lat, lng: prev.lng, heading: prev.heading,
            at: Math.max(prev.at || 0, at),
            rawLat: prev.rawLat, rawLng: prev.rawLng,
        };
    }
    return {
        accept: true, reason: 'move', lat, lng,
        heading: heading != null ? heading : prev.heading,
        at: at || Date.now(), rawLat: lat, rawLng: lng,
    };
}

/**
 * Proyección sobre la ruta, solo si el GPS está cerca de ESE tramo.
 * No devuelve el inicio ni el final si el conductor no está realmente ahí.
 * Sin coordenadas válidas: null. Nunca se inventa el pin del cliente.
 */
export function projectOntoRoute(path, pos, { maxMeters = 40 } = {}) {
    if (!Array.isArray(path) || path.length < 2 || !pos) return null;
    const lat = Number(pos.lat);
    const lng = Number(pos.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) return null;
    let best = null;
    let bestD = Infinity;
    for (let i = 0; i < path.length - 1; i += 1) {
        const a = path[i];
        const b = path[i + 1];
        if (a?.lat == null || b?.lat == null) continue;
        const proj = projectSegmentMeters(a, b, { lat, lng });
        if (!proj || proj.d > bestD) continue;
        bestD = proj.d;
        const heading = Math.atan2(b.lng - a.lng, b.lat - a.lat) * 180 / Math.PI;
        best = { lat: proj.lat, lng: proj.lng, heading, d: proj.d };
    }
    if (!best || bestD > maxMeters) return null;
    const start = path[0];
    const end = path[path.length - 1];
    if (markerMeters(best, start) < 30 && markerMeters(pos, start) > maxMeters) return null;
    if (markerMeters(best, end) < 30 && markerMeters(pos, end) > maxMeters) return null;
    return { lat: best.lat, lng: best.lng, heading: best.heading, distanceMeters: bestD };
}

function projectSegmentMeters(a, b, p) {
    const kx = 111320 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
    const ky = 110540;
    const bx = (b.lng - a.lng) * kx;
    const by = (b.lat - a.lat) * ky;
    const px = (p.lng - a.lng) * kx;
    const py = (p.lat - a.lat) * ky;
    const len2 = bx * bx + by * by;
    if (len2 < 1) return null;
    let t = (px * bx + py * by) / len2;
    t = Math.max(0, Math.min(1, t));
    const qx = bx * t;
    const qy = by * t;
    return {
        lat: a.lat + qy / ky,
        lng: a.lng + qx / kx,
        d: Math.hypot(px - qx, py - qy),
    };
}

/** GPS del conductor. Si falta lat/lng, null: no se usa el pin de recogida ni el destino. */
export function driverCoordFix(payload) {
    const lat = Number(payload?.lat ?? payload?.driverLiveLat);
    const lng = Number(payload?.lng ?? payload?.driverLiveLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) return null;
    return {
        lat,
        lng,
        heading: Number(payload?.heading ?? payload?.driverLiveHeading),
        at: Number(payload?.at ?? payload?.updatedAt ?? payload?.driverLiveUpdatedAt) || 0,
    };
}

if (typeof window !== 'undefined') {
    window.__hrDecideMarkerMotion = decideMarkerMotion;
    window.__hrProjectOntoRoute = projectOntoRoute;
    window.__hrDriverCoordFix = driverCoordFix;
}
