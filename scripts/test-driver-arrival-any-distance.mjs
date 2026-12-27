/**
 * Llegada y entrega permitidas a cualquier distancia GPS (incluso > 1 km o sin GPS).
 *   node scripts/test-driver-arrival-any-distance.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const gate = await import(pathToFileURL(path.join(ROOT, 'js/driver-arrival-gate.mjs')).href);

const farPickup = gate.pickupArrivalButtonState({
    distM: 5400,
    hasPos: true,
    hasPickup: true,
    isDelivery: false,
});
assert.equal(gate.pickupArrivalAllowed({ distM: 5400, hasPos: true }), true);
assert.equal(farPickup.allowed, true);
assert.equal(farPickup.disabled, false);
assert.match(farPickup.title, /5\.4 km/);
assert.doesNotMatch(farPickup.title, /1 km|botón activo/i);

const noGpsPickup = gate.pickupArrivalButtonState({
    distM: Infinity,
    hasPos: false,
    hasPickup: true,
    isDelivery: true,
});
assert.equal(noGpsPickup.allowed, true);
assert.equal(noGpsPickup.disabled, false);
assert.match(noGpsPickup.title, /Sin GPS/);

const farDest = gate.destinationCompleteButtonState({
    distM: 8200,
    hasPos: true,
    hasDest: true,
    signaled: false,
    isDelivery: true,
    isFinal: true,
});
assert.equal(gate.destinationCompleteAllowed({ distM: 8200, hasPos: true, hasDest: true }), true);
assert.equal(farDest.allowed, true);
assert.equal(farDest.disabled, false);
assert.equal(farDest.destLabel, '✅ PEDIDO ENTREGADO');
assert.match(farDest.hintHtml, /8\.2 km/);
assert.doesNotMatch(farDest.hintHtml, /Botón activo|1 km/i);

const noGpsDest = gate.destinationCompleteButtonState({
    distM: Infinity,
    hasPos: false,
    hasDest: true,
    signaled: false,
    isDelivery: false,
    isFinal: true,
});
assert.equal(noGpsDest.allowed, true);
assert.equal(noGpsDest.disabled, false);
assert.equal(noGpsDest.destLabel, 'LLEGUÉ AL DESTINO');

const alreadyClosing = gate.destinationCompleteButtonState({ signaled: true });
assert.equal(alreadyClosing.allowed, false);
assert.equal(alreadyClosing.disabled, true);

const appSrc = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const driverSrc = fs.readFileSync(path.join(ROOT, 'js/app-driver.js'), 'utf8');
const floatSrc = fs.readFileSync(path.join(ROOT, 'js/floating-panels.js'), 'utf8');

assert.doesNotMatch(appSrc, /Debes estar a 1 km o menos/);
assert.doesNotMatch(appSrc, /No tenemos tu ubicación GPS\. Activa la ubicación e intenta de nuevo/);
assert.match(appSrc, /Llegada permitida a cualquier distancia GPS/);
assert.doesNotMatch(appSrc, /Solo puedes confirmar si el conductor está a \$\{destRadiusM\} m o menos/);

assert.doesNotMatch(driverSrc, /botón activo a ≤ 1 km/);
assert.doesNotMatch(driverSrc, /Botón activo a ≤/);
assert.match(driverSrc, /driver-arrival-gate\.mjs/);
assert.match(driverSrc, /pickupArrivalButtonState/);
assert.match(driverSrc, /destinationCompleteButtonState/);
assert.doesNotMatch(driverSrc, /if \(!pos \|\| !dest \|\| dist > TRIP_DEST_CONFIRM_RADIUS_M\)/);
assert.match(driverSrc, /¿Confirmas que entregaste el pedido al cliente\?/);
assert.match(driverSrc, /¿Confirmas que llegaste al destino final con el pasajero\?/);

assert.doesNotMatch(floatSrc, /El botón se activa cuando estés a 1 km o menos/);
assert.match(floatSrc, /window\.markArrival\?\.\(\)/);

const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8'));
assert.equal(version.version, '2026.10.26.177');

console.log('ok');
