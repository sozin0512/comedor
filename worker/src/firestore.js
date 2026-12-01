import { SignJWT, importPKCS8 } from 'jose';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

const cache = {
    email: '',
    key: null,
    token: '',
    expMs: 0,
};

export function resetGoogleTokenCache() {
    cache.email = '';
    cache.key = null;
    cache.token = '';
    cache.expMs = 0;
}

export function parseServiceAccount(raw) {
    let parsed;
    try {
        parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_) {
        throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON no es JSON válido.');
    }
    const privateKey = String(parsed?.private_key || '').replace(/\\n/g, '\n');
    const clientEmail = String(parsed?.client_email || '').trim();
    if (!clientEmail || !privateKey.includes('BEGIN')) {
        throw new Error('La cuenta de servicio necesita client_email y private_key.');
    }
    return {
        client_email: clientEmail,
        private_key: privateKey,
        project_id: String(parsed.project_id || '').trim(),
    };
}

/**
 * Access token de Google (scope datastore) firmado con la cuenta de servicio.
 * Se reutiliza en el isolate hasta un minuto antes de que venza.
 */
export async function getGoogleAccessToken(serviceAccount, fetchImpl = fetch) {
    const now = Date.now();
    if (cache.token && cache.email === serviceAccount.client_email && cache.expMs - 60_000 > now) {
        return cache.token;
    }
    if (!cache.key || cache.email !== serviceAccount.client_email) {
        cache.key = await importPKCS8(serviceAccount.private_key, 'RS256');
        cache.email = serviceAccount.client_email;
        cache.token = '';
    }
    const iat = Math.floor(now / 1000);
    const assertion = await new SignJWT({ scope: DATASTORE_SCOPE })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
        .setIssuer(serviceAccount.client_email)
        .setAudience(TOKEN_URL)
        .setIssuedAt(iat)
        .setExpirationTime(iat + 3600)
        .sign(cache.key);
    const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
    });
    const res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
    });
    if (!res.ok) throw new Error('No se pudo obtener el token de Google.');
    const json = await res.json();
    if (!json.access_token) throw new Error('Google no devolvió access_token.');
    cache.token = json.access_token;
    cache.expMs = now + (Number(json.expires_in) || 3600) * 1000;
    return cache.token;
}

function firestoreDocUrl(projectId, appId, uid) {
    const db = encodeURIComponent('(default)');
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${db}/documents/artifacts/${encodeURIComponent(appId)}/roles/${encodeURIComponent(uid)}`;
}

/**
 * artifacts/{appId}/roles/{uid}. null si no existe.
 * Lanza si Firestore responde otra cosa, para que el staff caiga al claim del token.
 */
export async function fetchRoleDoc(uid, { projectId, appId, accessToken, fetchImpl = fetch }) {
    const res = await fetchImpl(firestoreDocUrl(projectId, appId, uid), {
        headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`firestore ${res.status}`);
    const doc = await res.json();
    return { role: String(doc?.fields?.role?.stringValue || '') };
}

export function createRoleLookup({ projectId, appId, serviceAccountJson, fetchImpl = fetch }) {
    const account = () => parseServiceAccount(serviceAccountJson);
    return {
        async getRoleDoc(uid) {
            const token = await getGoogleAccessToken(account(), fetchImpl);
            return fetchRoleDoc(uid, { projectId, appId, accessToken: token, fetchImpl });
        },
    };
}

export { TOKEN_URL, DATASTORE_SCOPE, firestoreDocUrl };
