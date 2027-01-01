/**
 * Etapa 1 de la salida de Cloud Functions: aviso push de viaje nuevo a conductores.
 *
 * Misma elección de conductores y mismo texto que notifyEligibleDriversNewTrip
 * (functions/index.js), con las reglas copiadas en trip-alert-rules.js.
 * Diferencias a propósito (para el plan gratis de Firestore y de Workers):
 *   - Lee drivers_location + usuarios con role=driver (no TODOS los usuarios),
 *     y guarda esa lista 2 min en memoria.
 *   - Los tokens privados se leen solo de quienes van a recibir el aviso.
 *   - Sin WhatsApp (etapa posterior).
 *
 * Una sola vez por viaje: se reclama con `workerAlertClaimAtMs` y la precondición
 * updateTime de Firestore, así el cron y la app no avisan dos veces.
 */
import {
    driverNewTripAlertTier, resolveTripZoneId, getDepartmentForZone,
    requiredRideVehicleType, requiredFreightVehicleType, requiredVehicleTypesForTrip,
    isFreightService, isDriverForTripPush, isDriverBlockedFromTripPush,
    driverCanReceiveTripAlert, tripVehicleBadgeLabel,
    fcmTokenMapFromDoc, liveFcmTokenRecordsFromMaps,
} from './trip-alert-rules.js';
import storeRotation from '../../functions/store-delivery-rotation.js';
import schedCopy from '../../functions/scheduled-trip-driver-ui.js';
import rideCategory from '../../functions/ride-category-offer.js';
import { FsTimestamp } from './firestore-rest.js';
import { toneEventForTrip } from './tone-event.js';

const { isStoreDeliveryTrip } = storeRotation;
const { driverQualifiesForCategory } = rideCategory;

export const FRESH_TRIP_MS = 20 * 60 * 1000;
const CLAIM_STALE_MS = 90 * 1000;
const DRIVER_CACHE_MS = 2 * 60 * 1000;
const VIP_WAIT_MS = 18 * 1000;
export const TOKENS_PER_BATCH = 40;
const MAX_RECIPIENTS = 400;
const MAX_TRIES = 3;

function timeMs(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    const n = Date.parse(v);
    return Number.isFinite(n) ? n : 0;
}

function isVipRideTrip(t) {
    if (!t || isStoreDeliveryTrip(t)) return false;
    if (t.scheduledFor || t.staffCreatedBy) return false;
    const svc = String(t.serviceType || '').toLowerCase();
    return svc === 'vip' || svc === 'taxi_vip' || svc === 'auto';
}

/** Qué hacer con un viaje ahora: 'all' (avisar a la ciudad), 'offered' (solo al de turno), o null. */
export function tripAlertPlan(trip, nowMs = Date.now()) {
    if (!trip || trip.status !== 'pending' || trip.isDemandSimulation || trip.driverId) return null;
    if (trip.trashedAtMs) return null;
    if (trip.staffCreatedBy && trip.staffCreatedClientClaimed !== true) return null;
    const created = timeMs(trip.createdAt);
    if (!created || nowMs - created > FRESH_TRIP_MS) return null;
    // Pedido de tienda en rotación: suena solo el repartidor de turno.
    if (isStoreDeliveryTrip(trip) && trip.offerPhase === 'exclusive' && trip.offeredToDriverId) {
        const done = Array.isArray(trip.workerOfferPushedIds) ? trip.workerOfferPushedIds.map(String) : [];
        if (done.includes(String(trip.offeredToDriverId))) return null;
        // Turno ya vencido: no despertar a quien ya no puede aceptarlo.
        const expires = Number(trip.offerExpiresAtMs) || 0;
        if (expires && nowMs > expires + 2000) return null;
        return { mode: 'offered', driverId: String(trip.offeredToDriverId) };
    }
    if (trip.eligibleDriverAlertSent) return null;
    if ((Number(trip.workerAlertTries) || 0) >= MAX_TRIES) return null;
    const claimAt = Number(trip.workerAlertClaimAtMs) || 0;
    if (claimAt && nowMs - claimAt < CLAIM_STALE_MS) return null;
    // VIP: la app esconde el viaje hasta 20 s mientras «elige al más cercano».
    const waitMs = isVipRideTrip(trip) && !trip.offerPhase && created ? Math.max(0, created + VIP_WAIT_MS - nowMs) : 0;
    return { mode: 'all', waitMs };
}

