/**
 * Lista y publicación de GPS de conductores en D1.
 *   node scripts/test-nearby-cloud.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const { createNearbyCloud } = await loadEsm('../js/nearby-cloud.js');

const calls = [];
const cloud = createNearbyCloud({
    config: () => ({ storageServiceUrl: 'https://worker.test' }),
    getToken: async () => 'tok',
    fetchImpl: async (url, init = {}) => {
        calls.push({ url, method: init.method || 'GET', auth: init.headers?.Authorization, body: init.body });
        if (String(url).endsWith('/v1/drivers/nearby')) {
            return { ok: true, json: async () => ({ drivers: [{ uid: 'drv1', lat: 14.4, lng: -87.6 }] }) };
        }
        return { ok: true, json: async () => ({ ok: true, updated: 1 }) };
    },
});

assert.equal(cloud.enabled(), true);
const drivers = await cloud.list();
assert.equal(drivers[0].uid, 'drv1');
await cloud.update({ lat: 14.41, lng: -87.61, online: true, role: 'driver' });
assert.match(calls[1].url, /\/v1\/push\/status$/);
assert.equal(calls[1].method, 'POST');
assert.equal(JSON.parse(calls[1].body).lat, 14.41);

console.log('ok');
