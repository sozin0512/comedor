/**
 * Mapa gratis: proveedor, OSRM, Photon y caché. Sin red (fetch inyectado).
 *   node scripts/test-osm-map.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const geo = await loadEsm('../js/osm-geo.js');
const { APP_CONFIG } = await loadEsm('../js/config.js');
const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

assert.equal(APP_CONFIG.mapProvider, 'osm');
assert.equal(geo.getMapProvider(APP_CONFIG), 'osm');
assert.equal(geo.getMapProvider({}), 'osm');
assert.equal(geo.getMapProvider(undefined), 'osm');
assert.equal(geo.getMapProvider({ mapProvider: 'google' }), 'google');
assert.equal(geo.getMapProvider({ mapProvider: 'GOOGLE' }), 'google');
assert.equal(geo.getMapProvider({ mapProvider: 'otro' }), 'osm');

const url = geo.osrmRouteUrl({ lat: 14.46, lng: -87.64 }, { lat: 14.45, lng: -87.65 }, {});
assert.match(url, /^https:\/\/router\.project-osrm\.org\/route\/v1\/driving\//);
assert.match(url, /-87\.64,14\.46;-87\.65,14\.45/);
assert.match(url, /overview=full/);
assert.match(url, /geometries=geojson/);
assert.match(geo.osrmRouteUrl({ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { osrmUrl: 'https://osrm.example/x/' }), /^https:\/\/osrm\.example\/x\/route/);

const parsed = geo.parseOsrmRoute({
    routes: [{
        distance: 3210.4,
        duration: 480.2,
        geometry: { coordinates: [[-87.64, 14.46], [-87.645, 14.455], [-87.65, 14.45]] },
    }],
});
assert.equal(parsed.distanceMeters, 3210);
assert.equal(parsed.durationMillis, 480200);
assert.equal(parsed.path.length, 3);
assert.deepEqual(parsed.path[0], { lat: 14.46, lng: -87.64 });
assert.equal(parsed.legs[0].distanceMeters, 3210);
assert.equal(geo.parseOsrmRoute({ routes: [] }), null);

const photon = geo.photonSearchUrl('parque', { lat: 14.45, lng: -87.64 });
assert.match(photon, /photon\.komoot\.io\/api\//);
assert.match(photon, /bbox=-89\.36/);
assert.match(photon, /lat=14\.45/);
assert.match(photon, /q=parque/);

const places = geo.featuresToPlaces({
    features: [{
        geometry: { coordinates: [-87.64, 14.46] },
        properties: { name: 'Parque Central', city: 'Comayagua', country: 'Honduras' },
    }],
});
assert.equal(places[0].name, 'Parque Central');
assert.equal(places[0].lat, 14.46);
assert.match(places[0].label, /Comayagua/);

let calls = 0;
const fetchImpl = async () => {
    calls += 1;
    return { ok: true, json: async () => ({ features: [{ geometry: { coordinates: [-87.64, 14.46] }, properties: { name: 'Parque', city: 'Comayagua' } }] }) };
};
geo.clearGeoCache();
const a = await geo.geocodeQuery('Parque', { fetchImpl, now: 1_000 });
const b = await geo.geocodeQuery('parque', { fetchImpl, now: 2_000 });
assert.equal(calls, 1);
assert.equal(a.lat, b.lat);
assert.equal(a.label.includes('Parque'), true);

const embed = geo.osmEmbedSrc(14.46, -87.64);
assert.match(embed, /openstreetmap\.org\/export\/embed\.html/);
assert.match(embed, /marker=14\.46000/);
assert.doesNotMatch(embed, /maps\.google/);

assert.match(index, /function mapProvider\(\)/);
assert.match(index, /function injectOsm\(\)/);
assert.match(index, /if \(mapProvider\(\) === 'google'\)/);
assert.match(index, /maps\.googleapis\.com\/maps\/api\/js/);
assert.equal(index.includes("injectGoogle();\n                    else loadMapsInit(injectGoogle);"), true);

console.log('osm map: PASS');
