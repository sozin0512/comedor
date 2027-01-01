import { WorkerEntrypoint } from 'cloudflare:workers';
import { createHandler } from './handler.js';
import { verifyFirebaseIdToken } from './firebase-token.js';
import { createRoleLookup } from './firestore.js';
import { createR2 } from './r2.js';
import { configFromEnv } from './config.js';
import { getScopedAccessToken } from './google-auth.js';
import { createFirestoreRest } from './firestore-rest.js';
import { createTripAlerts } from './trip-alerts.js';
import { createTripEvents } from './trip-events.js';
import { sendJobs } from './fcm.js';
import { PUBLIC_DATASETS } from './public-data.js';
import { createD1PushDb, deviceFromBody, statusFromBody } from './push-directory.js';
import { countRideSupply } from './ride-supply.js';
import { createPushAlerts } from './push-alerts.js';
import { createStaffTripAlerts } from './staff-trip-alert.js';
import { resolveVerificationStaff } from './verification-access.js';
import { createTripStore } from './trip-store.js';
import { createBalanceStore } from './balance-store.js';
import { createBalanceHttp } from './balance-http.js';
import { createTripHttp } from './trip-http.js';
import { TripRoom } from './trip-room.js';
import { createVerificationStore } from './verification-store.js';
import { createVerificationHttp } from './verification-http.js';
import { createPhoneAuthStore } from './phone-auth-store.js';
import { createFirebasePhoneLookup } from './phone-auth-firebase.js';
import { createPhoneAuthHttp } from './phone-auth-http.js';
import { createFixedFaresStore } from './fixed-fares-store.js';
import { createFixedFaresHttp } from './fixed-fares-http.js';
import { AUTH_LOOKUP_SCOPES } from './google-auth.js';

export { TripRoom };

export { configFromEnv };

function missingConfig(config) {
    if (!config.accountId || !config.accessKeyId || !config.secretAccessKey) return true;
    if (!config.bucket || !config.publicBucket || !config.publicUrl) return true;
    if (!config.serviceAccountJson) return true;
    return false;
}

function pushDeps(env) {
    const config = configFromEnv(env);
    const getToken = () => getScopedAccessToken(config.serviceAccountJson);
    return { config, getToken };
}

/**
 * Avisos de viaje: cada tanda de ~40 envíos FCM corre en su propia invocación
 * (enlace del Worker consigo mismo, env.PUSH) para no pasar el límite de
 * subpeticiones del plan gratis. Sin el enlace, se manda aquí mismo.
 */
function d1Alerts(env) {
    if (!env.PUSH_DB) return null;
    const { config, getToken } = pushDeps(env);
    const sendBatch = env.PUSH && typeof env.PUSH.sendJobs === 'function'
        ? (jobs) => env.PUSH.sendJobs(jobs)
        : (jobs) => sendJobs({ projectId: config.projectId, getToken }, jobs);
    return createPushAlerts({
        db: createD1PushDb(env.PUSH_DB),
        sendBatch,
        tripStore: createTripStore(env.PUSH_DB, { room: env.TRIP_ROOM }),
        log: (...a) => console.log('[push]', ...a),
    });
}

export function createTripAlertRuntime(env) {
    const { config, getToken } = pushDeps(env);
    const fs = createFirestoreRest({ projectId: config.projectId, getToken });
    const sendBatch = env.PUSH && typeof env.PUSH.sendJobs === 'function'
        ? (jobs) => env.PUSH.sendJobs(jobs)
        : (jobs) => sendJobs({ projectId: config.projectId, getToken }, jobs);
    return createTripAlerts({
        fs,
        appId: config.appId,
        sendBatch,
        log: (...a) => console.log('[trip-alert]', ...a),
    });
}

export function createTripEventsRuntime(env) {
    const { config, getToken } = pushDeps(env);
    const fs = createFirestoreRest({ projectId: config.projectId, getToken });
    return createTripEvents({
        fs,
        appId: config.appId,
        sendBatch: (jobs) => sendJobs({ projectId: config.projectId, getToken }, jobs),
        log: (...a) => console.log('[trip-event]', ...a),
        tripStore: env.PUSH_DB ? createTripStore(env.PUSH_DB, { room: env.TRIP_ROOM }) : null,
    });
}

