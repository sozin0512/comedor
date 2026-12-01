'use strict';

const { authorize, storedValue, publicObjectUrl } = require('./permissions');
const { resolveAccess, actorFrom } = require('./staff');

const MAX_BODY = 32 * 1024;

function applyCors(req, res, origins) {
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
}

function send(res, status, body) {
    const payload = body == null ? '' : JSON.stringify(body);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(payload);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) {
                reject(Object.assign(new Error('Cuerpo demasiado grande.'), { status: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (!text) return resolve({});
            try {
                resolve(JSON.parse(text));
            } catch (_) {
                reject(Object.assign(new Error('JSON inválido.'), { status: 400 }));
            }
        });
        req.on('error', reject);
    });
}

function bearer(req) {
    const header = String(req.headers.authorization || '');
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

function extractRef(ref, config) {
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

/**
 * @param {{
 *   config: object,
 *   verifyIdToken: (token: string) => Promise<object | null>,
 *   getRoleDoc: (uid: string) => Promise<object | null>,
 *   presignUpload: Function,
 *   presignRead: Function,
 *   deleteObject: Function,
 * }} deps
 */
function createHandler(deps) {
    const { config } = deps;

    async function who(req) {
        const token = bearer(req);
        if (!token) return { decoded: null, actor: actorFrom(null, null), tokenError: false };
        let decoded = null;
        try {
            decoded = await deps.verifyIdToken(token);
        } catch (_) {
            decoded = null;
        }
        if (!decoded?.uid) return { decoded: null, actor: actorFrom(null, null), tokenError: true };
        const access = await resolveAccess(decoded, deps.getRoleDoc);
        return { decoded, actor: actorFrom(decoded, access), access, tokenError: false };
    }

    return async function handler(req, res) {
        applyCors(req, res, config.origins);
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const path = url.pathname.replace(/\/$/, '') || '/';

        if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
        }
        if (req.method === 'GET' && path === '/health') {
            send(res, 200, { ok: true });
            return;
        }
        if (req.method !== 'POST') {
            send(res, 404, { error: 'not-found', message: 'No existe.' });
            return;
        }

        let body;
        try {
            body = await readBody(req);
        } catch (err) {
            send(res, err.status || 400, { error: 'bad-request', message: err.message || 'Solicitud inválida.' });
            return;
        }

        try {
            if (path === '/v1/presign/upload') {
                await handleUpload(req, res, body);
                return;
            }
            if (path === '/v1/presign/read') {
                await handleRead(req, res, body);
                return;
            }
            if (path === '/v1/objects/delete') {
                await handleDelete(req, res, body);
                return;
            }
            send(res, 404, { error: 'not-found', message: 'No existe.' });
        } catch (err) {
            send(res, 500, { error: 'internal', message: 'No se pudo preparar el archivo.' });
        }
    };

    async function handleUpload(req, res, body) {
        const auth = await who(req);
        if (auth.tokenError || !auth.actor.signedIn) {
            send(res, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
            return;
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
        if (!decision.ok) {
            send(res, decision.status, { error: decision.code, message: decision.message });
            return;
        }
        if (decision.bucketKind === 'public' && !config.publicUrl) {
            send(res, 500, { error: 'config', message: 'Falta R2_PUBLIC_URL.' });
            return;
        }
        const signed = await deps.presignUpload({
            bucket: bucketName(config, decision),
            key: decision.key,
            contentType: contentType || undefined,
            contentLength: body.contentLength,
            expiresIn: config.uploadExpires,
        });
        const stored = storedValue(decision, config.publicUrl);
        send(res, 200, {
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

    async function handleRead(req, res, body) {
        const header = String(req.headers.authorization || '');
        if (header && !bearer(req)) {
            send(res, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
            return;
        }
        const auth = await who(req);
        if (auth.tokenError) {
            send(res, 401, { error: 'unauthenticated', message: 'La sesión no es válida.' });
            return;
        }
        const extracted = extractRef(body.ref || body.path || body.key, config);
        if (extracted.error) {
            send(res, 400, { error: 'bad-request', message: extracted.error });
            return;
        }
        if (extracted.passthrough) {
            send(res, 200, { url: extracted.passthrough, kind: extracted.kind, stored: extracted.passthrough });
            return;
        }
        const decision = authorize({
            action: 'read',
            path: extracted.key,
            actor: auth.actor,
            appId: config.appId,
        });
        if (!decision.ok) {
            send(res, decision.status, { error: decision.code, message: decision.message });
            return;
        }
        if (decision.bucketKind === 'public') {
            const url = publicObjectUrl(config.publicUrl, decision.key);
            send(res, 200, { url, kind: 'public', stored: url, key: decision.key, visibility: decision.visibility });
            return;
        }
        const signed = await deps.presignRead({
            bucket: bucketName(config, decision),
            key: decision.key,
            expiresIn: config.readExpires,
        });
        send(res, 200, {
            url: signed.url,
            kind: 'signed',
            stored: `r2://${decision.key}`,
            key: decision.key,
            visibility: decision.visibility,
            expiresIn: config.readExpires,
        });
    }

    async function handleDelete(req, res, body) {
        const auth = await who(req);
        if (auth.tokenError || !auth.actor.signedIn) {
            send(res, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
            return;
        }
        const extracted = extractRef(body.path || body.ref || body.key, config);
        if (extracted.error || !extracted.key) {
            send(res, 400, { error: 'bad-request', message: extracted.error || 'Indica la ruta del archivo.' });
            return;
        }
        const decision = authorize({
            action: 'delete',
            path: extracted.key,
            actor: auth.actor,
            appId: config.appId,
        });
        if (!decision.ok) {
            send(res, decision.status, { error: decision.code, message: decision.message });
            return;
        }
        await deps.deleteObject({ bucket: bucketName(config, decision), key: decision.key });
        send(res, 200, { ok: true, key: decision.key });
    }
}

module.exports = { createHandler, isFirebaseStorageUrl, extractRef };
