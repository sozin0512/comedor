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
        processTripAlert: (tripId) => {
            alerts = alerts || createTripAlertRuntime(env);
            // Sin esperar aquí: el VIP (18 s) lo avisa el cron del minuto siguiente.
            return alerts.processTrip(tripId, { allowWait: false });
        },
        loadPublicDataset: (name, ctx) => loadPublicDataset(env, name, ctx),
        processTripEvent: async (tripId, caller) => {
            events = events || createTripEventsRuntime(env);
            alerts = alerts || createTripAlertRuntime(env);
            // Pedido de tienda en rotación: el turno cambia cada 15 s; avisar ya al de turno
            // (el cron de cada minuto llega tarde). Después, los avisos a la otra parte.
            const alert = await alerts.processTrip(tripId, { allowWait: false }).catch(() => null);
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
        } catch (_) {
            return new Response(JSON.stringify({
                error: 'internal',
                message: 'No se pudo preparar el archivo.',
            }), {
                status: 500,
                headers: { 'Content-Type': 'application/json; charset=utf-8' },
            });
        }
    },

    /** Cada minuto: viajes pendientes recientes que todavía nadie avisó. */
    async scheduled(_event, env, ctx) {
        if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return;
        const alerts = createTripAlertRuntime(env);
        ctx.waitUntil(alerts.sweep().then((r) => {
            if (r.length) console.log('[trip-alert] sweep', JSON.stringify(r));
        }).catch((e) => console.warn('[trip-alert] sweep', e?.message || e)));
    },
};
