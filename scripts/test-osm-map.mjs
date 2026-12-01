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
assert.match(photon, /lang=default/);
assert.doesNotMatch(photon, /lang=es/);
const biased = geo.photonSearchUrl('city mall');
assert.match(biased, /lat=14\.0818/);
assert.match(biased, /lon=-87\.2068/);
assert.deepEqual(geo.chooseSearchBias({}), { lat: 14.0818, lng: -87.2068 });
assert.deepEqual(
    geo.chooseSearchBias({ mapCenter: { lat: 14.4513, lng: -87.6374 } }),
    { lat: 14.0818, lng: -87.2068 }
);
assert.deepEqual(
    geo.chooseSearchBias({ gps: { lat: 15.5, lng: -88.03 } }),
    { lat: 15.5, lng: -88.03 }
);
assert.equal(geo.featuresToPlaces({
    features: [{
        geometry: { coordinates: [-89.12, 13.69] },
        properties: { name: 'Fuerza Area de El Salvador', country: 'El Salvador' },
    }],
}).length, 0);

geo.clearGeoCache();
let photonCalls = 0;
let nominatimCalls = 0;
const fallbackFetch = async (url) => {
    const u = String(url);
    if (u.includes('photon')) {
        photonCalls += 1;
        return { ok: false, status: 400, json: async () => ({}) };
    }
    nominatimCalls += 1;
    return {
        ok: true,
        json: async () => [{
            lat: '14.05455',
            lon: '-87.20921',
            display_name: 'Fuerza Aérea Hondureña, Tegucigalpa, Honduras',
            address: { country_code: 'hn', country: 'Honduras' },
        }],
    };
};
const fallen = await geo.searchPlaces('fuerza aerea', { fetchImpl: fallbackFetch, now: 50_000 });
assert.equal(photonCalls, 1);
assert.equal(nominatimCalls, 1);
assert.match(fallen[0].label, /Fuerza Aérea/);
assert.equal(Number(fallen[0].lat.toFixed(3)), 14.055);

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

assert.equal(index.includes('data-trip-action="driver-nav-inapp"'), false);
assert.equal(index.includes('id="driver-open-gmaps"'), true);
assert.equal(index.includes('id="driver-open-waze"'), true);
assert.equal(index.includes('>Google Maps<'), true);
assert.equal(index.includes('>Waze<'), true);

const pickupTrip = { status: 'accepted', originLat: 14.4603, originLng: -87.64, origin: 'Parque Central' };
const pickupPoint = geo.driverExternalNavDestination(pickupTrip);
assert.deepEqual(pickupPoint, { lat: 14.4603, lng: -87.64 });
assert.equal(
    geo.googleMapsNavUrl(pickupPoint, { lat: 14.4554, lng: -87.6455 }),
    'https://www.google.com/maps/dir/?api=1&destination=14.4603,-87.64&travelmode=driving&origin=14.4554,-87.6455'
);
assert.equal(geo.wazeNavUrl(pickupPoint), 'https://waze.com/ul?ll=14.4603,-87.64&navigate=yes');
assert.equal(geo.driverExternalNavDestination({ status: 'accepted', origin: 'Parque Central' }), null);
assert.equal(geo.googleMapsNavUrl({ lat: 0, lng: 0 }), null);
assert.equal(geo.wazeNavUrl({ lat: 14.46 }), null);
assert.equal(geo.driverExternalNavDestination({
    status: 'in_progress',
    originLat: 14.46,
    originLng: -87.64,
    destinationLat: 14.4492,
    destinationLng: -87.6534,
}).lat, 14.4492);
assert.equal(geo.driverExternalNavDestination({
    status: 'in_progress',
    destinationLat: 14.4492,
    destinationLng: -87.6534,
    additionalStops: [{ lat: 14.452, lng: -87.648, done: false }],
}).lat, 14.452);

const mapsInit = fs.readFileSync(new URL('../js/maps-init.js', import.meta.url), 'utf8');
assert.match(mapsInit, /window\.navigateDriverRouteInApp = async \(\) => \{\s*return false;/);
assert.match(mapsInit, /https:\/\/waze\.com\/ul\?ll=/);
assert.match(mapsInit, /Este viaje no tiene coordenadas para abrir el mapa/);

console.log('osm map: PASS');
