import { resolveVerificationStaff } from './verification-access.js';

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

export function matchVerificationRoute(path) {
    if (path === '/v1/verifications') return { id: '', action: '' };
    const match = /^\/v1\/verifications\/([^/]+)(?:\/(decision))?$/.exec(String(path || ''));
    if (!match) return null;
    return { id: match[1], action: match[2] || '' };
}

async function actorOf(request, verifyIdToken, db) {
    const token = bearer(request);
    if (!token) {
        const err = new Error('Inicia sesión.');
        err.status = 401;
        err.code = 'unauthenticated';
        throw err;
    }
    let decoded;
    try {
        decoded = await verifyIdToken(token);
    } catch (_) {
        const err = new Error('La sesión no es válida.');
        err.status = 401;
        err.code = 'unauthenticated';
        throw err;
    }
    if (!decoded?.uid) {
        const err = new Error('La sesión no es válida.');
        err.status = 401;
        err.code = 'unauthenticated';
        throw err;
    }
    const access = await resolveVerificationStaff(db, decoded);
    return { ...decoded, staff: access.staff, staffRole: access.role };
}

export function createVerificationHttp({ store, db, verifyIdToken }) {
    return async function verificationRequest(request, cors, path) {
        const route = matchVerificationRoute(path);
        if (!route) return json(cors, 404, { error: 'not-found', message: 'No existe.' });
        try {
            const actor = await actorOf(request, verifyIdToken, db);
            if (request.method === 'POST' && !route.id) {
                const body = await request.json().catch(() => ({}));
                const record = await store.submit(actor, body.record || body);
                return json(cors, 200, { ok: true, record });
            }
            if (request.method === 'GET' && route.id === 'me') {
                const record = await store.get(actor.uid);
                if (!record) return json(cors, 404, { error: 'not-found', message: 'Aún no hay verificación.' });
                return json(cors, 200, { ok: true, record });
            }
            if (request.method === 'GET' && !route.id) {
                if (!actor.staff) return json(cors, 403, { error: 'permission-denied', message: 'Solo supervisión.' });
                const bucket = new URL(request.url).searchParams.get('bucket') || 'pending';
                const records = await store.list(bucket);
                return json(cors, 200, { ok: true, records });
            }
            if (request.method === 'POST' && route.action === 'decision') {
                const body = await request.json().catch(() => ({}));
                const record = await store.decide(actor, route.id, body.status, body.note || '');
                return json(cors, 200, { ok: true, record });
            }
            return json(cors, 405, { error: 'method', message: 'Método no permitido.' });
        } catch (err) {
            return json(cors, err.status || 500, {
                error: err.code || 'internal',
                message: err.message || 'No se pudo guardar la verificación.',
            });
        }
    };
}
