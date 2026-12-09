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

if (typeof window !== 'undefined') window.__hrDecideMarkerMotion = decideMarkerMotion;
