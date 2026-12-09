/**
 * La cámara del pasajero debe ver al conductor y al pin que toca,
 * no centrarse solo en el cliente. El destino no es otro pin de recogida.
 *
 *   node scripts/test-passenger-camera.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const cam = await loadEsm('../js/passenger-camera.js');

const driver = { lat: 13.3000, lng: -87.1900 };
const pickup = { lat: 13.3080, lng: -87.1980 };
const dest = { lat: 13.3120, lng: -87.1800 };

const toPickup = cam.passengerFitPoints('pickup', driver, pickup, dest);
assert.equal(toPickup.length, 2);
assert.equal(toPickup[0].lat, driver.lat);
assert.equal(toPickup[1].lat, pickup.lat);
assert.ok(!toPickup.some((p) => p.lat === dest.lat));

const enViaje = cam.passengerFitPoints('destination', driver, pickup, dest);
assert.equal(enViaje.length, 2);
assert.equal(enViaje[1].lat, dest.lat);
assert.ok(!enViaje.some((p) => p.lat === pickup.lat));

assert.equal(cam.passengerFitPoints('pickup', null, pickup, dest).length, 0);
assert.deepEqual(cam.passengerFitPoints('pickup', driver, null, dest), [driver]);

const now = 10_000;
assert.equal(cam.shouldRefitPassengerCamera({ holdUntil: now + 5000, now, fitted: true, driverOutside: true }), false);
assert.equal(cam.shouldRefitPassengerCamera({ holdUntil: 0, now, fitted: true, driverOutside: false }), false);
assert.equal(cam.shouldRefitPassengerCamera({ holdUntil: 0, now, fitted: true, driverOutside: true }), true);
assert.equal(cam.shouldRefitPassengerCamera({ holdUntil: now + 5000, now, fitted: true, force: true }), true);
assert.equal(cam.PASSENGER_CAMERA_HOLD_MS, 25000);

const pad = cam.passengerMapPadding();
assert.ok(pad.top >= 120 && pad.bottom >= 160);

const maps = fs.readFileSync(new URL('../js/maps-init.js', import.meta.url), 'utf8');
assert.match(maps, /fitPassengerRouteCamera/);
assert.match(maps, /hr-dest-flag/);
assert.match(maps, /25000/);

console.log('ok');