/** Precio del aviso: `priceNum` manda; si no hay número, se usa el texto `price`. */
export function tripPriceLabel(trip = {}) {
    const n = Number(trip?.priceNum);
    if (Number.isFinite(n) && n > 0) {
        const fromText = Number(String(trip?.price || '').replace(/[^\d.]/g, ''));
        if (trip?.price && Number.isFinite(fromText) && Math.abs(fromText - n) < 0.001) {
            return String(trip.price);
        }
        return `L. ${n.toFixed(n % 1 === 0 ? 0 : 2)}`;
    }
    return trip?.price || 'Nuevo';
}

export function tripWithLivePrice(trip = {}) {
    const price = tripPriceLabel(trip);
    return { ...trip, price };
}

export function buildTripOfferCopy(trip) {
    trip = tripWithLivePrice(trip || {});
    const serviceType = trip.serviceType || 'auto';
    const freight = isFreightService(serviceType);
    const storeTrip = isStoreDeliveryTrip(trip);
    const price = trip.price || 'Nuevo';
    const originShort = String(trip.origin || '').slice(0, 42);
    const svcLabel = tripVehicleBadgeLabel(serviceType, trip);
    const schedCity = schedCopy.scheduledOfferPush(trip, { kind: 'city' });
    const schedNear = schedCopy.scheduledOfferPush(trip, { kind: 'nearby' });
    const titleCity = schedCity ? schedCity.title : `🆕 ${svcLabel} en tu ciudad`;
    const titleNearby = schedNear
        ? schedNear.title
        : (freight ? `🆕 ${svcLabel} en tu zona` : `🆕 ${svcLabel} cerca, en tu departamento`);
    const zoneTag = storeTrip && trip.deliveryZoneName ? ` · ${String(trip.deliveryZoneName).slice(0, 30)}` : '';
    const body = schedCity
        ? schedCity.body
        : (storeTrip
            ? `${price}${zoneTag} · ${String(trip.deliveryDetails?.restaurant || trip.originPlaceName || originShort || 'Tienda').slice(0, 40)} → ${String(trip.destination || '').slice(0, 40)} — ¡Entrá a aceptar!`
            : `${price} · ${originShort || 'Ubicación'} — ¡Entrá a aceptar!`);
    return { titleCity, titleNearby, body, storeTrip, serviceType };
}

export function pushDataFor(tripId, trip, driverId, storeTrip) {
    const live = tripWithLivePrice(trip || {});
    return {
        type: 'trip_offer',
        tripId,
        serviceType: live.serviceType || '',
        price: String(live.price || ''),
        tag: `trip-offer-city-${tripId}-${String(driverId).slice(0, 8)}`,
        openDriver: 'true',
        superVibrate: 'true',
        notifiedBy: 'worker',
        toneEvent: toneEventForTrip(storeTrip ? { ...live, storeOrder: true } : live),
        ...(storeTrip ? { storeOrder: 'true', alertSound: 'nuevo_pedido' } : {}),
    };
}

