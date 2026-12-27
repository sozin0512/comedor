import { normalizeEmail, normalizePhoneKey } from './phone-normalize.js';
import { createMemoryRateLimiter } from './phone-auth-store.js';

const MAX_PER_IP = 20;
const MAX_PER_PHONE = 8;
const MAX_BODY = 4 * 1024;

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

function clientIp(request) {
    return String(
        request.headers.get('cf-connecting-ip')
        || request.headers.get('x-forwarded-for')
        || 'unknown'
    ).split(',')[0].trim() || 'unknown';
}

async function readBody(request) {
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

export function matchPhoneAuthRoute(path) {
    return path === '/v1/auth/resolve-phone' || path === '/v1/auth/sync-phone';
}

export function createPhoneAuthHttp({
    store,
    firebase,
    verifyIdToken,
    memoryHit = createMemoryRateLimiter(),
} = {}) {
    async function limited(ip, phoneKey) {
        const ipKey = `ip:${ip}`;
        const phKey = `ph:${phoneKey}`;
        try {
            if (store?.rateHit) {
                const ipOk = await store.rateHit(ipKey, MAX_PER_IP);
                const phOk = await store.rateHit(phKey, MAX_PER_PHONE);
                return ipOk && phOk;
            }
        } catch (_) { /* D1 de límite caído: usar memoria */ }
        return memoryHit(ipKey, MAX_PER_IP) && memoryHit(phKey, MAX_PER_PHONE);
    }

    async function resolvePhone(phoneKey) {
        let d1Failed = false;
        if (store?.getByPhone) {
            try {
                const hit = await store.getByPhone(phoneKey);
                if (hit?.email) return { found: true, email: hit.email, uid: hit.uid, source: 'd1' };
            } catch (_) {
                d1Failed = true;
            }
        } else {
            d1Failed = true;
        }

        if (store?.findVerificationByPhone) {
            try {
                const ver = await store.findVerificationByPhone(phoneKey);
                if (ver?.email) {
                    if (store.upsert) {
                        await store.upsert({
                            phoneKey, email: ver.email, uid: ver.uid, source: 'verifications',
                        }).catch(() => {});
                    }
                    return { found: true, email: ver.email, uid: ver.uid, source: 'verifications' };
                }
            } catch (_) { /* tabla ausente */ }
        }

        if (firebase?.resolve) {
            const fb = await firebase.resolve(phoneKey);
            if (fb?.found && fb.email) {
                if (store?.upsert) {
                    await store.upsert({
                        phoneKey, email: fb.email, uid: fb.uid, source: 'firebase',
                    }).catch(() => {});
                }
                return { found: true, email: fb.email, uid: fb.uid, source: 'firebase' };
            }
            if (fb?.incomplete || d1Failed) {
                const err = new Error('No se pudo verificar el teléfono en este momento.');
                err.status = 503;
                err.code = 'unavailable';
                throw err;
            }
            return { found: false };
        }

        if (d1Failed) {
            const err = new Error('No se pudo verificar el teléfono en este momento.');
            err.status = 503;
            err.code = 'unavailable';
            throw err;
        }
        return { found: false };
    }

    async function phoneBelongsToUser(uid, phoneKey, tokenEmail) {
        if (store?.findVerificationByUid) {
            const ver = await store.findVerificationByUid(uid);
            if (ver?.phoneKey && ver.phoneKey === phoneKey) return true;
        }
        if (firebase?.profilePhoneKey) {
            const profile = await firebase.profilePhoneKey(uid);
            if (profile.phoneKey && profile.phoneKey === phoneKey) return true;
            if (profile.phoneKey && profile.phoneKey !== phoneKey) return false;
        }
        if (firebase?.authPhoneKey) {
            const authPhone = await firebase.authPhoneKey(uid);
            if (authPhone.phoneKey && authPhone.phoneKey === phoneKey) return true;
            if (authPhone.email && tokenEmail && authPhone.email !== tokenEmail) return false;
        }
        if (store?.getByPhone) {
            const existing = await store.getByPhone(phoneKey).catch(() => null);
            if (existing?.uid && existing.uid === uid) return true;
        }
        return false;
    }

    return async function phoneAuthRequest(request, cors, path) {
        try {
            if (request.method !== 'POST') {
                return json(cors, 405, { ok: false, error: 'method', message: 'Método no permitido.' });
            }
            const body = await readBody(request);
            const phoneKey = normalizePhoneKey(body.phone);
            if (!phoneKey) {
                return json(cors, 400, { ok: false, error: 'bad-request', message: 'Teléfono no válido.' });
            }

            if (path === '/v1/auth/resolve-phone') {
                const ip = clientIp(request);
                if (!(await limited(ip, phoneKey))) {
                    return json(cors, 429, {
                        ok: false,
                        error: 'rate-limited',
                        message: 'Demasiados intentos. Espera unos minutos.',
                    });
                }
                const result = await resolvePhone(phoneKey);
                if (result.found) {
                    return json(cors, 200, { ok: true, found: true, email: result.email });
                }
                return json(cors, 200, { ok: true, found: false });
            }

            const token = bearer(request);
            if (!token) return json(cors, 401, { ok: false, error: 'unauthenticated', message: 'Inicia sesión.' });
            let actor;
            try {
                actor = await verifyIdToken(token);
            } catch (_) {
                actor = null;
            }
            if (!actor?.uid) {
                return json(cors, 401, { ok: false, error: 'unauthenticated', message: 'La sesión no es válida.' });
            }
            const email = normalizeEmail(actor.email || body.email);
            if (!email) {
                return json(cors, 400, { ok: false, error: 'bad-request', message: 'La cuenta no tiene correo.' });
            }
            const allowed = await phoneBelongsToUser(actor.uid, phoneKey, email);
            if (!allowed) {
                return json(cors, 403, {
                    ok: false,
                    error: 'permission-denied',
                    message: 'Ese teléfono no coincide con tu perfil.',
                });
            }
            if (!store?.upsert) {
                return json(cors, 503, { ok: false, error: 'unavailable', message: 'No se pudo guardar el teléfono.' });
            }
            const saved = await store.upsert({
                phoneKey, email, uid: actor.uid, source: 'sync',
            });
            return json(cors, 200, { ok: true, synced: saved === true });
        } catch (err) {
            const status = err.status || 500;
            return json(cors, status, {
                ok: false,
                error: err.code || (status === 503 ? 'unavailable' : 'internal'),
                message: err.message || 'No se pudo verificar el teléfono.',
            });
        }
    };
}
