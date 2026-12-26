/** Pestaña del panel de búsqueda: Viendo mientras no hay ofertas; Ofertas al llegar la primera. */
export function nextPassengerSearchTab({
    offerN = 0,
    prevOfferN = 0,
    currentTab = '',
    manualViendo = false,
} = {}) {
    const n = Number(offerN) || 0;
    const prev = Number(prevOfferN) || 0;
    if (n <= 0) {
        if (currentTab === 'ofertas') return { tab: 'ofertas', manualViendo: false };
        return { tab: 'viendo', manualViendo: false };
    }
    if (manualViendo) return { tab: currentTab === 'ofertas' ? 'ofertas' : 'viendo', manualViendo: true };
    if (prev <= 0 && n >= 1) return { tab: 'ofertas', manualViendo: false };
    if (currentTab === 'viendo' || currentTab === 'ofertas') return { tab: currentTab, manualViendo: false };
    return { tab: 'ofertas', manualViendo: false };
}

export function passengerOfferHeading(offerN) {
    const n = Number(offerN) || 0;
    if (n <= 0) return 'Buscando conductor…';
    if (n === 1) return '¡Tienes 1 oferta!';
    return `¡Tienes ${n} ofertas!`;
}
