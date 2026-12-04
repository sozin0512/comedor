/** Runtime conductor: llegada a origen/destino. Se carga tras el login de conductor. */
import { doc, updateDoc as fsUpdateDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

/** Después de cambiar un viaje, el Worker avisa por push a la otra parte (ver storage.js). */
function updateDoc(ref, ...args) {
    return fsUpdateDoc(ref, ...args).then((r) => {
        const m = /(?:^|\/)public\/data\/trips\/([^/]+)$/.exec(String(ref?.path || ''));
        if (m) window.hrNotifyTripChanged?.(m[1]);
        return r;
    });
}

export function installDriverRuntime() {
    if (window.__hrDriverRuntime) return;
    window.__hrDriverRuntime = true;
    const db = window.db;
    const appId = window.appId;

// ==================== LLEGADA AL ORIGEN (1 km) / DESTINO (1 km) — CONDUCTOR → PASAJERO ====================
const TRIP_PICKUP_ARRIVAL_RADIUS_M = Number(window.TRIP_PICKUP_ARRIVAL_RADIUS_M) || 1000;
const TRIP_DEST_CONFIRM_RADIUS_M = Number(window.TRIP_DEST_CONFIRM_RADIUS_M) || 1000;
window.TRIP_PICKUP_ARRIVAL_RADIUS_M = TRIP_PICKUP_ARRIVAL_RADIUS_M;
window.TRIP_DEST_CONFIRM_RADIUS_M = TRIP_DEST_CONFIRM_RADIUS_M;
/** Si la distancia real es menor que la suma de precisiones GPS, se considera “mismo punto”. */
const GPS_COLOCATED_PAD_M = 18;

/** Opciones GPS de alta precisión (viaje activo / llegada). */
window.getHighAccuracyGeoOptions = (opts = {}) => {
    const liveTrip = opts.liveTrip === true
        || document.body.classList.contains('trip-active')
        || document.body.classList.contains('is-navigating');
    // En viaje siempre precisión alta; maximumAge bajo evita coords viejas de “una cuadra”
    return {
        enableHighAccuracy: true,
        maximumAge: liveTrip ? (opts.maximumAge ?? 800) : (opts.maximumAge ?? 2500),
        timeout: opts.timeout ?? (liveTrip ? 15000 : 12000)
    };
};

/**
 * Distancia en metros considerando el error de GPS de ambos.
 * Si cae dentro del radio de precisión, devuelve 0 (mismo punto).
 */
window.getAccuracyAwareDistanceMeters = (from, to, fromAcc = null, toAcc = null) => {
    const raw = window.getDistanceMetersBetween?.(from, to);
    if (!Number.isFinite(raw)) return Infinity;
    const a = Number.isFinite(Number(fromAcc)) ? Number(fromAcc) : (window._driverLiveAccuracy ?? 0);
    const b = Number.isFinite(Number(toAcc)) ? Number(toAcc) : 0;
    // Limitar radioses absurdas del GPS (a veces reporta 500–2000 m)
    const accSum = Math.min(120, Math.max(0, a) + Math.max(0, b)) + GPS_COLOCATED_PAD_M;
    if (raw <= accSum) return 0;
    return Math.max(0, raw - Math.min(accSum * 0.35, 25));
};

window.getTripPickupCoords = (trip) => {
    const t = trip || window.activeTrip || window.currentActiveTripData;
    if (!t) return null;
    // En envíos de tienda/delivery, el punto de recogida es SIEMPRE el negocio (originLat/originLng),
    // nunca el GPS en vivo del cliente que espera en su casa.
    if (window.isDeliveryTrip?.(t) && t.originLat != null && t.originLng != null) {
        return {
            lat: Number(t.originLat),
            lng: Number(t.originLng),
            accuracy: t.originAccuracy != null ? Number(t.originAccuracy) : null,
            source: "store_origin"
        };
    }
    // Preferir GPS en vivo del pasajero (más preciso que el pin del pedido)
    const liveAge = t.clientLiveUpdatedAt != null ? (Date.now() - Number(t.clientLiveUpdatedAt)) : Infinity;
    if (
        t.clientLiveLat != null
        && t.clientLiveLng != null
        && Number.isFinite(Number(t.clientLiveLat))
        && Number.isFinite(Number(t.clientLiveLng))
        && liveAge < 45000
    ) {
        return {
            lat: Number(t.clientLiveLat),
            lng: Number(t.clientLiveLng),
            accuracy: t.clientLiveAccuracy != null ? Number(t.clientLiveAccuracy) : null,
            source: 'client_live'
        };
    }
    if (t.originLat != null && t.originLng != null) {
        return {
            lat: Number(t.originLat),
            lng: Number(t.originLng),
            accuracy: t.originAccuracy != null ? Number(t.originAccuracy) : null,
            source: t.originSource || 'origin'
        };
    }
    return null;
};

window.getTripRouteChain = (trip) => {
    const t = trip || window.activeTrip || window.currentActiveTripData;
    if (!t) return [];
    const origin = {
        address: t.origin,
        latLng: t.originLat != null ? { lat: t.originLat, lng: t.originLng } : null,
    };
    const destination = {
        address: t.destination,
        latLng: t.destinationLat != null ? { lat: t.destinationLat, lng: t.destinationLng } : null,
    };
    return window.buildOrderedRoutePoints?.(origin, destination, t.additionalStops || []) || [];
};

window.getTripCurrentLegIndex = (trip) => {
    const chain = window.getTripRouteChain(trip);
    if (chain.length < 2) return 1;
    const raw = Number(trip?.routeLegIndex);
    const idx = Number.isFinite(raw) && raw >= 1 ? raw : 1;
    return Math.min(idx, chain.length - 1);
};

window.getTripCurrentLegPoint = (trip) => {
    const chain = window.getTripRouteChain(trip);
    const idx = window.getTripCurrentLegIndex(trip);
    return chain[idx] || null;
};

window.getTripCurrentLegNavTarget = (trip) => {
    const point = window.getTripCurrentLegPoint(trip);
    if (!point) return null;
    if (point.latLng?.lat != null && point.latLng?.lng != null) {
        return { lat: point.latLng.lat, lng: point.latLng.lng, address: point.address || '' };
    }
    return point.address || null;
};

window.isTripAtFinalRouteLeg = (trip) => {
    const chain = window.getTripRouteChain(trip);
    if (chain.length < 2) return true;
    return window.getTripCurrentLegIndex(trip) >= chain.length - 1;
};

window.getTripRouteLegLabel = (trip) => {
    const chain = window.getTripRouteChain(trip);
    const idx = window.getTripCurrentLegIndex(trip);
    const point = chain[idx];
    const isFinal = chain.length < 2 || idx >= chain.length - 1;
    return {
        index: idx,
        routeNum: point?.routeNum || idx + 1,
        totalPoints: chain.length,
        address: point?.address || '',
        isFinal,
        hasMultipleLegs: chain.length > 2,
    };
};

window.getTripDestinationCoords = (trip) => {
    const leg = window.getTripCurrentLegPoint(trip);
    if (leg?.latLng?.lat != null && leg?.latLng?.lng != null) {
        return { lat: leg.latLng.lat, lng: leg.latLng.lng };
    }
    const t = trip || window.activeTrip || window.currentActiveTripData;
    if (!t) return null;
    if (t.destinationLat != null && t.destinationLng != null) {
        return { lat: t.destinationLat, lng: t.destinationLng };
    }
    if (window.currentPassengerTrackDest?.lat != null) return window.currentPassengerTrackDest;
    return null;
};

window.getDistanceMetersBetween = (from, to) => {
    // Usar != null: en Honduras lng es negativo; !lng fallaría
    if (from?.lat == null || from?.lng == null || to?.lat == null || to?.lng == null) return Infinity;
    if (typeof window.getDistanceToNavPoint === 'function') {
        return window.getDistanceToNavPoint(from, to);
    }
    const dLat = (to.lat - from.lat) * 111000;
    const dLng = (to.lng - from.lng) * 111000 * Math.cos((from.lat || 0) * Math.PI / 180);
    return Math.hypot(dLat, dLng);
};

window.syncDriverPickupArrivalUi = (driverPos = null) => {
    const trip = window.activeTrip || window.currentActiveTripData;
    const float = document.getElementById('driver-arrived-float');
    const btn = document.getElementById('btn-driver-arrived');
    const panelBtn = document.getElementById('driver-panel-arrived-btn');
    const btns = [btn, panelBtn].filter(Boolean);
    if (!float && !panelBtn) return;

    const isDriver = window.userProfile?.role === 'driver';
    const isDeliv = !!window.isDeliveryTrip?.(trip);
    const btnSpans = btns.map((el) => el.querySelector('span')).filter(Boolean);
    if (isDriver && isDeliv && trip?.status === 'accepted' && trip?.driverArrived && trip?.driverId === window.currentUser?.uid) {
        btns.forEach((el) => {
            el.classList.remove('is-disabled');
            el.setAttribute('aria-disabled', 'false');
        });
        btnSpans.forEach((sp) => { sp.textContent = '📦 PEDIDO RECOGIDO · IR AL CLIENTE'; });
        if (float) float.title = 'Sin PIN · Toca cuando tengas el pedido para ir donde el cliente';
        return;
    }
    const pickupPhase = trip?.status === 'accepted'
        && !trip?.driverArrived
        && trip?.driverId === window.currentUser?.uid;

    if (!isDriver || !pickupPhase) {
        btns.forEach((el) => {
            el.classList.remove('is-disabled');
            el.removeAttribute('aria-disabled');
        });
        if (float) float.title = 'Toca para marcar llegada · arrastra para mover';
        return;
    }
    btnSpans.forEach((sp) => {
        sp.textContent = isDeliv ? '🏪 LLEGUÉ AL NEGOCIO' : '¡HE LLEGADO!';
    });

    const pos = driverPos || window.currentDriverPos;
    const pickup = window.getTripPickupCoords(trip);
    const dist = pos && pickup
        ? window.getAccuracyAwareDistanceMeters(
            pos,
            pickup,
            window._driverLiveAccuracy ?? pos.accuracy,
            pickup.accuracy
        )
        : Infinity;
    const within = Number.isFinite(dist) && dist <= TRIP_PICKUP_ARRIVAL_RADIUS_M;

    btns.forEach((el) => {
        el.classList.toggle('is-disabled', !within);
        el.setAttribute('aria-disabled', within ? 'false' : 'true');
    });

    if (!pickup) {
        if (float) float.title = 'Ubicando punto de recogida…';
    } else if (!pos) {
        if (float) float.title = isDeliv ? 'Obteniendo GPS… botón activo a ≤ 1 km del negocio' : 'Obteniendo GPS… botón activo a ≤ 1 km del pasajero';
    } else if (within) {
        if (float) float.title = isDeliv ? 'Toca al llegar al negocio a recoger el pedido' : 'Toca para marcar llegada · arrastra para mover';
    } else {
        const distLabel = dist >= 1000
            ? `${(dist / 1000).toFixed(1)} km`
            : `${Math.round(dist)} m`;
        if (float) float.title = `A ${distLabel} del ${isDeliv ? 'negocio' : 'pasajero'} · botón activo a ≤ 1 km`;
    }
};

window.syncDriverDestinationArrivalUi = (driverPos = null) => {
    const trip = window.activeTrip || window.currentActiveTripData;
    // Pastilla flotante + botón de respaldo en el sheet (viaje iniciado)
    const panel = document.getElementById('driver-destination-controls');
    const float = document.getElementById('driver-arrived-dest-float');
    const btn = document.getElementById('btn-driver-arrived-dest');
    const panelDestBtn = document.getElementById('driver-panel-arrived-dest-btn');
    const hint = document.getElementById('driver-dest-distance-hint');
    panel?.classList.add('hidden');

    const isDriver = window.userProfile?.role === 'driver';
    const uid = window.currentUser?.uid || window.currentUser?.uid;
    const inProgress = trip?.status === 'in_progress' && trip?.driverId === uid;
    const destBtns = [btn, panelDestBtn].filter(Boolean);

    const resetDestBtns = () => {
        destBtns.forEach((el) => {
            el.classList.remove('is-disabled', 'is-arrival-blocked', 'opacity-60');
            el.removeAttribute('aria-disabled');
            el.dataset.blocked = '0';
            el.disabled = false;
            el.removeAttribute('disabled');
        });
    };

    // v.112 · «¿No podés finalizar?»: en curso siempre; aceptado solo cuando ya marcó llegada (fase PIN)
    const helpBtn = document.getElementById('driver-finish-here-btn');
    if (helpBtn) {
        const mine = isDriver && trip?.driverId === uid;
        // v134 · Solo con el viaje ya iniciado y pasado el primer minuto y medio. En la fase del PIN
        // ya no aparece (estaba junto al PIN y se tocaba por error); para un viaje que nunca se
        // inició con PIN sigue la opción al cancelar («¿Ya llevaste al pasajero?»).
        if (inProgress) hrTripStartSeenAt(trip);
        const showHelp = mine && inProgress && (Date.now() - hrTripStartSeenAt(trip) >= 90000);
        helpBtn.classList.toggle('hidden', !showHelp);
        if (mine && inProgress && !showHelp) {
            clearTimeout(window._hrHelpBtnTimer);
            window._hrHelpBtnTimer = setTimeout(() => { try { window.syncDriverDestinationArrivalUi?.(); } catch (_) {} }, 91000 - (Date.now() - hrTripStartSeenAt(trip)));
        }
    }

    if (!isDriver || !inProgress) {
        float?.classList.add('hidden');
        panelDestBtn?.classList.add('hidden');
        resetDestBtns();
        return;
    }

    float?.classList.remove('hidden');
    panelDestBtn?.classList.remove('hidden');
    if (!btn && !panelDestBtn) return;
    const pos = driverPos || window.currentDriverPos;
    const dest = window.getTripDestinationCoords(trip);
    const dist = pos && dest ? window.getDistanceMetersBetween(pos, dest) : Infinity;
    const within = Number.isFinite(dist) && dist <= TRIP_DEST_CONFIRM_RADIUS_M;
    const signaled = !!trip.driverArrivedDestination;
    if (!signaled) window._hrDestSignaledAt = 0;

    const legLabel = window.getTripRouteLegLabel?.(trip) || { isFinal: true, routeNum: 2, hasMultipleLegs: false };
    const pointLabel = legLabel.isFinal ? 'destino' : `punto ${legLabel.routeNum}`;
    const destSpans = destBtns.map((el) => el.querySelector('span')).filter(Boolean);

    if (signaled) {
        destBtns.forEach((el) => {
            el.classList.add('is-disabled', 'is-arrival-blocked');
            el.classList.remove('opacity-60');
            el.setAttribute('aria-disabled', 'true');
            el.dataset.blocked = '1';
        });
        // Si el cierre falló (sin conexión), el botón no debe parecer trabado: tocarlo reintenta.
        const sinceMs = Date.now() - (window._hrDestSignaledAt || (window._hrDestSignaledAt = Date.now()));
        destSpans.forEach((span) => { span.textContent = sinceMs > 6000 ? 'REINTENTAR FINALIZAR' : 'FINALIZANDO…'; });
        if (sinceMs <= 6000) setTimeout(() => { try { window.syncDriverDestinationArrivalUi?.(); } catch (_) {} }, 6500 - sinceMs);
        if (float) float.title = 'Llegada registrada. Completando el viaje…';
        if (hint) hint.innerHTML = '✅ Llegada registrada. Completando el viaje…';
        return;
    }

    // Distancia en title (tooltip) + estado visual; sin disabled nativo (toques se pierden)
    let titleMsg = 'Toca al llegar al destino · arrastra para mover';
    if (!dest) {
        titleMsg = legLabel.isFinal ? 'Ubicando destino del viaje…' : 'Ubicando siguiente punto…';
    } else if (!pos) {
        titleMsg = 'Obteniendo GPS… botón activo a ≤ 1 km del destino';
    } else if (within) {
        titleMsg = `A ${Math.round(dist)} m del ${pointLabel}. Toca para confirmar · arrastra para mover`;
    } else {
        const radiusLabel = TRIP_DEST_CONFIRM_RADIUS_M >= 1000
            ? `${(TRIP_DEST_CONFIRM_RADIUS_M / 1000).toFixed(0)} km`
            : `${TRIP_DEST_CONFIRM_RADIUS_M} m`;
        const distLabel = dist >= 1000
            ? `${(dist / 1000).toFixed(1)} km`
            : `${Math.round(dist)} m`;
        titleMsg = `A ${distLabel} del ${pointLabel} · botón activo a ≤ ${radiusLabel}`;
    }
    if (float) float.title = titleMsg;
    if (panelDestBtn) panelDestBtn.title = titleMsg;
    if (hint) {
        if (!dest) {
            hint.textContent = legLabel.isFinal ? 'Ubicando destino del viaje…' : 'Ubicando siguiente punto…';
        } else if (!pos) {
            hint.textContent = 'Obteniendo tu ubicación GPS…';
        } else if (within) {
            hint.innerHTML = `✅ A <b>${Math.round(dist)} m</b> del ${pointLabel}. Ya puedes presionar el botón.`;
        } else {
            const radiusLabel = TRIP_DEST_CONFIRM_RADIUS_M >= 1000
                ? `${(TRIP_DEST_CONFIRM_RADIUS_M / 1000).toFixed(0)} km`
                : `${TRIP_DEST_CONFIRM_RADIUS_M} m`;
            const distLabel = dist >= 1000
                ? `${(dist / 1000).toFixed(1)} km`
                : `${Math.round(dist)} m`;
            hint.innerHTML = `A <b>${distLabel}</b> del ${pointLabel}. Botón activo a ≤ ${radiusLabel}.`;
        }
    }

    const blocked = !within || !dest || !pos;
    const isDeliv = !!window.isDeliveryTrip?.(trip);
    const destLabel = legLabel.isFinal
        ? (isDeliv ? '✅ PEDIDO ENTREGADO' : 'LLEGUÉ AL DESTINO')
        : (legLabel.hasMultipleLegs ? `LLEGUÉ AL PUNTO ${legLabel.routeNum}` : 'LLEGUÉ AL DESTINO');
    destBtns.forEach((el) => {
        el.disabled = false;
        el.removeAttribute('disabled');
        el.dataset.blocked = blocked ? '1' : '0';
        el.classList.toggle('is-disabled', blocked);
        el.classList.toggle('is-arrival-blocked', blocked);
        el.classList.toggle('opacity-60', blocked);
        el.setAttribute('aria-disabled', blocked ? 'true' : 'false');
    });
    destSpans.forEach((span) => { span.textContent = destLabel; });
};

window.driverSignalDestinationArrival = async () => {
    // v134 · El candado caduca solo (ver finishTrip): un intento colgado no bloquea los siguientes.
    if (window.__hrDestBusy && Date.now() - (window.__hrDestBusyAt || 0) < 30000) return window.showToast?.('Finalizando viaje… espera un momento.', 'warning');
    window.__hrDestBusy = true;
    window.__hrDestBusyAt = Date.now();
    try { return await hrDestArrivalInner(); }
    catch (e) {
        console.error('driverSignalDestinationArrival', e);
        window.showToast?.('No se pudo finalizar: ' + (e?.code || e?.message || 'error') + '. Intenta de nuevo.', 'error');
    } finally { window.__hrDestBusy = false; }
};
const hrDestFreshPos = () => new Promise((resolve) => {
    const fresh = window.currentDriverPos && (Date.now() - (window._driverLiveUpdatedAt || 0) < 15000);
    if (fresh || !navigator.geolocation?.getCurrentPosition) return resolve(window.currentDriverPos || null);
    const t = setTimeout(() => resolve(window.currentDriverPos || null), 4000);
    navigator.geolocation.getCurrentPosition((p) => {
        clearTimeout(t);
        window.currentDriverPos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
        window._driverLiveUpdatedAt = Date.now();
        resolve(window.currentDriverPos);
    }, () => { clearTimeout(t); resolve(window.currentDriverPos || null); }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 4000 });
});
/** Envío de restaurante «sin destino»: guarda el punto GPS, finaliza y muestra el cobro por zona (lo calcula el servidor). */
const hrZoneDeliveryDone = async (trip) => {
    const ok = await (window.hrConfirm
        ? window.hrConfirm('¿Entregaste el pedido al cliente? Guardamos tu ubicación para calcular el cobro según la zona.', { okText: 'Sí, entregado' })
        : Promise.resolve(confirm('¿Entregaste el pedido al cliente?')));
    if (!ok) return;
    if (trip.dropoffLat == null) {
        window.showToast?.('Leyendo tu ubicación GPS…', 'warning');
        const pos = await hrDestFreshPos();
        if (!pos || !Number.isFinite(Number(pos.lat))) {
            return window.showToast?.('No tenemos tu ubicación GPS. Activa la ubicación e intenta de nuevo.', 'error');
        }
        const drop = {
            dropoffLat: Number(pos.lat), dropoffLng: Number(pos.lng),
            dropoffAccuracyM: Number.isFinite(Number(pos.accuracy)) ? Math.round(Number(pos.accuracy)) : null,
            dropoffAtMs: Date.now(),
        };
        await window.hrWithTimeout(updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'trips', trip.id), drop), 15000, 'sin-conexion');
        window.activeTrip = { ...trip, ...drop };
        window.currentActiveTripData = { ...window.activeTrip };
    }
    await window.finishTrip?.({ skipConfirm: true });
    try {
        const [{ showZoneDeliveryResult }, fs] = await Promise.all([
            import("./zone-delivery.js?v=2026.10.26.59"),
            import('https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js'),
        ]);
        const ref = (id) => fs.doc(db, 'artifacts', appId, 'public', 'data', 'trips', id);
        showZoneDeliveryResult(trip.id, {
            subscribe: (id, cb) => fs.onSnapshot(ref(id), (snap) => cb(snap.exists() ? { id: snap.id, ...snap.data() } : null), () => {}),
            saveSuggested: (id, n) => updateDoc(ref(id), { riderSuggestedFee: n, riderSuggestedAtMs: Date.now() }),
        });
    } catch (e) { console.warn('[envio-zona] hoja', e); }
};
/**
 * v.112 · «Finalizar aquí»: completa el viaje aunque el conductor no esté en el destino
 * (pasajero se bajó antes, cambió de destino, viaje por horas, GPS malo) o aunque nunca se
 * haya ingresado el PIN (solo viajes en efectivo). Guarda dónde y por qué, para revisión.
 */
