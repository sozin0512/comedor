/**
 * Llegada al origen y cierre en destino: el conductor puede marcar
 * «He llegado» y finalizar / entregar a cualquier distancia GPS,
 * incluso sin ubicación. La distancia solo informa; no bloquea el botón.
 */

export function formatArrivalDistanceLabel(distM) {
    if (!Number.isFinite(distM)) return '';
    return distM >= 1000 ? `${(distM / 1000).toFixed(1)} km` : `${Math.round(distM)} m`;
}

/** ¿Puede el conductor marcar llegada al origen / negocio? Siempre sí. */
export function pickupArrivalAllowed(_opts = {}) {
    return true;
}

/** Estado visual del botón «He llegado»: nunca se deshabilita por distancia ni por falta de GPS. */
export function pickupArrivalButtonState({ distM = Infinity, hasPos = false, hasPickup = false, isDelivery = false } = {}) {
    const allowed = pickupArrivalAllowed({ distM, hasPos, hasPickup });
    let title = isDelivery
        ? 'Toca al llegar al negocio a recoger el pedido'
        : 'Toca para marcar llegada · arrastra para mover';
    if (!hasPickup) {
        title = 'Ubicando punto de recogida… Toca para marcar llegada';
    } else if (!hasPos) {
        title = 'Sin GPS ahora. Toca para marcar llegada';
    } else if (Number.isFinite(distM)) {
        const distLabel = formatArrivalDistanceLabel(distM);
        title = `A ${distLabel} del ${isDelivery ? 'negocio' : 'pasajero'}. Toca para marcar llegada · arrastra para mover`;
    }
    return { allowed, disabled: !allowed, title };
}

/** ¿Puede el conductor finalizar / entregar? Siempre sí, salvo que el cierre ya esté en curso. */
export function destinationCompleteAllowed({ signaled = false } = {}) {
    return !signaled;
}

/** Estado visual del botón de destino / pedido entregado. */
export function destinationCompleteButtonState({
    distM = Infinity,
    hasPos = false,
    hasDest = false,
    signaled = false,
    pointLabel = 'destino',
    isDelivery = false,
    isFinal = true,
    routeNum = 2,
    hasMultipleLegs = false,
} = {}) {
    const allowed = destinationCompleteAllowed({ signaled, distM, hasPos, hasDest });
    const destLabel = isFinal
        ? (isDelivery ? '✅ PEDIDO ENTREGADO' : 'LLEGUÉ AL DESTINO')
        : (hasMultipleLegs ? `LLEGUÉ AL PUNTO ${routeNum}` : 'LLEGUÉ AL DESTINO');

    if (signaled) {
        return {
            allowed: false,
            disabled: true,
            title: 'Llegada registrada. Completando el viaje…',
            hintHtml: '✅ Llegada registrada. Completando el viaje…',
            destLabel,
        };
    }

    let title = 'Toca para confirmar · arrastra para mover';
    let hintHtml = 'Toca el botón para confirmar.';
    if (!hasDest) {
        title = isFinal ? 'Ubicando destino del viaje… Toca para confirmar' : 'Ubicando siguiente punto… Toca para confirmar';
        hintHtml = isFinal ? 'Ubicando destino del viaje…' : 'Ubicando siguiente punto…';
    } else if (!hasPos) {
        title = 'Sin GPS ahora. Toca para confirmar · arrastra para mover';
        hintHtml = 'Sin ubicación GPS ahora. Puedes confirmar igual.';
    } else if (Number.isFinite(distM)) {
        const distLabel = formatArrivalDistanceLabel(distM);
        title = `A ${distLabel} del ${pointLabel}. Toca para confirmar · arrastra para mover`;
        hintHtml = `A <b>${distLabel}</b> del ${pointLabel}. Toca para confirmar.`;
    }

    return { allowed, disabled: !allowed, title, hintHtml, destLabel };
}
