/**
 * Pestañas Ofertas / Viendo y distancia desconocida.
 *   node scripts/test-passenger-search-tabs.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const dist = await loadEsm('../js/passenger-driver-distance.js');
const tabs = await loadEsm('../js/passenger-search-tabs.js');

assert.equal(dist.isUsableLatLng(0, 0), false);
assert.equal(dist.isUsableLatLng(null, -87.6), false);
assert.equal(dist.isUsableLatLng(14.45, Number.NaN), false);
assert.equal(dist.isUsableLatLng(14.45, -87.63), true);
assert.equal(dist.usableDriverDistanceKm(9690.7), null);
assert.equal(dist.usableDriverDistanceKm(201), null);
assert.equal(dist.usableDriverDistanceKm(2.4), 2.4);
assert.equal(dist.formatPassengerDriverDistance(9690.7), '');
assert.equal(dist.formatPassengerDriverDistance(0.4), 'a 400 m');
assert.equal(dist.formatOfferDistanceKm(9690.7), '');
assert.equal(dist.formatOfferDistanceKm(1.2), '1.2 km');

assert.deepEqual(tabs.nextPassengerSearchTab({ offerN: 0 }), { tab: 'viendo', manualViendo: false });
assert.deepEqual(
    tabs.nextPassengerSearchTab({ offerN: 0, currentTab: 'ofertas' }),
    { tab: 'ofertas', manualViendo: false }
);
assert.deepEqual(
    tabs.nextPassengerSearchTab({ offerN: 1, prevOfferN: 0, currentTab: 'viendo' }),
    { tab: 'ofertas', manualViendo: false }
);
assert.deepEqual(
    tabs.nextPassengerSearchTab({ offerN: 2, prevOfferN: 1, currentTab: 'viendo', manualViendo: true }),
    { tab: 'viendo', manualViendo: true }
);
assert.equal(tabs.passengerOfferHeading(0), 'Buscando conductor…');
assert.equal(tabs.passengerOfferHeading(1), '¡Tienes 1 oferta!');
assert.equal(tabs.passengerOfferHeading(3), '¡Tienes 3 ofertas!');

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /passenger-search-tabs/);
assert.match(app, /formatPassengerDriverDistance/);
assert.match(app, /Aún no hay ofertas/);
assert.doesNotMatch(app, /ofertas recibidas/);

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.match(html, /passenger-search-tabs/);
assert.match(html, /Ofertas/);
assert.match(html, /Viendo/);

const version = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url), 'utf8'));
assert.equal(version.version, '2026.10.26.167');

console.log('ok');