/** Momento (reloj de este teléfono) en que se vio el viaje «en curso» por primera vez. */
const hrTripStartSeenAt = (trip) => {
    // Si el viaje trae su hora de inicio del servidor, usarla (sobrevive a recargar la app).
    try {
        const st = trip?.startedAt;
        const ms = typeof st?.toMillis === 'function' ? st.toMillis() : (Number(st?.seconds) > 0 ? Number(st.seconds) * 1000 : 0);
        if (ms > 0 && ms <= Date.now() + 300000) return Math.min(ms, Date.now());
    } catch (_) {}
    const s = window._hrInProgressSeen;
    if (s && s.id === trip?.id) return s.at;
    window._hrInProgressSeen = { id: trip?.id, at: Date.now() };
    return window._hrInProgressSeen.at;
};
/**
 * ¿Es demasiado pronto para ofrecer «finalizar aquí» desde el botón de llegada al destino?
 * Devuelve el aviso a mostrar, o '' si se puede ofrecer.
 */
const hrEarlyFinishBlock = (trip, pos, dest, dist) => {
    if (!dest) return ''; // viajes sin destino fijo (por horas): no aplica
    const sinceMs = Date.now() - hrTripStartSeenAt(trip);
    if (sinceMs < 90000) {
        return 'El viaje acaba de iniciar. Este botón es para cuando llegués al destino con el pasajero.';
    }
    const oLat = Number(trip.originLat ?? trip.originLatLng?.lat ?? trip.pickupLat);
    const oLng = Number(trip.originLng ?? trip.originLatLng?.lng ?? trip.pickupLng);
    if (pos && Number.isFinite(oLat) && Number.isFinite(oLng)) {
        const fromOrigin = window.getDistanceMetersBetween(pos, { lat: oLat, lng: oLng });
        if (Number.isFinite(fromOrigin) && fromOrigin < 250 && dist > TRIP_DEST_CONFIRM_RADIUS_M) {
            return 'Todavía estás en el punto de recogida. Llevá al pasajero al destino y tocá el botón al llegar.';
        }
    }
    return '';
};

