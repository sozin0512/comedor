/**
 * La ruta y los pines no deben parpadear al redibujar la búsqueda.
 *   node scripts/test-route-flicker-guard.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const guard = await loadEsm('../js/route-flicker-guard.mjs');

const pathA = [
    { lat: 14.45131, lng: -87.63741 },
    { lat: 14.44800, lng: -87.64000 },
    { lat: 14.44555, lng: -87.64222 },
];
const pathB = [
    { lat: 14.45131, lng: -87.63741 },
    { lat: 14.44910, lng: -87.63910 },
    { lat: 14.44000, lng: -87.65000 },
];
const style = { color: '#2563eb', weight: 8, opacity: 0.95 };
const sigA = guard.routePolylineSignature(pathA, style);
const sigB = guard.routePolylineSignature(pathB, style);
assert.ok(sigA);
assert.notEqual(sigA, sigB);
assert.equal(
    guard.routePolylineSignature(pathA.map((p) => ({ lat: () => p.lat, lng: () => p.lng })), style),
    sigA
);

const attached = {
    setPath() {},
    setOptions() {},
    getMap: () => ({ id: 'map' }),
};

const skip = guard.routeRedrawDecision({
    path: pathA,
    style,
    currentPolyline: attached,
    currentSignature: sigA,
    isSearching: true,
});
assert.equal(skip.action, 'skip');
assert.equal(skip.skipFit, true);

const skipIdle = guard.routeRedrawDecision({
    path: pathA,
    style,
    currentPolyline: attached,
    currentSignature: sigA,
    isSearching: false,
});
assert.equal(skipIdle.action, 'skip');
assert.equal(skipIdle.skipFit, false);

const update = guard.routeRedrawDecision({
    path: pathB,
    style,
    currentPolyline: attached,
    currentSignature: sigA,
    isSearching: true,
});
assert.equal(update.action, 'update');
assert.equal(update.signature, sigB);

const recreateArray = guard.routeRedrawDecision({
    path: pathA,
    style,
    currentPolyline: [attached],
    currentSignature: sigA,
});
assert.equal(recreateArray.action, 'recreate');

assert.equal(guard.shouldSkipPassengerBookingRouteCalc({}, { isSearching: true }), true);
assert.equal(guard.shouldSkipPassengerBookingRouteCalc({}, { tripStatus: 'pending' }), true);
assert.equal(guard.shouldSkipPassengerBookingRouteCalc({}, { tripActive: true }), true);
assert.equal(guard.shouldSkipPassengerBookingRouteCalc({ force: true }, { isSearching: true, tripActive: true }), false);
assert.equal(guard.shouldSkipPassengerBookingRouteCalc({}, {}), false);

assert.deepEqual(guard.placeRouteMarkersPlan(pathA[0], pathA[2]), {
    clearOrigin: false,
    clearDest: false,
    placeOrigin: true,
    placeDest: true,
});
assert.deepEqual(guard.placeRouteMarkersPlan(null, pathA[2]), {
    clearOrigin: true,
    clearDest: false,
    placeOrigin: false,
    placeDest: true,
});
assert.deepEqual(guard.placeRouteMarkersPlan(pathA[0], null), {
    clearOrigin: false,
    clearDest: true,
    placeOrigin: true,
    placeDest: false,
});

const maps = fs.readFileSync(new URL('../js/maps-init.js', import.meta.url), 'utf8');
assert.match(maps, /routeRedrawDecision/);
assert.match(maps, /decision\.action === 'update'/);
assert.match(maps, /currentRoutePolyline\.setPath\(path\)/);
assert.doesNotMatch(
    maps.slice(maps.indexOf('window.placeRouteMarkers'), maps.indexOf('window.clearStopMarkers')),
    /clearOriginDestinationMarkers/
);
assert.match(maps, /window\.clearOriginDestinationMarkers = /);
assert.match(maps, /window\.resetPassengerBookingDraft|clearOriginDestinationMarkers/);

const passenger = fs.readFileSync(new URL('../js/app-passenger.js', import.meta.url), 'utf8');
assert.match(passenger, /shouldSkipPassengerBookingRouteCalc/);
assert.match(passenger, /options\.force === true|shouldSkipPassengerBookingRouteCalc\(options/);

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /window\.resetPassengerBookingDraft = \(\) => \{[\s\S]*clearOriginDestinationMarkers/);
assert.match(app, /window\.clearRoutePolylines\?\.\(\{ force: true \}\)/);

const shimSrc = fs.readFileSync(new URL('../js/osm-google-shim.js', import.meta.url), 'utf8');
assert.match(shimSrc, /next === this\._map && next\?\._ml\?\.getLayer\?\.\(this\._id\)/);

class FakeMl {
    constructor() {
        this.layers = new Map();
        this.sources = new Map();
        this.removeLayerCalls = 0;
        this.removeSourceCalls = 0;
        this.setDataCalls = 0;
    }
    getLayer(id) { return this.layers.get(id) || null; }
    getSource(id) { return this.sources.get(id) || null; }
    addSource(id, spec) {
        this.sources.set(id, {
            data: spec.data,
            setData: (data) => {
                this.setDataCalls += 1;
                this.sources.get(id).data = data;
            },
        });
    }
    addLayer(layer) { this.layers.set(layer.id, layer); }
    removeLayer(id) {
        this.removeLayerCalls += 1;
        this.layers.delete(id);
    }
    removeSource(id) {
        this.removeSourceCalls += 1;
        this.sources.delete(id);
    }
    setPaintProperty() {}
}

globalThis.window = globalThis;
globalThis.HTMLElement = class HTMLElement {};
globalThis.document = {
    createElement: () => ({ style: {}, appendChild() {}, addEventListener() {}, setAttribute() {} }),
    querySelectorAll: () => [],
    body: { classList: { contains: () => false }, appendChild() {} },
};
globalThis.customElements = { define() {}, get() { return undefined; } };
globalThis.maplibregl = {};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-shim-'));
fs.copyFileSync(new URL('../js/osm-geo.js', import.meta.url), path.join(tmp, 'osm-geo.mjs'));
fs.copyFileSync(new URL('../js/google-coords-parser.mjs', import.meta.url), path.join(tmp, 'google-coords-parser.mjs'));
fs.writeFileSync(
    path.join(tmp, 'google-coords-resolve.mjs'),
    fs.readFileSync(new URL('../js/google-coords-resolve.mjs', import.meta.url), 'utf8')
        .replace("from './osm-geo.js'", "from './osm-geo.mjs'")
);
fs.writeFileSync(
    path.join(tmp, 'osm-google-shim.mjs'),
    fs.readFileSync(new URL('../js/osm-google-shim.js', import.meta.url), 'utf8')
        .replace("from './osm-geo.js'", "from './osm-geo.mjs'")
);
const shim = await import(pathToFileURL(path.join(tmp, 'osm-google-shim.mjs')).href);
assert.ok(shim.maps?.Polyline);

const ml = new FakeMl();
const map = { _ml: ml };
const line = new shim.maps.Polyline({
    path: pathA,
    strokeColor: '#2563eb',
    strokeWeight: 8,
    strokeOpacity: 0.95,
    map,
});
assert.equal(ml.layers.size, 1);
assert.equal(ml.removeLayerCalls, 0);
const layerId = [...ml.layers.keys()][0];

line.setMap(map);
assert.equal(ml.removeLayerCalls, 0, 'same map must not tear down the layer');
assert.equal(ml.removeSourceCalls, 0, 'same map must not tear down the source');
assert.equal(ml.getLayer(layerId)?.id, layerId);

line.setPath(pathB);
assert.equal(ml.removeLayerCalls, 0, 'path update must keep the layer');
assert.equal(ml.removeSourceCalls, 0, 'path update must keep the source');
assert.ok(ml.setDataCalls >= 1);
assert.equal(ml.getSource(layerId).data.geometry.coordinates.length, 3);

line.setMap(null);
assert.equal(ml.removeLayerCalls, 1);
assert.equal(ml.removeSourceCalls, 1);
assert.equal(ml.layers.size, 0);

const version = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url), 'utf8'));
assert.equal(version.version, '2026.10.26.177');

console.log('ok');
