/**
 * Cancelar con el conductor en otro viaje, y el aviso si Firestore responde 429.
 *   node scripts/test-cancel-trip.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { canClientCancelTrip, cancelFailureMessage } = await loadEsm('../js/cancel-trip.js');

const uid = 'pax1';
const queued = {
    id: 't1',
    status: 'accepted',
    clientId: uid,
    driverId: 'drv1',
    driverFinishingOtherTrip: true,
    driverBusyOnTripId: 'other',
};
assert.equal(canClientCancelTrip(queued, uid), true);
assert.equal(canClientCancelTrip({ ...queued, status: 'completed' }, uid), false);
assert.equal(canClientCancelTrip({ ...queued, clientId: 'otro' }, uid), false);
assert.equal(canClientCancelTrip({ status: 'pending', clientId: uid }, uid), true);
assert.equal(canClientCancelTrip(null, uid), false);

const quota = cancelFailureMessage({ code: 'resource-exhausted', message: 'Quota exceeded.' });
assert.match(quota, /sin cupo/);
assert.match(cancelFailureMessage({ message: 'HTTP 429 RESOURCE_EXHAUSTED' }), /sin cupo/);
assert.match(cancelFailureMessage({ code: 'permission-denied' }), /permisos/);
assert.match(cancelFailureMessage({ message: 'network' }), /conexión/);

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /canClientCancelTrip/);
assert.match(app, /cancelFailureMessage/);
assert.match(app, /tripAction === 'cancel' && e\.type === 'pointerup'/);

console.log('ok');
