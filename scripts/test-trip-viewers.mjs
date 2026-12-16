/**
 * Una lectura vacía no borra a quien sigue dentro del plazo.
 *   node scripts/test-trip-viewers.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { keepFreshViewers, VIEWER_TTL_MS, VIEWER_HEARTBEAT_MS } = await loadEsm('../js/trip-viewers.mjs');

const now = 1_000_000;
const carlos = { driverId: 'drv', name: 'Carlos', vehicleType: 'auto', lastViewedAt: now - 5_000, viewedAt: now - 20_000 };
assert.ok(VIEWER_HEARTBEAT_MS < VIEWER_TTL_MS);
assert.equal(keepFreshViewers([carlos], [], now).length, 1);
assert.equal(keepFreshViewers([carlos], [], now + VIEWER_TTL_MS + 1).length, 0);
const newer = { ...carlos, lastViewedAt: now };
assert.equal(keepFreshViewers([carlos], [newer], now)[0].lastViewedAt, now);

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /hrTripCloud\.view\(tripId/);
assert.match(app, /keepFreshViewers\(previous, incoming\)/);
assert.match(app, /VIEWER_HEARTBEAT_MS/);

console.log('ok');
