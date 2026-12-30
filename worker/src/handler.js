import { authorize, storedValue, publicObjectUrl } from './permissions.js';
import { resolveAccess, actorFrom } from './staff.js';
import { matchTripRoute } from './trip-http.js';
import { matchVerificationRoute } from './verification-http.js';
import { handleResolveMapLink } from './resolve-map-link.js';
import { matchPhoneAuthRoute } from './phone-auth-http.js';
import { matchFixedFaresRoute } from './fixed-fares-http.js';

const MAX_BODY = 32 * 1024;

function applyCors(headers, origin, origins) {
    if (origin && origins.includes(origin)) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Vary', 'Origin');
    }
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    headers.set('Access-Control-Max-Age', '86400');
}

function json(cors, status, body) {
    const headers = new Headers(cors);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    return new Response(body == null ? '' : JSON.stringify(body), { status, headers });
}

function bearer(request) {
    const header = request.headers.get('authorization') || '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    return match ? match[1] : '';
}

function isFirebaseStorageUrl(value) {
    try {
        const host = new URL(value).hostname.toLowerCase();
        return host === 'firebasestorage.googleapis.com'
            || host.endsWith('.firebasestorage.app')
            || host === 'storage.googleapis.com';
    } catch (_) {
        return false;
    }
}

function decodeKeyPath(pathname) {
    return String(pathname || '').replace(/^\/+/, '').split('/').map((seg) => {
        try { return decodeURIComponent(seg); } catch (_) { return seg; }
    }).join('/');
}

export function extractRef(ref, config) {
    const raw = String(ref || '').trim();
    if (!raw) return { error: 'Falta la referencia del archivo.' };
    if (raw.startsWith('gs://')) return { passthrough: raw, kind: 'firebase' };
    if (/[?&]X-Amz-Signature=/i.test(raw)) return { passthrough: raw, kind: 'signed-url' };
    if (isFirebaseStorageUrl(raw)) return { passthrough: raw, kind: 'firebase' };
    if (raw.startsWith('r2://')) return { key: raw.slice('r2://'.length) };
    if (raw.startsWith('r2:')) return { key: raw.slice(3) };
    if (raw.startsWith('artifacts/')) return { key: raw.split('?')[0] };
    const base = String(config.publicUrl || '').replace(/\/$/, '');
    if (base && (raw === base || raw.startsWith(`${base}/`))) {
        return { key: decodeKeyPath(raw.slice(base.length)) };
    }
    try {
        const url = new URL(raw);
        if (url.hostname.toLowerCase().endsWith('.r2.dev')) {
            return { key: decodeKeyPath(url.pathname) };
        }
    } catch (_) {}
    return { error: 'Referencia no reconocida.' };
}

function bucketName(config, decision) {
    return decision.bucketKind === 'public' ? config.publicBucket : config.bucket;
}

async function readJson(request) {
    const text = await request.text();
    if (text.length > MAX_BODY) {
        const err = new Error('Cuerpo demasiado grande.');
        err.status = 413;
        throw err;
    }
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch (_) {
        const err = new Error('JSON inválido.');
        err.status = 400;
        throw err;
    }
}

/**
 * Mismas rutas y el mismo JSON que el servicio anterior.
 * verifyIdToken, getRoleDoc, presignUpload, presignRead y deleteObject se inyectan
 * para poder probar sin credenciales.
 */
