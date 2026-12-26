/** Distancia de un conductor hacia el origen. (0,0), NaN o más de 200 km no se muestran. */
export const DRIVER_DISTANCE_MAX_KM = 200;

export function isUsableLatLng(lat, lng) {
    if (lat == null || lng == null || lat === '' || lng === '') return false;
    const a = Number(lat);
    const b = Number(lng);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (a === 0 && b === 0) return false;
    if (Math.abs(a) > 90 || Math.abs(b) > 180) return false;
    return true;
}

export function usableDriverDistanceKm(km) {
    const n = Number(km);
    if (!Number.isFinite(n) || n < 0) return null;
    if (n > DRIVER_DISTANCE_MAX_KM) return null;
    return n;
}

export function formatPassengerDriverDistance(km) {
    const n = usableDriverDistanceKm(km);
    if (n == null) return '';
    if (n < 0.95) return `a ${Math.max(100, Math.round(n * 10) * 100)} m`;
    return `a ${n.toFixed(1)} km`;
}

export function formatOfferDistanceKm(km) {
    const n = usableDriverDistanceKm(km);
    if (n == null) return '';
    return `${n.toFixed(1)} km`;
}
