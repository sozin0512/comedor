import { createRemoteJWKSet, jwtVerify } from 'jose';

export const FIREBASE_PROJECT_ID = 'comedor-86278';
export const FIREBASE_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const jwksByUrl = new Map();

/** JWKS de Google, una vez por isolate. createRemoteJWKSet guarda las claves. */
export function firebaseJwks(url = FIREBASE_JWKS_URL) {
    let set = jwksByUrl.get(url);
    if (!set) {
        set = createRemoteJWKSet(new URL(url), {
            cacheMaxAge: 10 * 60 * 1000,
            cooldownDuration: 30_000,
        });
        jwksByUrl.set(url, set);
    }
    return set;
}

export function resetFirebaseJwksCache() {
    jwksByUrl.clear();
}

/**
 * Verifica un ID token de Firebase Auth.
 * iss https://securetoken.google.com/<projectId>
 * aud <projectId>
 * exp, iat (jwtVerify) y sub no vacío. auth_time tiene que estar en el pasado.
 * @returns {Promise<{ uid: string, email: string, role: string }>}
 */
export async function verifyFirebaseIdToken(token, {
    projectId = FIREBASE_PROJECT_ID,
    jwks = firebaseJwks(),
    clockTolerance = 5,
} = {}) {
    const issuer = `https://securetoken.google.com/${projectId}`;
    const { payload } = await jwtVerify(token, jwks, {
        issuer,
        audience: projectId,
        algorithms: ['RS256'],
        clockTolerance,
    });
    const sub = typeof payload.sub === 'string' ? payload.sub : '';
    if (!sub || sub.length > 128) {
        const err = new Error('sub');
        err.code = 'invalid-token';
        throw err;
    }
    if (payload.user_id != null && payload.user_id !== sub) {
        const err = new Error('user_id');
        err.code = 'invalid-token';
        throw err;
    }
    const now = Math.floor(Date.now() / 1000);
    const authTime = Number(payload.auth_time);
    if (!Number.isFinite(authTime) || authTime > now + clockTolerance) {
        const err = new Error('auth_time');
        err.code = 'invalid-token';
        throw err;
    }
    const iat = Number(payload.iat);
    if (!Number.isFinite(iat) || iat > now + clockTolerance) {
        const err = new Error('iat');
        err.code = 'invalid-token';
        throw err;
    }
    return {
        uid: sub,
        email: typeof payload.email === 'string' ? payload.email : '',
        role: typeof payload.role === 'string' ? payload.role : '',
    };
}
