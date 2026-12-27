import { canReadTrip } from './trip-logic.js';
import { toneEventForWinningBid } from './tone-event.js';

const RESERVED = new Set(['notify-new', 'notify-event']);

export function matchTripRoute(path) {
    const m = /^\/v1\/trips(?:\/([^/]+))?(?:\/(accept|cancel|status|ws|bid|counter|take|view|decline-bid))?$/.exec(String(path || ''));
    if (!m) return null;
    if (m[1] && RESERVED.has(m[1])) return null;
    return { id: m[1] || '', action: m[2] || '' };
}

function bearer(request) {
    const header = request.headers.get('authorization') || '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    return match ? match[1] : '';
}

function json(cors, status, body) {
    const headers = new Headers(cors);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    return new Response(JSON.stringify(body), { status, headers });
}

async function actorOf(request, verifyIdToken) {
    const url = new URL(request.url);
    const token = bearer(request) || url.searchParams.get('token') || '';
    if (!token) {
        const err = new Error('Inicia sesión.');
        err.status = 401;
        err.code = 'unauthenticated';
        throw err;
    }
    try {
        const decoded = await verifyIdToken(token);
        if (!decoded?.uid) throw new Error('uid');
        return { uid: decoded.uid, email: decoded.email || '', role: decoded.role || '' };
    } catch (err) {
        if (err.status) throw err;
        const wrapped = new Error('La sesión no es válida.');
        wrapped.status = 401;
        wrapped.code = 'unauthenticated';
        throw wrapped;
    }
}

