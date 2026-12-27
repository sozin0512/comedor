/**
 * GPS real para el respaldo de flota. Nunca usa el pin de recogida (originLat/originLng).
 */

export function supervisorPassengerHidesFleetDriver(trip, driverId, { uid, guestTripId } = {}) {
    if (!trip || !driverId) return false;
    if (trip.driverId !== driverId) return false;
    if (!['accepted', 'in_progress'].includes(trip.status)) return false;
    if (uid && trip.clientId === uid) return true;
    if (guestTripId && guestTripId === trip.id) return true;
    return false;
}

function finiteCoord(lat, lng) {
    const a = Number(lat);
    const b = Number(lng);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    if (Math.abs(a) < 0.01 && Math.abs(b) < 0.01) return null;
    return { lat: a, lng: b };
}

/** driverLat/driverLng, driverLive*, o ubicación D1. Jamás originLat/originLng. */
export function realFleetDriverGps(trip, d1Loc = null) {
    return finiteCoord(trip?.driverLat, trip?.driverLng)
        || finiteCoord(trip?.driverLiveLat, trip?.driverLiveLng)
        || finiteCoord(d1Loc?.lat, d1Loc?.lng)
        || null;
}
