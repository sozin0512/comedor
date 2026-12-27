/**
 * Viajes en el Worker (D1 + Durable Object). Firestore queda de respaldo
 * mientras tripBackend no sea 'cloudflare'.
 *
 * Tiempo real: WebSocket del viaje (se duerme si nadie habla).
 * Si el socket no abre, se pregunta el viaje cada 8 s.
 * Las ofertas del conductor se preguntan cada 12 s, solo con la pantalla visible.
 */

const MARK_KEY = 'hr_cloud_trip_ids';
const OFFER_MS = 12000;
const POLL_MS = 4000;

/** Qué hace el conductor al preguntar el viaje en el Worker. */
export function driverPollDecision({ trip, missing, cloudTrip } = {}) {
    const status = String(trip?.status || '');
    if (status === 'cancelled' || status === 'canceled') {
        return { leave: true, message: 'El pasajero canceló el viaje.' };
    }
    if (missing && cloudTrip) {
        return { leave: true, message: 'El pasajero canceló el viaje.' };
    }
    return { leave: false, message: '' };
}

export function slimTripPayload(trip) {
    const src = plainTripValue(trip) || {};
    return {
        origin: src.origin,
        destination: src.destination,
        originLat: src.originLat,
        originLng: src.originLng,
        destinationLat: src.destinationLat,
        destinationLng: src.destinationLng,
        serviceType: src.serviceType,
        price: src.price,
        priceNum: src.priceNum,
        paymentMethod: src.paymentMethod,
        clientName: src.clientName,
        clientPhone: src.clientPhone,
        serviceZoneId: src.serviceZoneId,
        scheduledFor: src.scheduledFor,
    };
}

export function tripBackendMode(config) {
    const mode = String(config?.tripBackend || 'auto');
    if (mode === 'firestore' || mode === 'cloudflare' || mode === 'auto') return mode;
    return 'auto';
}

function fieldValueMethod(value) {
    return value?._methodName || value?.methodName || '';
}

function fieldValueElements(value) {
    if (Array.isArray(value?._elements)) return value._elements;
    if (Array.isArray(value?.elements)) return value.elements;
    return [];
}

export function plainTripValue(value) {
    if (Array.isArray(value)) return value.map((item) => plainTripValue(item)).filter((item) => item !== undefined);
    if (value && typeof value === 'object') {
        const method = fieldValueMethod(value);
        if (method === 'serverTimestamp') return { $ts: 1 };
        if (method === 'deleteField') return null;
        if (method === 'arrayUnion') {
            return {
                $arrayUnion: fieldValueElements(value)
                    .map((item) => plainTripValue(item))
                    .filter((item) => item !== undefined),
            };
        }
        if (method === 'arrayRemove') {
            return {
                $arrayRemove: fieldValueElements(value)
                    .map((item) => plainTripValue(item))
                    .filter((item) => item !== undefined),
            };
        }
        if (typeof method === 'string' && method) return undefined;
        if (typeof value.toMillis === 'function') {
            try { return value.toMillis(); } catch (_) {}
        }
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            const next = plainTripValue(v);
            if (next !== undefined) out[k] = next;
        }
        return out;
    }
    return value;
}

/** Viaje que vive en D1: el espejo de Firestore no debe pisar ofertas ni vistos. */
export function isD1CloudTrip(trip, { isCloud = false } = {}) {
    if (!trip) return false;
    if (trip.backend === 'd1') return true;
    if (isCloud) return true;
    return String(trip.id || '').startsWith('t_');
}

/**
 * Qué hacer con un snapshot de Firestore.
 * Si el viaje es de D1, se ignora el espejo y solo se asegura la suscripción a D1.
 */
export function firestoreMirrorDecision(trip, { isCloud = false, subscribedTripId = '' } = {}) {
    if (!isD1CloudTrip(trip, { isCloud })) {
        return { ignoreFirestore: false, subscribeD1: false };
    }
    const id = String(trip?.id || '');
    return {
        ignoreFirestore: true,
        subscribeD1: !id || String(subscribedTripId || '') !== id,
    };
}