export function createTripHttp({ store, verifyIdToken, room, notifyUser, notifyStaff, notifyPriceBoost, notifyTripEvent, staffOf }) {
    return async function tripRequest(request, cors, path) {
        const route = matchTripRoute(path);
        if (!route) return json(cors, 404, { error: 'not-found', message: 'No existe.' });
        try {
            const actor = await actorOf(request, verifyIdToken);
            if (request.method === 'GET' && !route.id && !route.action) {
                const bucket = new URL(request.url).searchParams.get('bucket') || '';
                if (bucket === 'active') {
                    const staff = typeof staffOf === 'function' ? await staffOf(actor) : { staff: false };
                    if (!staff?.staff) {
                        return json(cors, 403, { error: 'permission-denied', message: 'Solo supervisión ve los viajes activos.' });
                    }
                    const board = await store.listStaffBoard();
                    return json(cors, 200, { ok: true, trips: board.trips, closed: board.closed });
                }
                if (bucket === 'mine') {
                    const trips = await store.listAssigned(actor.uid);
                    return json(cors, 200, { ok: true, trips });
                }
                if (bucket !== 'pending') {
                    return json(cors, 400, { error: 'bad-request', message: 'Falta bucket=pending.' });
                }
                const trips = await store.listPending();
                return json(cors, 200, { ok: true, trips });
            }
            if (request.method === 'POST' && !route.id && !route.action) {
                const input = await request.json().catch(() => ({}));
                const trip = await store.create(input?.trip || input, actor);
                if (typeof notifyStaff === 'function') {
                    await notifyStaff(trip.id, trip).catch((err) => {
                        console.error('[staff-trip]', trip.id, err?.message || err);
                    });
                }
                return json(cors, 200, { ok: true, trip });
            }
            if (!route.id) return json(cors, 404, { error: 'not-found', message: 'No existe.' });
            if (request.method === 'GET' && route.action === 'ws') {
                const trip = await store.get(route.id);
                if (!trip) return json(cors, 404, { error: 'not-found', message: 'El viaje no existe.' });
                if (!canReadTrip(trip, actor.uid)) {
                    return json(cors, 403, { error: 'permission-denied', message: 'No participas en este viaje.' });
                }
                const hub = room || null;
                if (!hub || typeof hub.idFromName !== 'function') {
                    return json(cors, 503, { error: 'unavailable', message: 'El tiempo real del viaje no está activo.' });
                }
                const headers = new Headers(request.headers);
                headers.set('x-hr-uid', actor.uid);
                const url = new URL(request.url);
                url.searchParams.set('id', route.id);
                url.searchParams.delete('token');
                return hub.get(hub.idFromName(route.id)).fetch(new Request(url.toString(), { headers }));
            }
            if (request.method === 'GET' && !route.action) {
                const trip = await store.get(route.id);
                if (!trip) return json(cors, 404, { error: 'not-found', message: 'El viaje no existe.' });
                if (!canReadTrip(trip, actor.uid)) {
                    return json(cors, 403, { error: 'permission-denied', message: 'No participas en este viaje.' });
                }
                return json(cors, 200, { ok: true, trip });
            }
            if (request.method === 'POST' && route.action === 'accept') {
                const body = await request.json().catch(() => ({}));
                const before = await store.get(route.id);
                const trip = await store.accept(route.id, actor, body.fields || body);
                const price = trip.priceNum || trip.negotiatedPrice || '';
                if (typeof notifyUser === 'function' && trip.clientId) {
                    notifyUser(trip.clientId, {
                        title: '🚗 ¡Conductor en camino!',
                        body: `Aceptó tu oferta de L. ${price}`,
                        data: {
                            type: 'trip_accepted',
                            tripId: route.id,
                            openPassenger: 'true',
                            toneEvent: 'passenger_accepted',
                            tag: `trip-accepted-${route.id}`,
                        },
                    }).catch(() => {});
                }
                const losers = Object.keys(before?.driverBids || {}).filter((id) => id && id !== actor.uid);
                if (typeof notifyUser === 'function') {
                    losers.forEach((id) => {
                        notifyUser(id, {
                            title: 'Viaje tomado',
                            body: 'El cliente eligió otra oferta.',
                            data: { type: 'trip_taken_other', tripId: route.id, openDriver: 'true', tag: `trip-taken-${route.id}-${id}` },
                        }).catch(() => {});
                    });
                }
                return json(cors, 200, { ok: true, trip });
            }
            if (request.method === 'POST' && route.action === 'cancel') {
                const body = await request.json().catch(() => ({}));
                const staff = typeof staffOf === 'function' ? await staffOf(actor) : { staff: false };
                const cancelActor = {
                    ...actor,
                    staff: staff?.staff === true,
                    staffRole: staff?.role || (staff?.admin ? 'admin' : '') || actor.role || '',
                };
                const trip = await store.cancel(route.id, cancelActor, body.trip || null, {
                    reason: body.reason || '',
                });
                if (typeof notifyTripEvent === 'function') {
                    await notifyTripEvent(route.id, { uid: actor.uid, staff: cancelActor.staff }).catch((err) => {
                        console.error('[trip-cancel]', route.id, err?.message || err);
                    });
                }
                return json(cors, 200, { ok: true, trip });
            }
            if (request.method === 'POST' && route.action === 'view') {
                const body = await request.json().catch(() => ({}));
                const trip = await store.view(route.id, actor, body);
                return json(cors, 200, { ok: true, trip });
            }
            if (request.method === 'POST' && route.action === 'decline-bid') {
                const body = await request.json().catch(() => ({}));
                const trip = await store.declineBid(route.id, actor, body.driverId);
                return json(cors, 200, { ok: true, trip });
            }
            if (request.method === 'POST' && (route.action === 'bid' || route.action === 'counter' || route.action === 'take')) {
                const body = await request.json().catch(() => ({}));
                const before = route.action === 'take' ? await store.get(route.id) : null;
                let trip;
                if (route.action === 'bid') trip = await store.bid(route.id, actor, body);
                else if (route.action === 'counter') trip = await store.counter(route.id, actor, body.driverId, body.price);
                else trip = await store.take(route.id, actor, body.driverId);
                const notify = notifyUser;
                if (typeof notify === 'function') {
                    if (route.action === 'bid') {
                        const driverName = trip.driverBids?.[actor.uid]?.name || body.name || 'Un conductor';
                        const price = trip.driverBids?.[actor.uid]?.price || body.price;
                        notify(trip.clientId, {
                            title: '💰 Nueva oferta',
                            body: `${driverName} ofrece L. ${price}`,
                            data: {
                                type: 'driver_bid',
                                tripId: route.id,
                                openPassenger: 'true',
                                toneEvent: 'passenger_offer',
                                price: String(price ?? ''),
                                driverName: String(driverName || ''),
                                tag: `trip-bid-${route.id}-${actor.uid}`,
                            },
                        }).catch(() => {});
                    } else if (route.action === 'counter') {
                        notify(body.driverId, {
                            title: '💬 Contraoferta del cliente',
                            body: `El cliente propone L. ${body.price} por el viaje`,
                            data: {
                                type: 'passenger_counter',
                                tripId: route.id,
                                openDriver: 'true',
                                toneEvent: 'passenger_counter',
                                tag: `passenger-counter-${route.id}-${body.driverId}`,
                            },
                        }).catch(() => {});
                    } else {
                        const price = trip.priceNum || '';
                        notify(trip.driverId, {
                            title: '🎉 ¡El cliente eligió tu oferta!',
                            body: `Precio acordado: L. ${price} · ¡Entrá para iniciar el viaje!`,
                            data: {
                                type: 'trip_accepted',
                                tripId: route.id,
                                openDriver: 'true',
                                toneEvent: toneEventForWinningBid(),
                                tag: `trip-accepted-${route.id}-${trip.driverId}`,
                            },
                        }).catch(() => {});
                        Object.keys(before?.driverBids || {}).filter((id) => id && id !== trip.driverId).forEach((id) => {
                            notify(id, {
                                title: 'Viaje tomado',
                                body: 'El cliente eligió otra oferta.',
                                data: { type: 'trip_taken_other', tripId: route.id, openDriver: 'true', tag: `trip-taken-${route.id}-${id}` },
                            }).catch(() => {});
                        });
                    }
                }
                return json(cors, 200, { ok: true, trip });
            }
            if (request.method === 'POST' && route.action === 'status') {
                const body = await request.json().catch(() => ({}));
                const before = await store.get(route.id);
                const trip = await store.patch(route.id, actor, body.patch || body);
                const boosted = trip?.status === 'pending' && !trip.driverId
                    && Number(trip.priceNum) > Number(before?.priceNum);
                if (boosted && typeof notifyPriceBoost === 'function') {
                    await notifyPriceBoost(trip, before).catch((err) => {
                        console.error('[trip-boost]', trip.id, err?.message || err);
                    });
                }
                return json(cors, 200, { ok: true, trip });
            }
            return json(cors, 405, { error: 'method', message: 'Método no permitido.' });
        } catch (err) {
            const status = err.status || 500;
            return json(cors, status, {
                error: err.code || 'internal',
                message: err.message || 'No se pudo guardar el viaje.',
            });
        }
    };
}
