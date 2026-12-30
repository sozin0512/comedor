/**
 * Tarifas de pasajeros: Worker/D1 primero, Firestore de respaldo,
 * localStorage de la última lectura buena, y al final los defaults de código.
 */

export const FIXED_FARES_STORAGE_KEY = 'hr_fixed_fares_v1';

function asConfig(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

export function readStoredFixedFares(storage) {
    try {
        const raw = storage?.getItem?.(FIXED_FARES_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return asConfig(parsed?.fixedFares) || asConfig(parsed);
    } catch (_) {
        return null;
    }
}

export function writeStoredFixedFares(storage, fixedFares) {
    const cfg = asConfig(fixedFares);
    if (!cfg || !storage?.setItem) return;
    try {
        storage.setItem(FIXED_FARES_STORAGE_KEY, JSON.stringify({
            fixedFares: cfg,
            savedAt: Date.now(),
        }));
    } catch (_) {}
}

async function readWorker(fetchWorker) {
    if (typeof fetchWorker !== 'function') return null;
    const data = await fetchWorker();
    return asConfig(data?.fixedFares) || asConfig(data);
}

async function readFirestore(fetchFirestore) {
    if (typeof fetchFirestore !== 'function') return null;
    const data = await fetchFirestore();
    if (!data || typeof data !== 'object') return null;
    if (Object.prototype.hasOwnProperty.call(data, 'fixedFares')) {
        return asConfig(data.fixedFares);
    }
    return asConfig(data);
}

/**
 * @returns {Promise<{ source: 'worker'|'firestore'|'localStorage'|'defaults', fixedFares: object }>}
 */
export async function loadFixedFaresPreferCloud({
    fetchWorker,
    fetchFirestore,
    storage,
    defaults,
} = {}) {
    try {
        const fromWorker = await readWorker(fetchWorker);
        if (fromWorker) {
            writeStoredFixedFares(storage, fromWorker);
            return { source: 'worker', fixedFares: fromWorker };
        }
    } catch (_) {}

    try {
        const fromFs = await readFirestore(fetchFirestore);
        if (fromFs) {
            writeStoredFixedFares(storage, fromFs);
            return { source: 'firestore', fixedFares: fromFs };
        }
    } catch (_) {}

    const cached = readStoredFixedFares(storage);
    if (cached) return { source: 'localStorage', fixedFares: cached };

    return { source: 'defaults', fixedFares: asConfig(defaults) || {} };
}

export function createFixedFaresCloud({ config, getToken, fetchImpl } = {}) {
    function cfg() {
        return (typeof config === 'function' ? config() : config) || {};
    }
    function base() {
        return String(cfg().storageServiceUrl || '').trim().replace(/\/$/, '');
    }
    function enabled() {
        return !!base();
    }

    async function request(path, { method = 'GET', body, auth = false } = {}) {
        const fetcher = fetchImpl || fetch;
        const headers = { 'Content-Type': 'application/json' };
        if (auth) {
            const token = await getToken();
            headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetcher(`${base()}${path}`, {
            method,
            headers,
            body: body == null ? undefined : JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.message || 'No se pudieron leer las tarifas.');
            err.code = data.error || String(res.status);
            err.status = res.status;
            throw err;
        }
        return data;
    }

    return {
        enabled,
        async load() {
            if (!enabled()) {
                const err = new Error('Falta la dirección del Worker.');
                err.code = 'no-worker';
                throw err;
            }
            return request('/v1/settings/fixed-fares');
        },
        async save(fixedFares) {
            if (!enabled()) {
                const err = new Error('Falta la dirección del Worker.');
                err.code = 'no-worker';
                throw err;
            }
            return request('/v1/settings/fixed-fares', {
                method: 'POST',
                auth: true,
                body: { fixedFares },
            });
        },
    };
}
