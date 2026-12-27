/**
 * Evita borrar y volver a crear la ruta y los pines mientras el pasajero busca conductor.
 * MapLibre pinta el GeoJSON nuevo de forma asíncrona: si se quita la capa, hay fotogramas en blanco.
 */

export function latLngPair(point) {
    if (!point) return null;
    const lat = typeof point.lat === 'function' ? point.lat() : point.lat;
    const lng = typeof point.lng === 'function' ? point.lng() : point.lng;
    const nLat = Number(lat);
    const nLng = Number(lng);
    if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
    return { lat: nLat, lng: nLng };
}

export function routePolylineSignature(path, style = {}) {
    if (!Array.isArray(path) || path.length < 2) return '';
    const start = latLngPair(path[0]);
    const mid = latLngPair(path[Math.floor((path.length - 1) / 2)]);
    const end = latLngPair(path[path.length - 1]);
    if (!start || !mid || !end) return '';
    const round = (n) => Number(n).toFixed(5);
    return [
        path.length,
        `${round(start.lat)},${round(start.lng)}`,
        `${round(mid.lat)},${round(mid.lng)}`,
        `${round(end.lat)},${round(end.lng)}`,
        String(style.color || ''),
        String(style.weight ?? ''),
        String(style.opacity ?? ''),
    ].join('|');
}

export function isAttachedSinglePolyline(poly) {
    if (!poly || Array.isArray(poly)) return false;
    if (typeof poly.setPath !== 'function' || typeof poly.setOptions !== 'function') return false;
    const map = typeof poly.getMap === 'function' ? poly.getMap() : (poly.map || poly._map || null);
    return !!map;
}

export function shouldSkipPassengerBookingRouteCalc(options = {}, state = {}) {
    if (options?.force === true) return false;
    if (state.isSearching) return true;
    if (state.tripActive) return true;
    if (state.tripStatus === 'pending') return true;
    return false;
}

export function passengerBookingRouteState(doc = typeof document !== 'undefined' ? document : null, win = typeof window !== 'undefined' ? window : null) {
    const body = doc?.body;
    const trip = win?.activeTrip || win?.currentActiveTripData || null;
    return {
        isSearching: !!body?.classList?.contains('is-searching'),
        tripActive: !!body?.classList?.contains('trip-active'),
        tripStatus: trip?.status || '',
    };
}

export function routeRedrawDecision({
    path,
    style,
    currentPolyline,
    currentSignature,
    isSearching = false,
} = {}) {
    const signature = routePolylineSignature(path, style);
    const canReuse = isAttachedSinglePolyline(currentPolyline) && !!signature;
    if (canReuse && signature === currentSignature) {
        return { action: 'skip', signature, skipFit: !!isSearching };
    }
    if (canReuse) {
        return { action: 'update', signature, skipFit: false };
    }
    return { action: 'recreate', signature, skipFit: false };
}

export function placeRouteMarkersPlan(originLatLng, destLatLng) {
    return {
        clearOrigin: !originLatLng,
        clearDest: !destLatLng,
        placeOrigin: !!originLatLng,
        placeDest: !!destLatLng,
    };
}
