/**
 * Saldos de comisión en Cloudflare. Si el Worker no responde, la pantalla
 * sigue con lo que ya tenía y no inventa un saldo.
 */
import { APP_CONFIG } from './config.js';

async function token() {
    const user = window.currentUser || window.firebaseAuth?.currentUser;
    if (!user?.getIdToken) throw new Error('Inicia sesión.');
    return user.getIdToken();
}

async function call(path, { method = 'GET', body } = {}) {
    const base = String(APP_CONFIG.storageServiceUrl || '').replace(/\/$/, '');
    const res = await fetch(`${base}${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${await token()}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.message || 'No se pudo leer el saldo.');
        err.status = res.status;
        throw err;
    }
    return data;
}

export function fetchMyBalance() {
    return call('/v1/balances/me');
}

export function fetchStaffBalances() {
    return call('/v1/balances');
}

export function fetchStaffDriverBalance(driverId) {
    return call(`/v1/balances/${encodeURIComponent(driverId)}`);
}

export function recordBalancePayment(driverId, { amount, note, refId }) {
    return call(`/v1/balances/${encodeURIComponent(driverId)}/payment`, {
        method: 'POST',
        body: { amount, note, refId, kind: 'payment' },
    });
}

export function installBalanceCloud() {
    window.hrBalanceCloud = { fetchMyBalance, fetchStaffBalances, fetchStaffDriverBalance, recordBalancePayment };
}
