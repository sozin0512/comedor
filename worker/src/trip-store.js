import { acceptTrip, applyTripPatch, cancelTrip, createTripRecord, declineDriverBid, fail, newTripId, placeDriverBid, placePassengerCounter, recordTripView, takeDriverBid } from './trip-logic.js';

function rowTrip(row) {
    if (!row?.payload) return null;
    try {
        return JSON.parse(row.payload);
    } catch (_) {
        return null;
    }
}

/**
 * D1 es la fuente del viaje. El Durable Object solo reparte el cambio
 * a quien tiene el viaje abierto; si no está, la lectura sigue en D1.
 */
export function createTripStore(d1, opts = {}) {
    const now = () => (opts.now ? opts.now() : Date.now());

    async function broadcast(trip) {
        const room = opts.room;
        if (!room || !trip?.id || typeof room.idFromName !== 'function') return;
        try {
            const stub = room.get(room.idFromName(String(trip.id)));
            await stub.fetch(`https://trip.internal/broadcast?id=${encodeURIComponent(trip.id)}`, {
                method: 'POST',
                body: JSON.stringify({ trip }),
            });
        } catch (err) {
            console.warn('[trip] broadcast', err?.message || err);
        }
    }

    async function insert(trip) {
        await d1.prepare(
            `INSERT INTO trips (id, status, client_id, driver_id, zone_id, payload, updated_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
            trip.id,
            trip.status,
            trip.clientId,
            trip.driverId || '',
            trip.serviceZoneId || '',
            JSON.stringify(trip),
            trip.updatedAt,
            trip.createdAt
        ).run();
        await broadcast(trip);
        return trip;
    }

    async function save(prev, next) {
        const res = await d1.prepare(
            `UPDATE trips
             SET status = ?, client_id = ?, driver_id = ?, zone_id = ?, payload = ?, updated_at = ?
             WHERE id = ? AND updated_at = ?`
        ).bind(
            next.status,
            next.clientId,
            next.driverId || '',
            next.serviceZoneId || '',
            JSON.stringify(next),
            next.updatedAt,
            next.id,
            prev.updatedAt
        ).run();
        const changes = Number(res?.meta?.changes ?? 0);
        if (!changes) throw fail(409, 'aborted', 'Otro cambio llegó primero. Intenta de nuevo.');
        await broadcast(next);
        if (opts.balances && prev?.status !== 'completed' && next.status === 'completed' && next.driverId) {
            await opts.balances.chargeTrip(next, next.updatedAt || now()).catch((err) => {
                console.error('[balance] comisión', next.id, err?.message || err);
            });
        }
        return next;
    }

    return {
        async create(input, actor) {
            const trip = createTripRecord(input, actor, now(), opts.newId ? opts.newId() : newTripId());
            return insert(trip);
        },

        async get(id) {
            const row = await d1.prepare('SELECT payload FROM trips WHERE id = ?').bind(String(id || '')).first();
            return rowTrip(row);
        },

        /** Guarda a quién se avisó. No toca vistos, ofertas ni el estado. */
        async recordAlertStats(id, { notifiedIds = [], fcmOkIds = [] } = {}) {
            const union = (prev, add) => [...new Set([
                ...(Array.isArray(prev) ? prev.map(String) : []),
                ...add.map(String).filter(Boolean),
            ])];
            for (let attempt = 0; attempt < 3; attempt += 1) {
                const prev = await this.get(id);
                if (!prev || prev.status !== 'pending' || prev.driverId) return prev;
                const alertNotifiedDriverIds = union(prev.alertNotifiedDriverIds, notifiedIds);
                const alertFcmOkDriverIds = union(prev.alertFcmOkDriverIds, fcmOkIds);
                const next = {
                    ...prev,
                    alertNotifiedDriverIds,
                    eligibleDriverAlertCount: alertNotifiedDriverIds.length,
                    alertFcmOkDriverIds,
                    eligibleDriverAlertPushed: alertFcmOkDriverIds.length,
                    updatedAt: Math.max(now(), (Number(prev.updatedAt) || 0) + 1),
                };
                try {
                    return await save(prev, next);
                } catch (err) {
                    if (err?.status !== 409 || attempt === 2) throw err;
                }
            }
            return this.get(id);
        },

        async listStaffBoard() {
            const active = await d1.prepare(
                `SELECT payload FROM trips
                 WHERE status NOT IN ('completed', 'cancelled')
                 ORDER BY updated_at DESC LIMIT 200`
            ).bind().all();
            const closed = await d1.prepare(
                `SELECT id, status FROM trips
                 WHERE status IN ('completed', 'cancelled')
                 ORDER BY updated_at DESC LIMIT 200`
            ).bind().all();
            return {
                trips: (active?.results || []).map(rowTrip).filter(Boolean),
                closed: (closed?.results || []).map((row) => ({ id: row.id, status: row.status })),
            };
        },

        async listPending() {
            const res = await d1.prepare(
                `SELECT payload FROM trips
                 WHERE status IN ('pending', 'scheduled') AND driver_id = ''
                 ORDER BY created_at DESC LIMIT 40`
            ).bind().all();
            return (res?.results || []).map(rowTrip).filter(Boolean);
        },

        async findOtherActive(driverId, exceptId) {
            const row = await d1.prepare(
                `SELECT payload FROM trips
                 WHERE driver_id = ? AND status IN ('accepted', 'in_progress') AND id != ?
                 LIMIT 1`
            ).bind(String(driverId || ''), String(exceptId || '')).first();
            return rowTrip(row);
        },

        async accept(id, actor, fields) {
            const prev = await this.get(id);
            const other = await this.findOtherActive(actor.uid, id);
            const next = acceptTrip(prev, actor, fields, other, now());
            return save(prev, next);
        },

        async cancel(id, actor, snapshot, extra = {}) {
            for (let attempt = 0; attempt < 3; attempt += 1) {
                const prev = await this.get(id);
                if (!prev) {
                    // El viaje se creó en Firestore (el POST a D1 falló). Igual dejamos
                    // la cancelación aquí para que el conductor la vea sin cupo.
                    const src = snapshot && typeof snapshot === 'object' ? snapshot : {};
                    const clientId = String(src.clientId || '');
                    const driverId = String(src.driverId || '');
                    const staff = actor?.staff === true;
                    if (!staff && actor.uid !== clientId && actor.uid !== driverId) {
                        throw fail(404, 'not-found', 'El viaje no existe.');
                    }
                    if (staff && !clientId && !src.origin && !src.destination) {
                        throw fail(404, 'not-found', 'El viaje no existe.');
                    }
                    const ts = now();
                    const draft = {
                        ...src,
                        id: String(id),
                        backend: 'd1',
                        status: src.status || 'accepted',
                        clientId: clientId || actor.uid,
                        driverId: driverId || null,
                        createdAt: src.createdAt || ts,
                        origin: src.origin || 'viaje',
                        destination: src.destination || 'viaje',
                    };
                    const trip = cancelTrip(draft, actor, ts, extra);
                    trip.createdAt = draft.createdAt;
                    try {
                        return await insert(trip);
                    } catch (err) {
                        if (attempt === 2) throw err;
                    }
                    continue;
                }
                const next = cancelTrip(prev, actor, now(), extra);
                next.updatedAt = Math.max(Number(next.updatedAt) || now(), (Number(prev.updatedAt) || 0) + 1);
                try {
                    return await save(prev, next);
                } catch (err) {
                    if (err?.status !== 409 || attempt === 2) throw err;
                }
            }
            return this.get(id);
        },

        async view(id, actor, fields) {
            const prev = await this.get(id);
            const next = recordTripView(prev, actor, fields, now());
            return save(prev, next);
        },

        async bid(id, actor, fields) {
            const prev = await this.get(id);
            const next = placeDriverBid(prev, actor, fields, now());
            return save(prev, next);
        },

        async counter(id, actor, driverId, price) {
            const prev = await this.get(id);
            const next = placePassengerCounter(prev, actor, driverId, price, now());
            return save(prev, next);
        },

        async take(id, actor, driverId) {
            const prev = await this.get(id);
            const next = takeDriverBid(prev, actor, driverId, now());
            return save(prev, next);
        },

        async declineBid(id, actor, driverId) {
            const prev = await this.get(id);
            const next = declineDriverBid(prev, actor, driverId, now());
            return save(prev, next);
        },

        async listAssigned(driverId) {
            const res = await d1.prepare(
                `SELECT payload FROM trips
                 WHERE driver_id = ? AND status IN ('accepted', 'in_progress', 'scheduled')
                 ORDER BY updated_at DESC LIMIT 5`
            ).bind(String(driverId || '')).all();
            return (res?.results || []).map(rowTrip).filter(Boolean);
        },

        async patch(id, actor, fields) {
            for (let attempt = 0; attempt < 3; attempt += 1) {
                const prev = await this.get(id);
                const next = applyTripPatch(prev, actor, fields, now());
                next.updatedAt = Math.max(Number(next.updatedAt) || now(), (Number(prev?.updatedAt) || 0) + 1);
                try {
                    return await save(prev, next);
                } catch (err) {
                    if (err?.status !== 409 || attempt === 2) throw err;
                }
            }
            return this.get(id);
        },

        /** Marca el último aviso push sin pasar por las reglas del parche del viaje. */
        async saveWorkerPushState(id, workerPushState) {
            for (let attempt = 0; attempt < 3; attempt += 1) {
                const prev = await this.get(id);
                if (!prev) return null;
                const next = {
                    ...prev,
                    workerPushState,
                    updatedAt: Math.max(now(), (Number(prev.updatedAt) || 0) + 1),
                    backend: 'd1',
                };
                try {
                    return await save(prev, next);
                } catch (err) {
                    if (err?.status !== 409 || attempt === 2) throw err;
                }
            }
            return this.get(id);
        },
    };
}