/** Conductores de la ciudad y cercanos, igual que el servidor viejo. */
export function pickRecipients(trip, drivers, { rideCutoffs = null } = {}) {
    const serviceType = trip.serviceType || 'auto';
    const requiredType = isFreightService(serviceType)
        ? requiredFreightVehicleType(serviceType)
        : requiredRideVehicleType(serviceType);
    const requiredTypes = isStoreDeliveryTrip(trip) ? requiredVehicleTypesForTrip(trip) : [requiredType];
    const declined = new Set((trip.declinedDriverIds || []).map(String));
    const city = new Set();
    const nearby = new Set();
    for (const { uid, user, loc } of drivers) {
        if (!uid || declined.has(uid)) continue;
        const u = user || {};
        const l = loc || {};
        if (!isDriverForTripPush(u, l)) continue;
        if (isDriverBlockedFromTripPush(u, l)) continue;
        if (requiredType && !requiredTypes.some((rt) => driverCanReceiveTripAlert(u, l, rt))) continue;
        if (trip.rideCategory && !driverQualifiesForCategory(
            { ...u, vehicleType: l.vehicleType || u.vehicleType }, trip.rideCategory, rideCutoffs)) continue;
        const tier = driverNewTripAlertTier(u, l, trip);
        if (tier === 'city') city.add(uid);
        else if (tier === 'nearby') nearby.add(uid);
    }
    if (trip.offeredToDriverId) city.add(String(trip.offeredToDriverId));
    (trip.candidateDriverIds || []).forEach((id) => { if (id) city.add(String(id)); });
    const cityList = [...city];
    const nearbyList = [...nearby].filter((id) => !city.has(id));
    return {
        cityList: cityList.slice(0, MAX_RECIPIENTS),
        nearbyList: nearbyList.slice(0, Math.max(0, MAX_RECIPIENTS - cityList.length)),
    };
}

export function tokenRecordsFor(pub, priv) {
    const p = pub || {};
    const q = priv || {};
    return liveFcmTokenRecordsFromMaps([fcmTokenMapFromDoc(p), fcmTokenMapFromDoc(q), p.fcmToken, q.fcmToken]);
}

/**
 * deps: { fs (firestore-rest), appId, sendBatch(jobs) → [{ driverId, sent, tokens }], log }
 * jobs: [{ driverId, title, body, data, tokens }]
 */
