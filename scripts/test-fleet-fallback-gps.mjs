/**
 * El respaldo de flota no debe pintar el carro en el pin de recogida.
 *   node scripts/test-fleet-fallback-gps.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const { supervisorPassengerHidesFleetDriver, realFleetDriverGps } = await loadEsm('../js/fleet-fallback-gps.mjs');

const trip = {
    id: 't_viaje',
    driverId: 'drv1',
    clientId: 'sup1',
    status: 'accepted',
    originLat: 14.45,
    originLng: -87.63,
};

assert.equal(supervisorPassengerHidesFleetDriver(trip, 'drv1', { uid: 'sup1' }), true);
assert.equal(supervisorPassengerHidesFleetDriver(trip, 'drv1', { uid: 'otro' }), false);
assert.equal(supervisorPassengerHidesFleetDriver(trip, 'drv1', { guestTripId: 't_viaje' }), true);
assert.equal(supervisorPassengerHidesFleetDriver({ ...trip, status: 'pending' }, 'drv1', { uid: 'sup1' }), false);

assert.equal(realFleetDriverGps(trip), null);
assert.deepEqual(realFleetDriverGps({ ...trip, driverLat: 14.46, driverLng: -87.64 }), { lat: 14.46, lng: -87.64 });
assert.deepEqual(realFleetDriverGps({ ...trip, driverLiveLat: 14.47, driverLiveLng: -87.65 }), { lat: 14.47, lng: -87.65 });
assert.deepEqual(realFleetDriverGps(trip, { lat: 14.48, lng: -87.66 }), { lat: 14.48, lng: -87.66 });
assert.equal(realFleetDriverGps({ originLat: 14.45, originLng: -87.63 }), null);

const fleet = fs.readFileSync(new URL('../js/ops-fleet-map.js', import.meta.url), 'utf8');
assert.match(fleet, /realFleetDriverGps/);
assert.match(fleet, /supervisorPassengerHidesFleetDriver/);
assert.doesNotMatch(fleet, /trip\.driverLat \?\? trip\.originLat/);
assert.doesNotMatch(fleet, /trip\.driverLng \?\? trip\.originLng/);
assert.match(fleet, /removeFleetMarker\(driverId\)/);

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /hrNearbyDrivers\.list/);
assert.match(app, /useD1Track/);
assert.match(app, /publishDriverGpsToD1/);
assert.match(app, /__publishDriverGpsToD1/);
assert.match(app, /D1 primero/);

console.log('ok');
