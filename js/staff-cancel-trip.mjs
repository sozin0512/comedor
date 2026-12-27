/**
 * Cancelación de staff: D1 primero. Firestore solo si el viaje no está en D1.
 * Si el viaje vive en D1 y el Worker falla, se muestra el error real.
 */

export const STAFF_CANCELLABLE_STATUSES = ['pending', 'accepted', 'in_progress', 'scheduled', 'verifying'];

export function tripExistsInD1(trip, cloud) {
    if (!trip) return false;
    if (trip.backend === 'd1') return true;
    if (String(trip.id || '').startsWith('t_')) return true;
    try {
        if (cloud?.isCloud?.(trip.id, trip)) return true;
    } catch (_) {}
    return false;
}

export function isMissingCloudTrip(err) {
    const status = Number(err?.status || 0);
    const code = String(err?.code || '');
    return status === 404 || code === 'not-found';
}

export function staffCancelErrorMessage(err) {
    const msg = String(err?.message || err || '').replace(/^Firebase: /, '').trim();
    return msg || 'No se pudo cancelar el viaje.';
}

export function isQuotaError(err) {
    const blob = `${err?.code || ''} ${err?.message || ''} ${err?.status || ''}`;
    return /resource-exhausted|429|RESOURCE_EXHAUSTED|quota/i.test(blob);
}

/**
 * @returns {Promise<{ via: 'd1', trip: object } | { via: 'firestore' }>}
 */
export async function cancelStaffTripPreferCloud({ trip, reason, cloud } = {}) {
    if (!trip?.id) {
        const err = new Error('Falta el viaje.');
        err.status = 400;
        throw err;
    }
    const enabled = !!cloud?.enabled?.();
    if (!enabled) return { via: 'firestore' };

    const knownD1 = tripExistsInD1(trip, cloud);
    try {
        const cancelled = await cloud.cancel(trip.id, trip, { reason: reason || '', asStaff: true });
        return { via: 'd1', trip: cancelled };
    } catch (err) {
        if (knownD1) throw err;
        if (isMissingCloudTrip(err)) return { via: 'firestore' };
        if (typeof cloud.lookup === 'function') {
            try {
                const looked = await cloud.lookup(trip.id);
                if (looked?.trip) throw err;
                if (looked?.missing) return { via: 'firestore' };
            } catch (lookupErr) {
                if (lookupErr === err) throw err;
            }
        }
        throw err;
    }
}

export function markStaffCancelledTrip(trip, { reason, role, cancelled } = {}) {
    return {
        ...(trip || {}),
        ...(cancelled && typeof cancelled === 'object' ? cancelled : {}),
        status: 'cancelled',
        cancelledByStaff: true,
        cancelledByRole: role || trip?.cancelledByRole || 'supervisor',
        cancelReason: reason || cancelled?.cancelReason || trip?.cancelReason || null,
    };
}
