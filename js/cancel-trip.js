/**
 * Quién puede cancelar. «Conductor en otro viaje» sigue siendo un viaje
 * accepted del pasajero: no se bloquea.
 */
const CLIENT_CANCEL_STATUSES = ['pending', 'scheduled', 'accepted', 'in_progress'];
const DRIVER_CANCEL_STATUSES = ['accepted', 'in_progress'];

export function canClientCancelTrip(trip, uid) {
    if (!trip || !uid) return false;
    const status = String(trip.status || '');
    if (trip.clientId === uid && CLIENT_CANCEL_STATUSES.includes(status)) return true;
    if (trip.driverId === uid && DRIVER_CANCEL_STATUSES.includes(status)) return true;
    return false;
}

/** Texto para el pasajero cuando la cancelación no se guardó. */
export function cancelFailureMessage(err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    const blob = `${code} ${msg}`;
    if (/resource-exhausted|429|RESOURCE_EXHAUSTED|quota|Quota/i.test(blob)) {
        return 'No se pudo cancelar: Firestore está sin cupo porque Google cortó la facturación. Intenta de nuevo más tarde.';
    }
    if (/permission|insufficient|permiso/i.test(blob)) {
        return 'No se pudo cancelar (permisos). Cierra la app, ábrela de nuevo e intenta otra vez.';
    }
    if (/unavailable|deadline|timeout|network|failed to fetch|sin conexión/i.test(blob)) {
        return 'No se pudo cancelar por la conexión. Revisa internet e intenta de nuevo.';
    }
    return 'No se pudo cancelar el viaje. Intenta de nuevo.';
}
