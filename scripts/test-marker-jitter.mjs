/**
 * El carro quieto no debe saltar entre dos puntos.
 * Repro: pasajero viendo «Va en camino». El viaje escribe driverLive* cada ~4 s
 * y drivers_location cada ~10 s, con GPS que rebota unos metros. Cada fuente
 * pegaba el carro a un punto distinto de la ruta.
 *
 *   node scripts/test-marker-jitter.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { decideMarkerMotion, markerMeters, projectOntoRoute, driverCoordFix } = await loadEsm('../js/marker-motion.js');

const maps = fs.readFileSync(new URL('../js/maps-init.js', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(maps, /__hrDecideMarkerMotion/);
assert.match(app, /clientTrackingUnsub && window\._passengerTrackDriverId === data\.driverId/);

const a = { lat: 14.4513, lng: -87.6374 };
const first = decideMarkerMotion(null, { ...a, heading: 10, at: 1000 });
assert.equal(first.accept, true);

const noise = decideMarkerMotion(
    { lat: a.lat, lng: a.lng, heading: 10, at: 1000, rawLat: a.lat, rawLng: a.lng },
    { lat: a.lat + 0.00004, lng: a.lng + 0.00002, heading: 80, at: 2000, speed: 0 }
);
assert.equal(noise.accept, false);
assert.equal(noise.reason, 'still');
assert.equal(noise.lat, a.lat);
assert.ok(markerMeters(a, { lat: a.lat + 0.00004, lng: a.lng + 0.00002 }) < 8);

const stale = decideMarkerMotion(
    { lat: a.lat, lng: a.lng, heading: 10, at: 5000, rawLat: a.lat, rawLng: a.lng },
    { lat: a.lat + 0.001, lng: a.lng, heading: 10, at: 3000 }
);
assert.equal(stale.accept, false);
assert.equal(stale.reason, 'stale');

const moved = decideMarkerMotion(
    { lat: a.lat, lng: a.lng, heading: 10, at: 1000, rawLat: a.lat, rawLng: a.lng },
    { lat: a.lat + 0.0002, lng: a.lng, heading: 40, at: 4000 }
);
assert.equal(moved.accept, true);
assert.equal(moved.reason, 'move');
assert.ok(markerMeters(a, { lat: moved.lat, lng: moved.lng }) > 8);

const driver = { lat: 13.3000, lng: -87.1900 };
const client = { lat: 13.3080, lng: -87.1980 };
const forward = [driver, { lat: 13.3040, lng: -87.1940 }, client];
const backward = [...forward].reverse();
const nearDriver = projectOntoRoute(forward, { lat: driver.lat + 0.00005, lng: driver.lng }, { maxMeters: 40 });
assert.ok(nearDriver);
assert.ok(markerMeters(nearDriver, driver) < 40);
assert.ok(markerMeters(nearDriver, client) > 200);
const nearDriverRev = projectOntoRoute(backward, { lat: driver.lat + 0.00005, lng: driver.lng }, { maxMeters: 40 });
assert.ok(nearDriverRev);
assert.ok(markerMeters(nearDriverRev, driver) < 40);
assert.ok(markerMeters(nearDriverRev, client) > 200);
assert.equal(projectOntoRoute(forward, client, { maxMeters: 40 })?.lat != null, true);
assert.equal(projectOntoRoute(forward, { lat: 13.2, lng: -87.1 }, { maxMeters: 40 }), null);
assert.equal(driverCoordFix({}), null);
assert.equal(driverCoordFix({ lat: null, lng: null, originLat: client.lat, originLng: client.lng }), null);
assert.equal(driverCoordFix({ driverLiveLat: driver.lat, driverLiveLng: driver.lng }).lat, driver.lat);

const jump = decideMarkerMotion(
    { lat: driver.lat, lng: driver.lng, heading: 10, at: 1000, rawLat: driver.lat, rawLng: driver.lng },
    { lat: client.lat, lng: client.lng, heading: 10, at: 2000 }
);
assert.equal(jump.accept, false);
assert.equal(jump.reason, 'teleport');
assert.equal(jump.lat, driver.lat);

console.log('ok');
