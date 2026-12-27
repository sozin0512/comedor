import { SignJWT, importPKCS8 } from 'jose';
import { parseServiceAccount, TOKEN_URL } from './firestore.js';

/**
 * Token de Google con varios permisos (Firestore + FCM) para los avisos.
 * Caché propio: no toca el token que usan los archivos (firestore.js).
 */
export const PUSH_SCOPES = [
    'https://www.googleapis.com/auth/datastore',
    'https://www.googleapis.com/auth/firebase.messaging',
].join(' ');

/** Firestore + Identity Toolkit: índice de teléfonos y búsqueda por número en Auth. */
export const AUTH_LOOKUP_SCOPES = [
    'https://www.googleapis.com/auth/datastore',
    'https://www.googleapis.com/auth/identitytoolkit',
].join(' ');

const cache = new Map();
let keyCache = { email: '', key: null };

export function resetScopedTokenCache() {
    cache.clear();
    keyCache = { email: '', key: null };
}

export async function getScopedAccessToken(serviceAccountJson, scopes = PUSH_SCOPES, fetchImpl = fetch) {
    const sa = parseServiceAccount(serviceAccountJson);
    const cacheKey = `${sa.client_email}|${scopes}`;
    const now = Date.now();
    const hit = cache.get(cacheKey);
    if (hit && hit.expMs - 60_000 > now) return hit.token;
    if (!keyCache.key || keyCache.email !== sa.client_email) {
        keyCache = { email: sa.client_email, key: await importPKCS8(sa.private_key, 'RS256') };
    }
    const iat = Math.floor(now / 1000);
    const assertion = await new SignJWT({ scope: scopes })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
        .setIssuer(sa.client_email)
        .setAudience(TOKEN_URL)
        .setIssuedAt(iat)
        .setExpirationTime(iat + 3600)
        .sign(keyCache.key);
    const res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    if (!res.ok) throw new Error(`google token ${res.status}`);
    const json = await res.json();
    if (!json.access_token) throw new Error('Google no devolvió access_token.');
    cache.set(cacheKey, { token: json.access_token, expMs: now + (Number(json.expires_in) || 3600) * 1000 });
    return json.access_token;
}
