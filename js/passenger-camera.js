/**
 * Encuadre del pasajero mientras el conductor va en camino.
 * Se ven el carro y el pin que toca (recogida, o destino ya en viaje).
 * No se centra solo en el cliente, y no se reencuadra en cada GPS.
 */
export const PASSENGER_CAMERA_HOLD_MS = 25000;

export function validPoint(p) {
    const lat = Number(p?.lat);
    const lng = Number(p?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) return null;
    return { lat, lng };
}

export function pointMeters(a, b) {
    if (!a || !b) return Infinity;
    const R = 6371000;
    const toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR;
    const dLng = (b.lng - a.lng) * toR;
    const x = Math.sin(dLat / 2) ** 2
        + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

/** Yendo a recoger: conductor + recogida. En viaje: conductor + destino. */
export function passengerFitPoints(phase, driver, pickup, destination) {
    const car = validPoint(driver);
    if (!car) return [];
    const enViaje = phase === 'destination' || phase === 'en_viaje';
    const end = validPoint(enViaje ? destination : pickup);
    if (!end || pointMeters(car, end) < 20) return [car];
    return [car, end];
}

export function passengerMapPadding() {
    return { top: 156, right: 40, bottom: 210, left: 40 };
}

/**
 * No reencuadrar si el usuario acaba de mover el mapa, ni en cada tick
 * si el carro sigue dentro de la vista.
 */
export function shouldRefitPassengerCamera({ holdUntil = 0, now = 0, fitted = false, driverOutside = true, force = false } = {}) {
    if (force) return true;
    if (holdUntil && now < holdUntil) return false;
    if (!fitted) return true;
    return driverOutside === true;
}

if (typeof window !== 'undefined') {
    window.__hrPassengerFitPoints = passengerFitPoints;
    window.__hrPassengerMapPadding = passengerMapPadding;
    window.__hrShouldRefitPassengerCamera = shouldRefitPassengerCamera;
    window.__hrPassengerCameraHoldMs = PASSENGER_CAMERA_HOLD_MS;
}
