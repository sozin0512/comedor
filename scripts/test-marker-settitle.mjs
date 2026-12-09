/**
 * El carro del conductor no puede llamar setTitle a ciegas.
 * En producción el mapa es OSM (mapProvider: 'osm'): el marcador tiene
 * setPosition y no tenía setTitle. Repro: ponerte en línea con el mapa OSM
 * y mover el GPS; antes tronaba en _updateDriverMarkerRaw y el pulso seguía
 * solo si el throw no salía de publishDriverGps.
 *
 *   node scripts/test-marker-settitle.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { applyDriverMarkerPatch } = await loadEsm('../js/marker-safe.js');

const shim = fs.readFileSync(new URL('../js/osm-google-shim.js', import.meta.url), 'utf8');
const maps = fs.readFileSync(new URL('../js/maps-init.js', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');

assert.match(shim, /setTitle\(title\)/);
assert.doesNotMatch(maps, /m\.setTitle\(title\)/);
assert.match(maps, /applyDriverMarkerPatch/);
assert.match(app, /\[gps\] marcador/);

const advanced = { position: null, title: '', content: null };
applyDriverMarkerPatch(advanced, { position: { lat: 14.45, lng: -87.64 }, title: 'Tú', content: { title: '' } });
assert.deepEqual(advanced.position, { lat: 14.45, lng: -87.64 });
assert.equal(advanced.title, 'Tú');

const osmLike = {
    _title: '',
    _el: { title: '' },
    setPosition(p) { this.position = p; },
    setIcon() { this.iconSet = true; },
};
applyDriverMarkerPatch(osmLike, { position: { lat: 1, lng: 2 }, title: 'Conductor en línea', icon: { url: 'x' } });
assert.equal(osmLike.title, 'Conductor en línea');
assert.equal(osmLike._el.title, 'Conductor en línea');
assert.equal(osmLike.iconSet, true);

const half = {
    setPosition() { this.moved = true; },
};
assert.doesNotThrow(() => applyDriverMarkerPatch(half, { position: { lat: 0, lng: 0 }, title: 'Tú', icon: {} }));
assert.equal(half.moved, true);
assert.equal(half.title, 'Tú');

const angry = {
    setPosition() { throw new Error('setPosition'); },
    setTitle() { throw new Error('setTitle'); },
    setIcon() { throw new Error('setIcon'); },
};
assert.doesNotThrow(() => applyDriverMarkerPatch(angry, { position: {}, title: 'x', icon: {}, content: {} }));

console.log('ok');
