/**
 *   node scripts/test-route-paint.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { shouldPaintDriverTripRoute } = await loadEsm('../js/route-paint-guard.js');

assert.equal(shouldPaintDriverTripRoute({
    tripStatus: 'in_progress', tripId: 't1', activeTripId: 't1', bootKey: 'k', currentBootKey: 'k',
}), true);

assert.equal(shouldPaintDriverTripRoute({
    tripStatus: 'completed', tripId: 't1', activeTripId: 't1',
}), false);

assert.equal(shouldPaintDriverTripRoute({
    tripStatus: 'in_progress', tripId: 't1', activeTripId: '',
    bootKey: 'k', currentBootKey: null,
}), false);

assert.equal(shouldPaintDriverTripRoute({
    tripStatus: 'cancelled', tripId: 't1', activeTripId: 't1',
}), false);

assert.equal(shouldPaintDriverTripRoute({
    offerPreview: true, tripStatus: '', activeTripId: '',
}), true);

assert.equal(shouldPaintDriverTripRoute({
    role: 'client', tripStatus: '', activeTripId: '',
}), true);

const maps = fs.readFileSync(new URL('../js/maps-init.js', import.meta.url), 'utf8');
assert.match(maps, /shouldPaintDriverTripRoute/);
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /_startingDestNavTripId = null/);

console.log('ok');
