/**
 * Recuperación de contraseña y resolución teléfono → correo.
 * Sin Firebase: se puede probar en Node.
 */

const DEFAULT_WORKER = 'https://honduraite-storage.honduraite.workers.dev';

const DOMAIN_FIXES = {
    'gamil.com': 'gmail.com',
    'gmial.com': 'gmail.com',
    'gmai.com': 'gmail.com',
    'gmal.com': 'gmail.com',
    'gnail.com': 'gmail.com',
    'gmail.con': 'gmail.com',
    'gmail.co': 'gmail.com',
    'gmail.cm': 'gmail.com',
    'gmail.om': 'gmail.com',
    'gmail.comm': 'gmail.com',
    'gmail.cim': 'gmail.com',
    'gmail.vom': 'gmail.com',
    'gamil.con': 'gmail.com',
    'gmial.con': 'gmail.com',
    'hotmial.com': 'hotmail.com',
    'hotmal.com': 'hotmail.com',
    'hotmai.com': 'hotmail.com',
    'hotmil.com': 'hotmail.com',
    'hotmail.con': 'hotmail.com',
    'hotmail.co': 'hotmail.com',
    'hotmail.cm': 'hotmail.com',
    'outlok.com': 'outlook.com',
    'outllok.com': 'outlook.com',
    'outloo.com': 'outlook.com',
    'outlook.con': 'outlook.com',
    'outlook.co': 'outlook.com',
    'yaho.com': 'yahoo.com',
    'yahooo.com': 'yahoo.com',
    'yahu.com': 'yahoo.com',
    'yahoo.con': 'yahoo.com',
    'yahoo.co': 'yahoo.com',
    'iclud.com': 'icloud.com',
    'icloud.con': 'icloud.com',
    'icloud.co': 'icloud.com',
    'icoud.com': 'icloud.com',
};