const hrFinishHere = async (trip, { pos = null, dest = null, dist = Infinity } = {}) => {
    const accepted = trip.status === 'accepted';
    const km = Number.isFinite(dist) ? (dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${Math.round(dist)} m`) : '';
    const reason = accepted ? 'sin_pin' : (!dest ? 'sin_destino' : (!pos ? 'sin_gps' : 'lejos_destino'));
    const lines = {
        sin_pin: 'El viaje no se inició con el PIN.\n\n¿Ya llevaste al pasajero y te pagó? Si finalizás, el viaje cuenta como completado.',
        sin_destino: 'Este viaje no tiene un destino fijo en el mapa.\n\n¿Ya terminó el servicio? Se finalizará aquí.',
        sin_gps: 'No tenemos tu ubicación GPS ahora.\n\n¿Ya dejaste al pasajero? El viaje se finalizará igual.',
        lejos_destino: `Estás a ${km} del destino.\n\n¿El pasajero se bajó aquí? El viaje se finalizará en este punto.`,
    };
    // v134 · Confirmación en rojo y con el botón «Sí» bloqueado 3 s: un toque de más (por ejemplo
    // justo después del PIN) ya no puede cerrar el viaje sin querer.
    const ok = await (window.hrConfirm
        ? window.hrConfirm(`⚠️ Vas a FINALIZAR el viaje antes de llegar al destino.\n\n${lines[reason]}\n\nQueda registrado para revisión de HonduRaite.`, { okText: 'Sí, finalizar aquí', cancelText: 'No, seguir el viaje', danger: true, okDelayMs: 3000 })
        : Promise.resolve(confirm(lines[reason])));
    if (!ok) return;
    const patch = {
        finishOverride: true,
        finishOverrideReason: reason,
        finishOverrideDistM: Number.isFinite(dist) ? Math.round(dist) : null,
        finishOverrideLat: pos?.lat ?? null,
        finishOverrideLng: pos?.lng ?? null,
        finishOverrideAtMs: Date.now(),
        driverArrivedDestination: true,
        driverArrivedDestinationAt: serverTimestamp(),
    };
    if (accepted) { patch.driverArrived = true; patch.finishedWithoutPin = true; }
    await window.hrWithTimeout(updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'trips', trip.id), patch), 15000, 'sin-conexion');
    window.activeTrip = { ...trip, ...patch };
    window.currentActiveTripData = { ...window.activeTrip };
    await window.finishTrip?.({ skipConfirm: true });
};

/** Botón «¿No podés finalizar?» del conductor (viaje aceptado o en curso). */
window.driverFinishHere = async () => {
    // v134 · El candado caduca solo (ver finishTrip): un intento colgado no bloquea los siguientes.
    if (window.__hrDestBusy && Date.now() - (window.__hrDestBusyAt || 0) < 30000) return window.showToast?.('Finalizando viaje… espera un momento.', 'warning');
    window.__hrDestBusy = true;
    window.__hrDestBusyAt = Date.now();
    try {
        const trip = window.activeTrip || window.currentActiveTripData;
        const uid = window.currentUser?.uid;
        if (!trip?.id || trip.driverId !== uid || !['accepted', 'in_progress'].includes(trip.status)) {
            return window.showToast?.('No hay un viaje activo para finalizar.', 'error');
        }
        if (trip.zoneBilling === true || trip.deliveryDetails?.zoneBilling === true || (trip.batchId && window.hrPedidoDoble?.partnerOpen?.(trip))) {
            return await hrDestArrivalInner();
        }
        if (trip.status === 'accepted') {
            if (window.isDeliveryTrip?.(trip)) {
                return window.showToast?.('Primero confirmá que recogiste el pedido.', 'warning');
            }
            const pay = String(trip.paymentMethod || '').toLowerCase();
            if (pay === 'saldo' || pay === 'birthday_gift' || trip.birthdayFree) {
                return window.showToast?.('Este viaje se paga con saldo: pedile el PIN al pasajero para iniciarlo.', 'warning');
            }
        }
        const pos = await hrDestFreshPos();
        const dest = window.getTripDestinationCoords(trip);
        const dist = pos && dest ? window.getDistanceMetersBetween(pos, dest) : Infinity;
        return await hrFinishHere(trip, { pos, dest, dist });
    } catch (e) {
        console.error('driverFinishHere', e);
        window.showToast?.('No se pudo finalizar: ' + (e?.code || e?.message || 'error') + '. Intenta de nuevo.', 'error');
    } finally { window.__hrDestBusy = false; }
};

const hrDestArrivalInner = async () => {
    const trip = window.activeTrip || window.currentActiveTripData;
    const uid = window.currentUser?.uid || window.currentUser?.uid;
    if (!trip?.id || trip.status !== 'in_progress' || trip.driverId !== uid) {
        return window.showToast?.('Solo disponible durante un viaje en curso.', 'error');
    }
    // v.42 Pedido doble: si el otro pedido sigue abierto, entregar solo este (sin cerrar el turno ni calificar)
    if (trip.batchId && window.hrPedidoDoble?.partnerOpen?.(trip)) return window.hrPedidoDoble.deliver(trip.id);
    if (trip.zoneBilling === true || trip.deliveryDetails?.zoneBilling === true) return hrZoneDeliveryDone(trip);
    if (trip.driverArrivedDestination) {
        // Ya marcó llegada antes (p. ej. falló el cierre): reintentar finalizar.
        window.showToast?.('Finalizando viaje…', 'warning');
        return await window.finishTrip?.({ skipConfirm: true });
    }

    window.showToast?.('Verificando ubicación…', 'warning');
    const pos = await hrDestFreshPos();
    const dest = window.getTripDestinationCoords(trip);
    const dist = pos && dest ? window.getDistanceMetersBetween(pos, dest) : Infinity;
    // v.112 · Lejos del destino, sin destino con ubicación (viajes por horas) o sin GPS: antes el
    // botón bloqueaba y el conductor terminaba CANCELANDO (el viaje no contaba). Ahora puede
    // finalizar aquí con una confirmación; queda marcado para revisión del staff.
    if (!pos || !dest || dist > TRIP_DEST_CONFIRM_RADIUS_M) {
        // v134 · Este es el botón de «llegué al destino». Si el viaje acaba de iniciar o el conductor
        // sigue en el punto de recogida, NO se ofrece finalizar: desde la v112 un toque de más tras
        // el PIN abría la confirmación y el viaje se cerraba en el punto del cliente.
        const early = hrEarlyFinishBlock(trip, pos, dest, dist);
        if (early) return window.showToast?.(early, 'warning');
        return hrFinishHere(trip, { pos, dest, dist });
    }

    const legLabel = window.getTripRouteLegLabel?.(trip) || { isFinal: true, routeNum: 2 };
    const isDeliv = !!window.isDeliveryTrip?.(trip);
    const confirmMsg = legLabel.isFinal
        ? (isDeliv ? '¿Confirmas que entregaste el pedido al cliente? El envío se finalizará.' : '¿Confirmas que llegaste al destino final con el pasajero? El viaje se finalizará.')
        : `¿Confirmas que llegaste al punto ${legLabel.routeNum}? Se cargará la ruta al siguiente punto.`;
    window.showToast?.('Confirma en la ventana para continuar.', 'info');
    const ok = await (window.hrConfirm ? window.hrConfirm(confirmMsg, { okText: legLabel.isFinal ? 'Sí, finalizar' : 'Sí, continuar' }) : Promise.resolve(confirm(confirmMsg)));
    if (!ok) return;

    try {
        if (!legLabel.isFinal) {
            const nextIdx = window.getTripCurrentLegIndex(trip) + 1;
            await window.hrWithTimeout(updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'trips', trip.id), {
                routeLegIndex: nextIdx,
                driverArrivedDestination: false,
            }), 15000, 'sin-conexion');
            window.activeTrip = { ...trip, routeLegIndex: nextIdx, driverArrivedDestination: false };
            window.currentActiveTripData = { ...window.activeTrip };
            window._inProgressNavBootKey = null;
            window._lastTripUiState = null;
            window._passengerTrackKey = null;

            const nextTarget = window.getTripCurrentLegNavTarget(window.activeTrip);
            if (nextTarget) window.updateNavigation?.(nextTarget, true);

            const nextLabel = window.getTripRouteLegLabel(window.activeTrip);
            window.syncDriverDestinationArrivalUi(pos);
            window.showToast?.(
                `Punto ${legLabel.routeNum} completado. Ruta al punto ${nextLabel.routeNum} en el mapa. También podés abrir Google Maps.`,
                'success'
            );
            return;
        }

        await window.hrWithTimeout(updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'trips', trip.id), {
            driverArrivedDestination: true,
            driverArrivedDestinationAt: serverTimestamp()
        }), 15000, 'sin-conexion');
        window.activeTrip = { ...trip, driverArrivedDestination: true };
        window.currentActiveTripData = { ...window.activeTrip };

        window.syncDriverDestinationArrivalUi(pos);
        await window.finishTrip?.({ skipConfirm: true });
    } catch (e) {
        console.error('driverSignalDestinationArrival:', e);
        window.showToast?.((legLabel.isFinal
            ? 'No se pudo finalizar el viaje'
            : 'No se pudo avanzar al siguiente punto') + ` (${e?.code || e?.message || 'sin conexión'}). Intenta de nuevo.`, 'error');
    }
};

// ==================== PANEL FIJO MINIMIZABLE PARA CLIENTE: CONFIRMAR LLEGADA AL DESTINO ====================
// Se activa cuando el conductor marca llegada y está a <= 1 km del destino.
// Fijo en esquina + minimizable. Solo visible en fase destination para cliente.

}
