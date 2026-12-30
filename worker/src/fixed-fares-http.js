import { resolveVerificationStaff } from './verification-access.js';

const CACHE_S = 30;

function bearer(request) {
    const header = request.headers.get('authorization') || '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    return match ? match[1] : '';
}

function json(cors, status, body, cacheControl) {
    const headers = new Headers(cors);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    headers.set('Cache-Control', cacheControl || 'no-store');
    return new Response(JSON.stringify(body), { status, headers });
}

export function matchFixedFaresRoute(path) {
    return path === '/v1/settings/fixed-fares';
}

async function adminActor(request, verifyIdToken, db) {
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

export function createFixedFaresHttp({ store, db, verifyIdToken }) {
    return async function settingsRequest(request, cors, path) {
        if (!matchFixedFaresRoute(path)) {
            return json(cors, 404, { error: 'not-found', message: 'No existe.' });
        }
        try {
            if (request.method === 'GET') {
                const record = await store.get();
                return json(cors, 200, { ok: true, ...record }, `public, max-age=${CACHE_S}`);
            }
            if (request.method === 'POST') {
                const actor = await adminActor(request, verifyIdToken, db);
                // El panel de tarifas solo lo guarda el admin (isAdminUser). Un supervisor no entra.
                if (actor.staffRole !== 'admin') {
                    return json(cors, 403, { error: 'permission-denied', message: 'Solo el administrador guarda tarifas.' });
                }
                const body = await request.json().catch(() => ({}));
                const raw = body.fixedFares && typeof body.fixedFares === 'object' ? body.fixedFares : body;
                const record = await store.save(raw, actor);
                return json(cors, 200, { ok: true, ...record });
            }
            return json(cors, 405, { error: 'method', message: 'Método no permitido.' });
        } catch (err) {
            return json(cors, err.status || 500, {
                error: err.code || 'internal',
                message: err.message || 'No se pudieron leer las tarifas.',
            });
        }
    };
}