/** Lista pública con caché de Cloudflare (TTL por lista). Devuelve { at, items } o null. */
export async function loadPublicDataset(env, name, ctx) {
    const def = Object.prototype.hasOwnProperty.call(PUBLIC_DATASETS, name) ? PUBLIC_DATASETS[name] : null;
    if (!def) return null;
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const key = new Request(`https://cache.honduraite.internal/dataset/${name}/v1`);
    if (cache) {
        const hit = await cache.match(key);
        if (hit) return hit.json();
    }
    const { config, getToken } = pushDeps(env);
    const fs = createFirestoreRest({ projectId: config.projectId, getToken });
    const items = await def.load(fs, config.appId);
    const result = { at: Date.now(), ttlS: def.ttlS, items };
    if (cache) {
        const res = new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${def.ttlS}` },
        });
        const put = cache.put(key, res);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(put);
        else await put;
    }
    return result;
}

export class PushSender extends WorkerEntrypoint {
    async sendJobs(jobs) {
        const { config, getToken } = pushDeps(this.env);
        return sendJobs({ projectId: config.projectId, getToken }, Array.isArray(jobs) ? jobs : []);
    }
}

export function createRuntime(env) {
    const config = configFromEnv(env);
    if (missingConfig(config)) {
        return async () => new Response(JSON.stringify({
            error: 'config',
            message: 'Falta configuración del servicio.',
        }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
    }
    const r2 = createR2({
        accountId: config.accountId,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
    });
    const roles = createRoleLookup({
        projectId: config.projectId,
        appId: config.appId,
        serviceAccountJson: config.serviceAccountJson,
    });
    let alerts = null;
    let events = null;
    return createHandler({
        config,
        verifyIdToken: (token) => verifyFirebaseIdToken(token, { projectId: config.projectId }),
        getRoleDoc: (uid) => roles.getRoleDoc(uid),
        presignUpload: (opts) => r2.presignUpload(opts),
        presignRead: (opts) => r2.presignRead(opts),
        deleteObject: (opts) => r2.deleteObject(opts),
        registerPushDevice: async (uid, body) => {
            if (!env.PUSH_DB) {
                const err = new Error('Falta la base D1 de avisos.');
                err.status = 500;
                throw err;
            }
            const row = deviceFromBody(uid, body);
            await createD1PushDb(env.PUSH_DB).upsertDevice(row);
        },
        updatePushStatus: async (uid, body) => {
            if (!env.PUSH_DB) return 0;
            return createD1PushDb(env.PUSH_DB).updateStatus(uid, statusFromBody(body));
        },
        processTripAlert: async (tripId, trip) => {
            const directory = d1Alerts(env);
            if (!directory) {
                const err = new Error('Falta la base D1 de avisos.');
                return Promise.reject(err);
            }
            const { config, getToken } = pushDeps(env);
            const sendBatch = env.PUSH && typeof env.PUSH.sendJobs === 'function'
                ? (jobs) => env.PUSH.sendJobs(jobs)
                : (jobs) => sendJobs({ projectId: config.projectId, getToken }, jobs);
            await createStaffTripAlerts({
                db: createD1PushDb(env.PUSH_DB),
                sendBatch,
                log: (...a) => console.log('[staff-trip]', ...a),
            }).notifyStaffNewTrip(tripId, trip).catch((err) => {
                console.error('[staff-trip]', tripId, err?.message || err);
            });
            return directory.notifyTrip(tripId, trip);
        },
        processOrderAlert: (orderId, order) => {
            const directory = d1Alerts(env);
            if (!directory) {
                const err = new Error('Falta la base D1 de avisos.');
                return Promise.reject(err);
            }
            return directory.notifyOrder(orderId, order);
        },
        loadPublicDataset: (name, ctx) => loadPublicDataset(env, name, ctx),
        balanceRequest: env.PUSH_DB ? createBalanceHttp({
            store: createBalanceStore(env.PUSH_DB),
            db: env.PUSH_DB,
            verifyIdToken: (token) => verifyFirebaseIdToken(token, { projectId: config.projectId }),
        }) : null,
        tripRequest: env.PUSH_DB ? createTripHttp({
            store: createTripStore(env.PUSH_DB, { room: env.TRIP_ROOM, balances: createBalanceStore(env.PUSH_DB) }),
            room: env.TRIP_ROOM,
            verifyIdToken: (token) => verifyFirebaseIdToken(token, { projectId: config.projectId }),
            staffOf: (actor) => resolveVerificationStaff(env.PUSH_DB, actor),
            notifyTripEvent: async (tripId, caller) => {
                events = events || createTripEventsRuntime(env);
                return events.processTripEvent(tripId, caller);
            },
            notifyStaff: async (tripId, trip) => {
                const { config, getToken } = pushDeps(env);
                const sendBatch = env.PUSH && typeof env.PUSH.sendJobs === 'function'
                    ? (jobs) => env.PUSH.sendJobs(jobs)
                    : (jobs) => sendJobs({ projectId: config.projectId, getToken }, jobs);
                const alerts = createStaffTripAlerts({
                    db: createD1PushDb(env.PUSH_DB),
                    sendBatch,
                    log: (...a) => console.log('[staff-trip]', ...a),
                });
                return alerts.notifyStaffNewTrip(tripId, trip);
            },
            notifyPriceBoost: async (trip, before) => {
                const directory = d1Alerts(env);
                if (!directory) return { skipped: 'no-db' };
                const { config, getToken } = pushDeps(env);
                const sendBatch = env.PUSH && typeof env.PUSH.sendJobs === 'function'
                    ? (jobs) => env.PUSH.sendJobs(jobs)
                    : (jobs) => sendJobs({ projectId: config.projectId, getToken }, jobs);
                return createPushAlerts({
                    db: createD1PushDb(env.PUSH_DB),
                    sendBatch,
                    log: (...a) => console.log('[trip-boost]', ...a),
                }).notifyPriceBoost(trip, before);
            },
            notifyUser: async (uid, job) => {
                if (!uid || !job) return;
                const rows = await createD1PushDb(env.PUSH_DB).listDevices();
                const tokens = rows.filter((row) => row.uid === uid && row.token).map((row) => row.token);
                if (!tokens.length) return;
                const { config: cfg, getToken } = pushDeps(env);
                await sendJobs({ projectId: cfg.projectId, getToken }, [{
                    driverId: uid,
                    title: job.title,
                    body: job.body,
                    data: job.data || {},
                    tokens,
                }]);
            },
        }) : null,
        listOnlineDrivers: env.PUSH_DB
            ? () => createD1PushDb(env.PUSH_DB).listOnlineDrivers(Date.now())
            : null,
        rideSupply: env.PUSH_DB
            ? async (zoneId) => countRideSupply(await createD1PushDb(env.PUSH_DB).listSupplyRows(zoneId))
            : null,
        verificationRequest: env.PUSH_DB ? createVerificationHttp({
            db: env.PUSH_DB,
            store: createVerificationStore(env.PUSH_DB),
            verifyIdToken: (token) => verifyFirebaseIdToken(token, { projectId: config.projectId }),
        }) : null,
        settingsRequest: env.PUSH_DB ? createFixedFaresHttp({
            db: env.PUSH_DB,
            store: createFixedFaresStore(env.PUSH_DB),
            verifyIdToken: (token) => verifyFirebaseIdToken(token, { projectId: config.projectId }),
        }) : null,
        phoneAuthRequest: createPhoneAuthHttp({
            store: env.PUSH_DB ? createPhoneAuthStore(env.PUSH_DB) : null,
            firebase: createFirebasePhoneLookup({
                projectId: config.projectId,
                appId: config.appId,
                getToken: () => getScopedAccessToken(config.serviceAccountJson, AUTH_LOOKUP_SCOPES),
                fs: createFirestoreRest({
                    projectId: config.projectId,
                    getToken: () => getScopedAccessToken(config.serviceAccountJson, AUTH_LOOKUP_SCOPES),
                }),
            }),
            verifyIdToken: (token) => verifyFirebaseIdToken(token, { projectId: config.projectId }),
        }),
        processTripEvent: async (tripId, caller) => {
            events = events || createTripEventsRuntime(env);
            alerts = alerts || createTripAlertRuntime(env);
            // Pedido de tienda en rotación: el turno cambia cada 15 s; avisar ya al de turno
            // (el cron de cada minuto llega tarde). Después, los avisos a la otra parte.
            const alert = await alerts.processTrip(tripId, { allowWait: false }).catch((err) => {
                console.error('[trip-event] alert', tripId, err?.message || err);
                return { error: String(err?.message || err) };
            });
            const event = await events.processTripEvent(tripId, caller);
            return { alert, event };
        },
    });
}

export default {
    async fetch(request, env, ctx) {
        try {
            const handler = createRuntime(env);
            return await handler(request, ctx);
        } catch (err) {
            console.error('[worker] fetch', err?.stack || err?.message || err);
            return new Response(JSON.stringify({
                error: 'internal',
                message: 'No se pudo preparar el archivo.',
            }), {
                status: 500,
                headers: { 'Content-Type': 'application/json; charset=utf-8' },
            });
        }
    },

    /** Cada minuto: reintenta avisos guardados en D1. No lee Firestore. */
    async scheduled(_event, env, ctx) {
        const alerts = d1Alerts(env);
        if (!alerts) {
            console.error('[push] sweep sin D1');
            return;
        }
        ctx.waitUntil(alerts.sweep().then((r) => {
            if (r.length) console.log('[push] sweep', JSON.stringify(r));
        }).catch((err) => {
            console.error('[push] sweep', err?.stack || err?.message || err);
        }));
        const { config, getToken } = pushDeps(env);
        const sendBatch = env.PUSH && typeof env.PUSH.sendJobs === 'function'
            ? (jobs) => env.PUSH.sendJobs(jobs)
            : (jobs) => sendJobs({ projectId: config.projectId, getToken }, jobs);
        const staffAlerts = createStaffTripAlerts({
            db: createD1PushDb(env.PUSH_DB),
            sendBatch,
            log: (...a) => console.log('[staff-trip]', ...a),
        });
        ctx.waitUntil(staffAlerts.sweep().then((r) => {
            if (r.length) console.log('[staff-trip] sweep', JSON.stringify(r));
        }).catch((err) => {
            console.error('[staff-trip] sweep', err?.stack || err?.message || err);
        }));
    },
};
