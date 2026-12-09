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
const { decideMarkerMotion, markerMeters } = await loadEsm('../js/marker-motion.js');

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

console.log('ok');
