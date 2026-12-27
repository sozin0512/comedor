/**
 * Tono de un aviso de viaje. Si el servicio no tiene ranura propia, suena driver_offer.
 */
export function toneEventForTrip(trip = {}, { boost = false } = {}) {
    if (boost) return 'trip_price_boost';
    const store = trip.storeOrder === true
        || trip.storeOrder === 'true'
        || trip.storeTrip === true
        || trip.storeTrip === 'true'
        || trip.isStoreDelivery === true
        || !!(trip.storeOrderId || trip.storeId || trip.deliveryDetails?.storeId);
    if (store) return 'store_delivery_offer';
    const svc = String(trip.serviceType || 'auto').toLowerCase();
    if (svc === 'moto') return 'moto_offer';
    if (svc === 'delivery') return 'delivery_offer';
    if (svc === 'freight' || svc === 'flete' || svc === 'flete_paila' || svc === 'flete_camion' || svc.startsWith('flete')) return 'freight';
    if (svc === 'tow' || svc === 'grua' || svc === 'remolque') return 'tow_offer';
    return 'driver_offer';
}

/** El pasajero eligió la oferta de este conductor. */
export function toneEventForWinningBid() {
    return 'driver_bid_chosen';
}