export function createTripAlerts({ fs, appId, sendBatch, dryRun = false, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    const pub = `artifacts/${appId}/public/data`;
    let driverCache = { at: 0, list: null };

    async function loadDrivers() {
        if (driverCache.list && Date.now() - driverCache.at < DRIVER_CACHE_MS) return driverCache.list;
        const [locs, roleDrivers] = await Promise.all([
            fs.runQuery(pub, { from: [{ collectionId: 'drivers_location' }] }),
            fs.runQuery(pub, {
                from: [{ collectionId: 'users' }],
                where: { fieldFilter: { field: { fieldPath: 'role' }, op: 'EQUAL', value: { stringValue: 'driver' } } },
            }),
        ]);
        const users = new Map(roleDrivers.map((d) => [d.id, d.data]));
        const locById = new Map(locs.map((d) => [d.id, d.data]));
        const missing = [...locById.keys()].filter((id) => !users.has(id));
        if (missing.length) {
            const got = await fs.batchGet(missing.map((id) => `${pub}/users/${id}`));
            missing.forEach((id) => users.set(id, got.get(`${pub}/users/${id}`) || {}));
        }
        const ids = new Set([...users.keys(), ...locById.keys()]);
        const list = [...ids].map((uid) => ({ uid, user: users.get(uid) || {}, loc: locById.get(uid) || {} }));
        driverCache = { at: Date.now(), list };
        return list;
    }

    async function tokensFor(driverIds, drivers) {
        const pubById = new Map(drivers.map((d) => [d.uid, d.user]));
        const privPaths = driverIds.map((id) => `artifacts/${appId}/users/${id}/profile/data`);
        const privs = privPaths.length ? await fs.batchGet(privPaths) : new Map();
        const out = new Map();
        driverIds.forEach((id, i) => {
            const recs = tokenRecordsFor(pubById.get(id), privs.get(privPaths[i]));
            out.set(id, recs.map((r) => r.token));
        });
        return out;
    }

    async function runBatches(jobs) {
        const withTokens = jobs.filter((j) => j.tokens.length);
        const batches = [];
        let cur = [];
        let n = 0;
        for (const j of withTokens) {
            if (cur.length && n + j.tokens.length > TOKENS_PER_BATCH) { batches.push(cur); cur = []; n = 0; }
            cur.push(j);
            n += j.tokens.length;
        }
        if (cur.length) batches.push(cur);
        const results = await Promise.all(batches.map((b) => sendBatch(b).catch((e) => {
            log('batch error', e?.message || e);
            return b.map((j) => ({ driverId: j.driverId, sent: 0, tokens: j.tokens.length }));
        })));
        const byId = new Map(results.flat().map((r) => [r.driverId, r]));
        return jobs.map((j) => byId.get(j.driverId) || { driverId: j.driverId, sent: 0, tokens: j.tokens.length });
    }

    /** Avisa a la ciudad. Devuelve un resumen. */
    async function notifyAll(tripId, snap) {
        const path = `${pub}/trips/${tripId}`;
        const claimed = dryRun || await fs.patchDoc(path, { workerAlertClaimAtMs: Date.now() }, { updateTime: snap.updateTime });
        if (!claimed) return { skipped: 'claimed-elsewhere' };
        const startedAt = Date.now();
        try {
            return await notifyAllClaimed(tripId, snap, startedAt);
        } catch (e) {
            const msg = String(e?.message || e).slice(0, 200);
            log('notifyAll error', tripId, msg);
            // Soltar el reclamo para que el cron lo intente otra vez (máx. MAX_TRIES).
            if (!dryRun) {
                await fs.patchDoc(path, {
                    workerAlertClaimAtMs: 0,
                    workerAlertError: msg,
                    workerAlertTries: (Number(snap.data.workerAlertTries) || 0) + 1,
                }).catch(() => {});
            }
            return { tripId, error: msg };
        }
    }

    async function notifyAllClaimed(tripId, snap, startedAt) {
        const path = `${pub}/trips/${tripId}`;
        const trip = snap.data;
        let rideCutoffs = null;
        if (trip.rideCategory) {
            rideCutoffs = (await fs.getDoc(`${pub}/appSettings/rideCategories`).catch(() => null))?.data || null;
        }
        const drivers = await loadDrivers();
        const { cityList, nearbyList } = pickRecipients(trip, drivers, { rideCutoffs });
        const ids = [...cityList, ...nearbyList];
        const copy = buildTripOfferCopy(trip);
        const tokens = await tokensFor(ids, drivers);
        const jobs = ids.map((id, i) => ({
            driverId: id,
            title: i < cityList.length ? copy.titleCity : copy.titleNearby,
            body: copy.body,
            data: pushDataFor(tripId, trip, id, copy.storeTrip),
            tokens: tokens.get(id) || [],
        }));
        const results = await runBatches(jobs);
        const okIds = results.filter((r) => r.sent > 0).map((r) => r.driverId);
        const noTokIds = results.filter((r) => r.tokens === 0).map((r) => r.driverId);
        const union = (prev, add) => [...new Set([...(Array.isArray(prev) ? prev.map(String) : []), ...add])];
        const now = new FsTimestamp(Date.now());
        const zone = resolveTripZoneId(trip) || null;
        const patch = {
            eligibleDriverAlertSent: true,
            eligibleDriverAlertCount: ids.length,
            eligibleDriverAlertPushed: okIds.length,
            eligibleDriverAlertNoToken: noTokIds.length,
            eligibleDriverAlertAt: now,
            eligibleDriverAlertZone: zone,
            eligibleDriverDeptAlertSent: true,
            eligibleDriverDeptAlertCount: nearbyList.length,
            eligibleDriverDeptAlertPushed: okIds.length,
            eligibleDriverDeptAlertAt: now,
            eligibleDriverDeptAlertZone: zone,
            eligibleDriverDeptAlertDepartment: getDepartmentForZone(zone) || null,
            eligibleDriverAlertBy: 'worker',
            eligibleDriverAlertMs: Date.now() - startedAt,
        };
        if (ids.length) {
            patch.alertNotifiedDriverIds = union(trip.alertNotifiedDriverIds, ids);
            patch.alertFirstNotifiedAtMs = trip.alertFirstNotifiedAtMs || Date.now();
            if (okIds.length) patch.alertFcmOkDriverIds = union(trip.alertFcmOkDriverIds, okIds);
            if (noTokIds.length) patch.alertNoTokenDriverIds = union(trip.alertNoTokenDriverIds, noTokIds);
        }
        if (!dryRun) await fs.patchDoc(path, patch);
        const summary = { tripId, dryRun, zone, city: cityList.length, nearby: nearbyList.length, pushed: okIds.length, noToken: noTokIds.length };
        log('notifyAll', JSON.stringify(summary));
        return summary;
    }

    async function notifyOffered(tripId, snap, driverId) {
        const path = `${pub}/trips/${tripId}`;
        const trip = snap.data;
        const done = Array.isArray(trip.workerOfferPushedIds) ? trip.workerOfferPushedIds.map(String) : [];
        const claimed = dryRun || await fs.patchDoc(path, { workerOfferPushedIds: [...done, driverId] }, { updateTime: snap.updateTime });
        if (!claimed) return { skipped: 'claimed-elsewhere' };
        const drivers = await loadDrivers();
        const tokens = await tokensFor([driverId], drivers);
        const copy = buildTripOfferCopy(trip);
        const [r] = await runBatches([{
            driverId,
            title: copy.titleCity,
            body: copy.body,
            data: pushDataFor(tripId, trip, driverId, copy.storeTrip),
            tokens: tokens.get(driverId) || [],
        }]);
        log('notifyOffered', tripId, driverId, r.sent);
        return { tripId, offered: driverId, pushed: r.sent > 0 ? 1 : 0 };
    }

    /** Revisa un viaje y avisa si toca. Lo usan el endpoint y el cron. */
    async function processTrip(tripId, opts = {}) {
        // Si otro cambio llegó justo entre leer y reclamar, leer de nuevo (máx. 3 veces).
        let r = null;
        for (let i = 0; i < 3; i += 1) {
            r = await processTripOnce(tripId, i === 0 ? opts : { ...opts, snap: null });
            if (r?.skipped !== 'claimed-elsewhere') return r;
        }
        return r;
    }

    async function processTripOnce(tripId, { snap = null, allowWait = true } = {}) {
        let s = snap || await fs.getDoc(`${pub}/trips/${tripId}`);
        if (!s) return { skipped: 'not-found' };
        let plan = tripAlertPlan(s.data);
        if (!plan) return { skipped: 'nothing-to-do' };
        if (plan.mode === 'all' && plan.waitMs > 0) {
            if (!allowWait) return { skipped: 'vip-wait' };
            await sleep(plan.waitMs);
            s = await fs.getDoc(`${pub}/trips/${tripId}`);
            plan = s ? tripAlertPlan(s.data) : null;
            if (!plan) return { skipped: 'nothing-to-do' };
        }
        if (plan.mode === 'offered') return notifyOffered(tripId, s, plan.driverId);
        return notifyAll(tripId, s);
    }

    /** Cron: viajes pendientes recientes que nadie avisó. */
    async function sweep() {
        const rows = await fs.runQuery(pub, {
            from: [{ collectionId: 'trips' }],
            where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
            limit: 50,
        });
        const out = [];
        for (const row of rows) {
            if (!tripAlertPlan(row.data)) continue;
            out.push(await processTrip(row.id, { snap: row, allowWait: false }).catch((e) => ({ tripId: row.id, error: e?.message || String(e) })));
        }
        return out;
    }

    return { processTrip, sweep, loadDrivers };
}
