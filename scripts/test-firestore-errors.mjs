/**
 *   node scripts/test-firestore-errors.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { isFirestoreQuotaError, firestoreLoadMessage } = await loadEsm('../js/firestore-errors.js');

assert.equal(isFirestoreQuotaError({ code: 'resource-exhausted' }), true);
assert.equal(isFirestoreQuotaError({ message: 'HTTP 429 RESOURCE_EXHAUSTED' }), true);
assert.equal(isFirestoreQuotaError({ code: 'permission-denied' }), false);

const quota = firestoreLoadMessage({ code: 'resource-exhausted' }, 'las verificaciones');
assert.match(quota, /sin cupo/);
assert.match(quota, /verificaciones/);
assert.match(firestoreLoadMessage({ code: 'timeout' }, 'las verificaciones'), /no respondió/);

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /firestoreLoadMessage/);
const fn = app.slice(app.indexOf('window.loadPendingDrivers = async'));
assert.ok(fn.indexOf('Cargando verificaciones') < fn.indexOf('ensureStaffPublicRoleSync'));

console.log('ok');