/** El viaje de D1 pisa al de Firestore si los dos traen el mismo id. */
export function mergeOfferDocs(firestoreDocs, cloudTrips) {
    const byId = new Map();
    for (const doc of firestoreDocs || []) {
        if (doc?.id) byId.set(doc.id, doc);
    }
    for (const trip of cloudTrips || []) {
        if (!trip?.id) continue;
        byId.set(trip.id, { id: trip.id, data: () => trip });
    }
    return { docs: [...byId.values()] };
}

export function createTripCloud({ config, getToken, fetchImpl, storage, WebSocketImpl } = {}) {
    const marks = new Set();
    let offersEnabled = true;

    function cfg() {
        return (typeof config === 'function' ? config() : config) || {};
    }
    function mode() {
        return tripBackendMode(cfg());
    }
    function base() {
        return String(cfg().storageServiceUrl || '').trim().replace(/\/$/, '');
    }
    function enabled() {
        return mode() !== 'firestore' && !!base();
    }
    function store() {
        if (storage) return storage;
        try { return localStorage; } catch (_) { return null; }
    }
    function loadMarks() {
        try {
            const raw = store()?.getItem(MARK_KEY);
            const ids = raw ? JSON.parse(raw) : [];
            if (Array.isArray(ids)) ids.forEach((id) => marks.add(String(id)));
        } catch (_) {}
    }
    loadMarks();

    function mark(id) {
        if (!id) return;
        marks.add(String(id));
        try {
            const ids = [...marks].slice(-40);
            store()?.setItem(MARK_KEY, JSON.stringify(ids));
        } catch (_) {}
    }
    function isCloud(id, trip) {
        if (mode() === 'firestore') return false;
        if (mode() === 'cloudflare') return true;
        if (trip?.backend === 'd1') return true;
        return !!(id && marks.has(String(id)));
    }

    async function request(path, { method = 'POST', body, tokenInQuery = false } = {}) {
        const token = await getToken();
        const headers = { 'Content-Type': 'application/json' };
        let url = `${base()}${path}`;
        if (tokenInQuery) url += `${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
        else headers.Authorization = `Bearer ${token}`;
        const fetcher = fetchImpl || fetch;
        const res = await fetcher(url, {
            method,
            headers,
            body: body == null ? undefined : JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.message || 'No se pudo guardar el viaje.');
            err.code = data.error || String(res.status);
            err.status = res.status;
            throw err;
        }
        return data;
    }

    function watch(tripId, onTrip) {
        let closed = false;
        let poll = null;
        let ws = null;
        const apply = (trip) => {
            if (closed || !trip) return;
            if (trip.backend === 'd1') mark(trip.id);
            try { onTrip(trip); } catch (_) {}
        };
        const tick = async () => {
            if (closed) return;
            try {
                apply((await request(`/v1/trips/${encodeURIComponent(tripId)}`, { method: 'GET' })).trip);
            } catch (err) {
                if (err?.status === 404) {
                    apply({ id: tripId, status: 'cancelled', backend: 'd1', missing: true });
                }
            }
        };
        // El socket avisa al instante. El poll sigue aunque el socket se caiga o no abra.
        tick();
        poll = setInterval(tick, POLL_MS);
        const Socket = WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
        if (Socket) {
            getToken().then((token) => {
                if (closed) return;
                const url = `${base().replace(/^http/, 'ws')}/v1/trips/${encodeURIComponent(tripId)}/ws?token=${encodeURIComponent(token)}`;
                try { ws = new Socket(url); } catch (_) { return; }
                ws.onmessage = (ev) => {
                    try {
                        const msg = JSON.parse(ev.data);
                        if (msg?.trip) apply(msg.trip);
                    } catch (_) {}
                };
                ws.onerror = () => { try { ws.close(); } catch (_) {} };
            }).catch(() => {});
        }
        return () => {
            closed = true;
            if (poll) clearInterval(poll);
            try { ws?.close(); } catch (_) {}
        };
    }

    return {
        mode,
        enabled,
        mark,
        isCloud,
        plainTripValue,
        async create(trip) {
            const finish = (data) => {
                if (data.trip?.id) mark(data.trip.id);
                offersEnabled = true;
                return data.trip;
            };
            try {
                return finish(await request('/v1/trips', { body: { trip: plainTripValue(trip) } }));
            } catch (err) {
                if (err.status !== 413 && err.status !== 400) throw err;
                return finish(await request('/v1/trips', { body: { trip: slimTripPayload(trip) } }));
            }
        },
        get(id) {
            return request(`/v1/trips/${encodeURIComponent(id)}`, { method: 'GET' }).then((data) => {
                if (data.trip?.backend === 'd1') mark(data.trip.id);
                return data.trip;
            });
        },
        async lookup(id) {
            try {
                const trip = await request(`/v1/trips/${encodeURIComponent(id)}`, { method: 'GET' }).then((data) => data.trip);
                if (trip?.backend === 'd1') mark(trip.id);
                return { trip: trip || null, missing: !trip };
            } catch (err) {
                if (err.status === 404 || err.code === 'not-found') return { trip: null, missing: true };
                throw err;
            }
        },
        accept(id, fields) {
            return request(`/v1/trips/${encodeURIComponent(id)}/accept`, {
                body: { fields: plainTripValue(fields) },
            }).then((data) => {
                if (data.trip?.id) mark(data.trip.id);
                return data.trip;
            });
        },
        bid(id, fields) {
            return request(`/v1/trips/${encodeURIComponent(id)}/bid`, {
                body: plainTripValue(fields || {}),
            }).then((data) => data.trip);
        },
        counter(id, driverId, price) {
            return request(`/v1/trips/${encodeURIComponent(id)}/counter`, {
                body: { driverId, price },
            }).then((data) => data.trip);
        },
        take(id, driverId) {
            return request(`/v1/trips/${encodeURIComponent(id)}/take`, {
                body: { driverId },
            }).then((data) => data.trip);
        },
        declineBid(id, driverId) {
            return request(`/v1/trips/${encodeURIComponent(id)}/decline-bid`, {
                body: { driverId },
            }).then((data) => data.trip);
        },
        async listMine() {
            const data = await request('/v1/trips?bucket=mine', { method: 'GET' });
            return data.trips || [];
        },
        cancel(id, trip, extra) {
            const body = { trip: plainTripValue(trip || {}) };
            if (extra && typeof extra === 'object') {
                if (extra.reason) body.reason = String(extra.reason);
                if (extra.asStaff) body.asStaff = true;
            }
            return request(`/v1/trips/${encodeURIComponent(id)}/cancel`, {
                body,
            }).then((data) => {
                if (data.trip?.id) mark(data.trip.id);
                return data.trip;
            });
        },
        view(id, fields) {
            return request(`/v1/trips/${encodeURIComponent(id)}/view`, {
                body: plainTripValue(fields || {}),
            }).then((data) => data.trip);
        },
        applyPatch(id, patch) {
            return request(`/v1/trips/${encodeURIComponent(id)}/status`, {
                body: { patch: plainTripValue(patch) },
            }).then((data) => data.trip);
        },
        async listStaffActive() {
            return request('/v1/trips?bucket=active', { method: 'GET' });
        },
        async listPending() {
            if (!offersEnabled) return [];
            try {
                const data = await request('/v1/trips?bucket=pending', { method: 'GET' });
                offersEnabled = true;
                const trips = data.trips || [];
                trips.forEach((trip) => { if (trip?.id) mark(trip.id); });
                return trips;
            } catch (err) {
                if (err.status === 404 || err.code === 'not-found') offersEnabled = false;
                return [];
            }
        },
        watch,
        offerIntervalMs: OFFER_MS,
        mergeOfferDocs,
    };
}
