/**
 * Un cálculo de ruta (OSRM) puede terminar después de finalizar o cancelar.
 * No debe volver a pintar la línea ni los pines de un viaje ya cerrado.
 */
const OPEN = ['pending', 'accepted', 'in_progress', 'scheduled'];

export function shouldPaintDriverTripRoute({
    role = 'driver',
    tripStatus = '',
    tripId = '',
    activeTripId = '',
    bootKey = null,
    currentBootKey = null,
    offerPreview = false,
} = {}) {
    if (role !== 'driver') return true;
    if (offerPreview) return true;
    if (bootKey != null && currentBootKey !== bootKey) return false;
    if (!activeTripId || (tripId && String(activeTripId) !== String(tripId))) return false;
    return OPEN.includes(String(tripStatus || ''));
}