const KNOWN_DOMAINS = ['gmail.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'icloud.com', 'live.com', 'hotmail.es', 'yahoo.es'];

export function isEmailLike(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function levenshtein(a, b) {
    const s = String(a || '');
    const t = String(b || '');
    const rows = s.length + 1;
    const cols = t.length + 1;
    const dp = Array.from({ length: rows }, () => new Array(cols).fill(0));
    for (let i = 0; i < rows; i += 1) dp[i][0] = i;
    for (let j = 0; j < cols; j += 1) dp[0][j] = j;
    for (let i = 1; i < rows; i += 1) {
        for (let j = 1; j < cols; j += 1) {
            const cost = s[i - 1] === t[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    return dp[s.length][t.length];
}

/** Si el dominio parece un typo, devuelve el correo corregido. Si no, null. */
export function suggestEmailCorrection(email) {
    const raw = String(email || '').trim();
    if (!isEmailLike(raw)) return null;
    const at = raw.lastIndexOf('@');
    const local = raw.slice(0, at);
    const domain = raw.slice(at + 1).toLowerCase();
    if (!local || !domain) return null;
    if (DOMAIN_FIXES[domain]) {
        const suggested = `${local}@${DOMAIN_FIXES[domain]}`;
        return suggested.toLowerCase() === raw.toLowerCase() ? null : suggested;
    }
    if (KNOWN_DOMAINS.includes(domain)) return null;
    let best = null;
    let bestDist = 3;
    for (const known of KNOWN_DOMAINS) {
        if (domain.slice(0, 2) !== known.slice(0, 2)) continue;
        const dist = levenshtein(domain, known);
        if (dist > 0 && dist < bestDist && dist <= 2 && Math.abs(domain.length - known.length) <= 2) {
            best = known;
            bestDist = dist;
        }
    }
    return best ? `${local}@${best}` : null;
}

export function passwordResetSuccessMessage(maskedEmail) {
    const who = String(maskedEmail || '').trim() || 'tu correo';
    return `Enlace enviado a ${who}. Revisa tu bandeja y también Spam / Correo no deseado.`;
}

export function phoneNotFoundMessage() {
    return 'No hay cuenta con ese teléfono. Prueba ingresando tu correo electrónico.';
}

export function phoneLookupUnavailableMessage() {
    return 'No se pudo verificar el teléfono en este momento. Prueba ingresando tu correo electrónico directamente.';
}

export function phoneRateLimitedMessage() {
    return 'Demasiados intentos con ese teléfono. Espera unos minutos o ingresa tu correo electrónico.';
}

export function resetRateLimitedMessage() {
    return 'Se alcanzó el límite de envíos para restablecer la contraseña. Espera un rato e intenta de nuevo.';
}

export function emailTypoMessage(typed, suggested) {
    return `Revisa el correo: escribiste ${typed}. ¿Quisiste decir ${suggested}?`;
}

export function classifyPasswordResetError(err) {
    const code = String(err?.code || '');
    const message = String(err?.message || '');
    if (message === 'PHONE_NOT_FOUND') return { kind: 'phone-not-found', text: phoneNotFoundMessage() };
    if (message === 'PHONE_LOOKUP_UNAVAILABLE' || err?.phoneLookup === 'unavailable') {
        return { kind: 'phone-unavailable', text: phoneLookupUnavailableMessage() };
    }
    if (message === 'PHONE_LOOKUP_RATE_LIMITED' || err?.phoneLookup === 'rate-limited') {
        return { kind: 'phone-rate-limited', text: phoneRateLimitedMessage() };
    }
    if (message === 'EMAIL_TYPO') {
        return { kind: 'email-typo', text: emailTypoMessage(err.typed || '', err.suggestion || '') };
    }
    if (
        code === 'auth/too-many-requests'
        || /RESET_PASSWORD_EXCEED_LIMIT/i.test(message)
        || /too-many-requests/i.test(message)
    ) {
        return { kind: 'reset-limit', text: resetRateLimitedMessage() };
    }
    return null;
}

export function workerBaseUrl(config) {
    const raw = config?.storageServiceUrl || (typeof window !== 'undefined' ? window.APP_CONFIG?.storageServiceUrl : '') || DEFAULT_WORKER;
    return String(raw || DEFAULT_WORKER).replace(/\/$/, '');
}

function fetchSignal(ms) {
    try {
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
            return AbortSignal.timeout(ms);
        }
    } catch (_) {}
    return undefined;
}

/**
 * Consulta el Worker. Distingue encontrado, no encontrado y error de servicio.
 * @returns {Promise<{ status: 'found', email: string } | { status: 'not_found' } | { status: 'unavailable' } | { status: 'rate_limited' } | { status: 'invalid' }>}
 */
export async function resolvePhoneEmailViaWorker(phone, {
    fetchImpl = fetch,
    workerUrl,
    timeoutMs = 8000,
    config,
} = {}) {
    const key = String(phone || '').trim();
    if (!key) return { status: 'invalid' };
    const base = String(workerUrl || workerBaseUrl(config)).replace(/\/$/, '');
    try {
        const res = await fetchImpl(`${base}/v1/auth/resolve-phone`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: key }),
            signal: fetchSignal(timeoutMs),
        });
        if (res.status === 429) return { status: 'rate_limited' };
        if (res.status === 400) return { status: 'invalid' };
        if (res.status === 404) return { status: 'unavailable', reason: 'not-deployed' };
        if (!res.ok) return { status: 'unavailable', reason: `http-${res.status}` };
        const data = await res.json().catch(() => null);
        if (!data || data.ok !== true) return { status: 'unavailable', reason: 'bad-json' };
        if (data.found === true && data.email) {
            return { status: 'found', email: String(data.email).trim().toLowerCase() };
        }
        if (data.found === false) return { status: 'not_found' };
        return { status: 'unavailable', reason: 'unexpected' };
    } catch (_) {
        return { status: 'unavailable', reason: 'network' };
    }
}

export async function syncPhoneIndexToWorker(phone, {
    fetchImpl = fetch,
    workerUrl,
    getIdToken,
    timeoutMs = 8000,
    config,
} = {}) {
    const key = String(phone || '').trim();
    if (!key || typeof getIdToken !== 'function') return false;
    try {
        const token = await getIdToken();
        if (!token) return false;
        const base = String(workerUrl || workerBaseUrl(config)).replace(/\/$/, '');
        const res = await fetchImpl(`${base}/v1/auth/sync-phone`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ phone: key }),
            signal: fetchSignal(timeoutMs),
        });
        return res.ok;
    } catch (_) {
        return false;
    }
}

export function phoneLookupError(status) {
    const err = new Error(status === 'rate_limited' ? 'PHONE_LOOKUP_RATE_LIMITED' : 'PHONE_LOOKUP_UNAVAILABLE');
    err.phoneLookup = status === 'rate_limited' ? 'rate-limited' : 'unavailable';
    return err;
}