export function createHandler(deps) {
    const { config } = deps;

    async function who(request, { skipRole = false } = {}) {
        const token = bearer(request);
        if (!token) return { decoded: null, actor: actorFrom(null, null), tokenError: false };
        let decoded = null;
        try {
            decoded = await deps.verifyIdToken(token);
        } catch (_) {
            decoded = null;
        }
        if (!decoded?.uid) return { decoded: null, actor: actorFrom(null, null), tokenError: true };
        // Los avisos no leen Firestore: el ID token se verifica con las claves públicas de Google.
        if (skipRole) {
            return { decoded, actor: actorFrom(decoded, { staff: false, admin: false }), tokenError: false };
        }
        const access = await resolveAccess(decoded, deps.getRoleDoc);
        return { decoded, actor: actorFrom(decoded, access), access, tokenError: false };
    }

    return async function handler(request, ctx) {
        const cors = new Headers();
        applyCors(cors, request.headers.get('origin'), config.origins);
        const url = new URL(request.url);
        const path = url.pathname.replace(/\/$/, '') || '/';

        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
        if (request.method === 'GET' && path === '/health') return json(cors, 200, { ok: true });
        if (request.method === 'GET' && path === '/v1/drivers/nearby' && deps.listOnlineDrivers) {
            return handleNearbyDrivers(request, cors);
        }
        if (request.method === 'GET' && path === '/v1/supply' && deps.rideSupply) {
            return handleRideSupply(request, cors, url);
        }
        if (request.method === 'GET' && path === '/v1/resolve-map-link') {
            return handleResolveMapLink(request, cors, json, { fetchImpl: deps.fetchImpl || fetch });
        }
        // Viaje en D1. notify-new y notify-event siguen abajo (no coinciden con esta ruta).
        if (deps.tripRequest && matchTripRoute(path)) {
            return deps.tripRequest(request, cors, path);
        }
        if (deps.balanceRequest && path.startsWith('/v1/balances')) {
            return deps.balanceRequest(request, cors, path);
        }
        if (deps.verificationRequest && matchVerificationRoute(path)) {
            return deps.verificationRequest(request, cors, path);
        }
        if (deps.phoneAuthRequest && matchPhoneAuthRoute(path)) {
            return deps.phoneAuthRequest(request, cors, path);
        }
        if (deps.settingsRequest && matchFixedFaresRoute(path)) {
            return deps.settingsRequest(request, cors, path);
        }
        if (request.method !== 'POST') return json(cors, 404, { error: 'not-found', message: 'No existe.' });

        let body;
        try {
            body = await readJson(request);
        } catch (err) {
            return json(cors, err.status || 400, { error: 'bad-request', message: err.message || 'Solicitud inválida.' });
        }

        try {
            if (path === '/v1/presign/upload') return await handleUpload(request, cors, body);
            if (path === '/v1/presign/read') return await handleRead(request, cors, body);
            if (path === '/v1/objects/delete') return await handleDelete(request, cors, body);
            if (path === '/v1/push/register' && deps.registerPushDevice) return await handlePushRegister(request, cors, body);
            if (path === '/v1/push/status' && deps.updatePushStatus) return await handlePushStatus(request, cors, body);
            if (path === '/v1/trips/notify-new' && deps.processTripAlert) return await handleTripNotify(request, cors, body, ctx);
            if (path === '/v1/orders/notify-new' && deps.processOrderAlert) return await handleOrderNotify(request, cors, body, ctx);
            if (path === '/v1/trips/notify-event' && deps.processTripEvent) return await handleTripEvent(request, cors, body, ctx);
            if (path === '/v1/public/dataset' && deps.loadPublicDataset) return await handlePublicDataset(request, cors, body, ctx);
            return json(cors, 404, { error: 'not-found', message: 'No existe.' });
        } catch (err) {
            console.error('[worker] handler', path, err?.stack || err?.message || err);
            return json(cors, 500, { error: 'internal', message: 'No se pudo preparar el archivo.' });
        }
    };

    async function handleNearbyDrivers(request, cors) {
        const token = bearer(request);
        if (!token) return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        try {
            await deps.verifyIdToken(token);
        } catch (_) {
            return json(cors, 401, { error: 'unauthenticated', message: 'La sesión no es válida.' });
        }
        const drivers = await deps.listOnlineDrivers();
        return json(cors, 200, { ok: true, drivers });
    }

    async function handleRideSupply(request, cors, url) {
        const token = bearer(request);
        if (!token) return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        try {
            await deps.verifyIdToken(token);
        } catch (_) {
            return json(cors, 401, { error: 'unauthenticated', message: 'La sesión no es válida.' });
        }
        const zoneId = String(url.searchParams.get('zoneId') || '').trim();
        if (!zoneId) return json(cors, 400, { error: 'bad-request', message: 'Falta la ciudad.' });
        const supply = await deps.rideSupply(zoneId);
        return json(cors, 200, { ok: true, ...supply });
    }

    async function handleUpload(request, cors, body) {
        const auth = await who(request);
        if (auth.tokenError || !auth.actor.signedIn) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        const contentType = body.contentType == null ? '' : String(body.contentType);
        const decision = authorize({
            action: 'write',
            path: body.path,
            actor: auth.actor,
            contentType,
            contentLength: body.contentLength,
            appId: config.appId,
        });
        if (!decision.ok) return json(cors, decision.status, { error: decision.code, message: decision.message });
        if (decision.bucketKind === 'public' && !config.publicUrl) {
            return json(cors, 500, { error: 'config', message: 'Falta R2_PUBLIC_URL.' });
        }
        const signed = await deps.presignUpload({
            bucket: bucketName(config, decision),
            key: decision.key,
            contentType: contentType || undefined,
            contentLength: body.contentLength,
            expiresIn: config.uploadExpires,
        });
        const stored = storedValue(decision, config.publicUrl);
        return json(cors, 200, {
            method: 'PUT',
            uploadUrl: signed.uploadUrl,
            headers: signed.headers || {},
            key: decision.key,
            bucket: bucketName(config, decision),
            visibility: decision.visibility,
            stored,
            expiresIn: config.uploadExpires,
        });
    }

    async function handleRead(request, cors, body) {
        const header = request.headers.get('authorization') || '';
        if (header && !bearer(request)) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        const auth = await who(request);
        if (auth.tokenError) return json(cors, 401, { error: 'unauthenticated', message: 'La sesión no es válida.' });
        const extracted = extractRef(body.ref || body.path || body.key, config);
        if (extracted.error) return json(cors, 400, { error: 'bad-request', message: extracted.error });
        if (extracted.passthrough) {
            return json(cors, 200, { url: extracted.passthrough, kind: extracted.kind, stored: extracted.passthrough });
        }
        const decision = authorize({
            action: 'read',
            path: extracted.key,
            actor: auth.actor,
            appId: config.appId,
        });
        if (!decision.ok) return json(cors, decision.status, { error: decision.code, message: decision.message });
        if (decision.bucketKind === 'public') {
            const publicUrl = publicObjectUrl(config.publicUrl, decision.key);
            return json(cors, 200, {
                url: publicUrl,
                kind: 'public',
                stored: publicUrl,
                key: decision.key,
                visibility: decision.visibility,
            });
        }
        const signed = await deps.presignRead({
            bucket: bucketName(config, decision),
            key: decision.key,
            expiresIn: config.readExpires,
        });
        return json(cors, 200, {
            url: signed.url,
            kind: 'signed',
            stored: `r2://${decision.key}`,
            key: decision.key,
            visibility: decision.visibility,
            expiresIn: config.readExpires,
        });
    }

    /**
     * La app avisa «creé este viaje»: el aviso a conductores sale enseguida en
     * segundo plano (el cron lo cubre si esto falla). Solo usuarios con sesión.
     */
    async function handlePushRegister(request, cors, body) {
        const auth = await who(request, { skipRole: true });
        if (auth.tokenError || !auth.actor.signedIn) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        try {
            await deps.registerPushDevice(auth.actor.uid, body);
        } catch (err) {
            console.error('[push] register', auth.actor.uid, err?.message || err);
            return json(cors, err.status || 500, { error: 'push-register', message: err.message || 'No se guardó el teléfono.' });
        }
        return json(cors, 200, { ok: true });
    }

    async function handlePushStatus(request, cors, body) {
        const auth = await who(request, { skipRole: true });
        if (auth.tokenError || !auth.actor.signedIn) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        try {
            const updated = await deps.updatePushStatus(auth.actor.uid, body);
            return json(cors, 200, { ok: true, updated });
        } catch (err) {
            console.error('[push] status', auth.actor.uid, err?.message || err);
            return json(cors, 500, { error: 'push-status', message: err.message || 'No se actualizó el estado.' });
        }
    }

    async function handleTripNotify(request, cors, body, ctx) {
        const auth = await who(request, { skipRole: true });
        if (auth.tokenError || !auth.actor.signedIn) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        const tripId = String(body.tripId || body.trip?.id || '').trim();
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(tripId)) {
            return json(cors, 400, { error: 'bad-request', message: 'Falta el viaje.' });
        }
        if (!body.trip || typeof body.trip !== 'object') {
            return json(cors, 400, { error: 'bad-request', message: 'Falta el viaje en el cuerpo.' });
        }
        const work = Promise.resolve().then(() => deps.processTripAlert(tripId, body.trip)).catch((err) => {
            console.error('[trip-alert] notify-new', tripId, err?.stack || err?.message || err);
            return { error: String(err?.message || err) };
        });
        if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(work);
            return json(cors, 202, { ok: true, queued: true });
        }
        const result = await work;
        if (result?.error) return json(cors, 502, { error: 'push-failed', message: result.error });
        return json(cors, 200, { ok: true, result });
    }

    async function handleOrderNotify(request, cors, body, ctx) {
        const auth = await who(request, { skipRole: true });
        if (auth.tokenError || !auth.actor.signedIn) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        const orderId = String(body.orderId || body.order?.id || '').trim();
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(orderId)) {
            return json(cors, 400, { error: 'bad-request', message: 'Falta el pedido.' });
        }
        if (!body.order || typeof body.order !== 'object' || !body.order.ownerId) {
            return json(cors, 400, { error: 'bad-request', message: 'Falta el pedido en el cuerpo.' });
        }
        const work = Promise.resolve().then(() => deps.processOrderAlert(orderId, body.order)).catch((err) => {
            console.error('[order-alert] notify-new', orderId, err?.stack || err?.message || err);
            return { error: String(err?.message || err) };
        });
        if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(work);
            return json(cors, 202, { ok: true, queued: true });
        }
        const result = await work;
        if (result?.error) return json(cors, 502, { error: 'push-failed', message: result.error });
        return json(cors, 200, { ok: true, result });
    }

    /**
     * La app avisa «cambié este viaje» (aceptó, ofertó, llegó, chat…). El Worker
     * compara con lo último que avisó y manda solo lo nuevo, a la otra parte.
     */
    async function handleTripEvent(request, cors, body, ctx) {
        const auth = await who(request);
        if (auth.tokenError || !auth.actor.signedIn) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        const tripId = String(body.tripId || '').trim();
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(tripId)) {
            return json(cors, 400, { error: 'bad-request', message: 'Falta el viaje.' });
        }
        const caller = { uid: auth.actor.uid, staff: auth.actor.staff === true || auth.actor.admin === true };
        const work = Promise.resolve().then(() => deps.processTripEvent(tripId, caller)).catch((err) => {
            console.error('[trip-event] notify-event', tripId, err?.stack || err?.message || err);
            return { error: String(err?.message || err) };
        });
        if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(work);
            return json(cors, 202, { ok: true, queued: true });
        }
        const result = await work;
        return json(cors, 200, { ok: true, result });
    }

    /**
     * Listas que todos leen igual (p. ej. conductores registrados), con caché en
     * Cloudflare: así muchos teléfonos cuestan pocas lecturas de Firestore.
     */
    async function handlePublicDataset(request, cors, body, ctx) {
        const auth = await who(request);
        if (auth.tokenError || !auth.actor.signedIn) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        const name = String(body.name || '');
        const result = await deps.loadPublicDataset(name, ctx);
        if (!result) return json(cors, 404, { error: 'not-found', message: 'No existe.' });
        return json(cors, 200, result);
    }

    async function handleDelete(request, cors, body) {
        const auth = await who(request);
        if (auth.tokenError || !auth.actor.signedIn) {
            return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
        }
        const extracted = extractRef(body.path || body.ref || body.key, config);
        if (extracted.error || !extracted.key) {
            return json(cors, 400, { error: 'bad-request', message: extracted.error || 'Indica la ruta del archivo.' });
        }
        const decision = authorize({
            action: 'delete',
            path: extracted.key,
            actor: auth.actor,
            appId: config.appId,
        });
        if (!decision.ok) return json(cors, decision.status, { error: decision.code, message: decision.message });
        await deps.deleteObject({ bucket: bucketName(config, decision), key: decision.key });
        return json(cors, 200, { ok: true, key: decision.key });
    }
}
