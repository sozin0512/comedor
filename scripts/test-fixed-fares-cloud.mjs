/**
 * Orden de lectura de tarifas: Worker → Firestore → localStorage → defaults.
 *   node scripts/test-fixed-fares-cloud.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const {
    loadFixedFaresPreferCloud,
    readStoredFixedFares,
    writeStoredFixedFares,
    createFixedFaresCloud,
    FIXED_FARES_STORAGE_KEY,
} = await loadEsm('../js/fixed-fares-cloud.js');

function memoryStorage(seed = {}) {
    const data = { ...seed };
    return {
        getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
        setItem(key, value) { data[key] = String(value); },
        data,
    };
}

const workerFares = { minFare: 33.63, serviceRates: { economico: { base: 0, perKm: 15.97 } } };
const fsFares = { minFare: 40, serviceRates: { economico: { base: 0, perKm: 19 } } };
const localFares = { minFare: 50, serviceRates: { moto: { base: 0, perKm: 8 } } };
const defaults = { minFare: 33.63, from: 'defaults' };

{
    const storage = memoryStorage();
    const result = await loadFixedFaresPreferCloud({
        fetchWorker: async () => ({ ok: true, fixedFares: workerFares }),
        fetchFirestore: async () => ({ fixedFares: fsFares }),
        storage,
        defaults,
    });
    assert.equal(result.source, 'worker');
    assert.equal(result.fixedFares.minFare, 33.63);
    assert.equal(readStoredFixedFares(storage).minFare, 33.63);
}

{
    const storage = memoryStorage();
    const result = await loadFixedFaresPreferCloud({
        fetchWorker: async () => { throw new Error('worker down'); },
        fetchFirestore: async () => ({ fixedFares: fsFares }),
        storage,
        defaults,
    });
    assert.equal(result.source, 'firestore');
    assert.equal(result.fixedFares.minFare, 40);
    assert.equal(readStoredFixedFares(storage).minFare, 40);
}

{
    const storage = memoryStorage();
    writeStoredFixedFares(storage, localFares);
    const result = await loadFixedFaresPreferCloud({
        fetchWorker: async () => { throw new Error('429'); },
        fetchFirestore: async () => { throw new Error('429'); },
        storage,
        defaults,
    });
    assert.equal(result.source, 'localStorage');
    assert.equal(result.fixedFares.minFare, 50);
}

{
    const storage = memoryStorage();
    const result = await loadFixedFaresPreferCloud({
        fetchWorker: async () => { throw new Error('worker down'); },
        fetchFirestore: async () => { throw new Error('429'); },
        storage,
        defaults,
    });
    assert.equal(result.source, 'defaults');
    assert.equal(result.fixedFares.from, 'defaults');
}

{
    const calls = [];
    const cloud = createFixedFaresCloud({
        config: () => ({ storageServiceUrl: 'https://worker.test' }),
        getToken: async () => 'tok',
        fetchImpl: async (url, init = {}) => {
            calls.push({ url, method: init.method || 'GET', auth: init.headers?.Authorization, body: init.body });
            return { ok: true, json: async () => ({ ok: true, fixedFares: workerFares }) };
        },
    });
    assert.equal(cloud.enabled(), true);
    const loaded = await cloud.load();
    assert.equal(loaded.fixedFares.minFare, 33.63);
    assert.match(calls[0].url, /\/v1\/settings\/fixed-fares$/);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].auth, undefined);
    await cloud.save(workerFares);
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].auth, 'Bearer tok');
}

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /loadFixedFaresPreferCloud/);
assert.match(app, /hrFixedFaresCloud/);
assert.match(app, /cloud\.save\(next\)/);
assert.match(app, /fixedFares Firestore mirror/);
assert.match(app, /__HR_FIXED_FARES_SOURCE !== 'worker'/);
assert.equal(FIXED_FARES_STORAGE_KEY, 'hr_fixed_fares_v1');

console.log('ok');
