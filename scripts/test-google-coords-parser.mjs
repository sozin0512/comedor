/**
 * Plus Codes, coordenadas y links de Google Maps para origen/destino.
 *   node scripts/test-google-coords-parser.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const parser = await loadEsm('../js/google-coords-parser.mjs');

const owner = '3R46+H3X Lomas del Nauvoo, 11101 Tegucigalpa, Francisco Morazán, Honduras';
const ownerHit = parser.parseGoogleCoords(owner);
assert.ok(ownerHit, 'el ejemplo del dueño debe resolver');
assert.ok(Math.abs(ownerHit.lat - 14.05648) < 0.001, `lat ${ownerHit.lat}`);
assert.ok(Math.abs(ownerHit.lng - (-87.18976)) < 0.001, `lng ${ownerHit.lng}`);
assert.match(ownerHit.label, /Lomas del Nauvoo/);
assert.match(ownerHit.label, /Tegucigalpa/);
assert.match(ownerHit.label, /3R46\+H3X/);

const recovered = parser.recoverNearest('3R46+H3X', 14.0723, -87.1921);
assert.equal(recovered, '766J3R46+H3X');
const decoded = parser.decodePlusCode(recovered);
assert.ok(Math.abs(decoded.lat - 14.05648) < 0.0001);
assert.ok(Math.abs(decoded.lng - (-87.18976)) < 0.0001);

const full = parser.parseGoogleCoords('766J3R46+H3X');
assert.ok(full);
assert.ok(Math.abs(full.lat - 14.05648) < 0.0001);
assert.ok(Math.abs(full.lng - (-87.18976)) < 0.0001);

const comayaguaFull = parser.encodeFullPlusCode(14.4513, -87.6374);
const comayaguaShort = `${comayaguaFull.slice(4)} Comayagua`;
const comayaguaHit = parser.parseGoogleCoords(comayaguaShort);
assert.ok(comayaguaHit, comayaguaShort);
assert.ok(Math.abs(comayaguaHit.lat - 14.4513) < 0.01);
assert.ok(Math.abs(comayaguaHit.lng - (-87.6374)) < 0.01);

const spsFull = parser.encodeFullPlusCode(15.5042, -88.0250);
const spsShort = `${spsFull.slice(4)} San Pedro Sula`;
const spsHit = parser.parseGoogleCoords(spsShort);
assert.ok(spsHit, spsShort);
assert.ok(Math.abs(spsHit.lat - 15.5042) < 0.01);
assert.ok(Math.abs(spsHit.lng - (-88.0250)) < 0.01);

const decimal = parser.parseGoogleCoords('14.0723, -87.1921');
assert.equal(decimal.lat, 14.0723);
assert.equal(decimal.lng, -87.1921);
assert.equal(parser.parseGoogleCoords('14.0723 -87.1921').lat, 14.0723);
assert.equal(parser.parseGoogleCoords('(14.0723, -87.1921)').lng, -87.1921);

const dms = parser.parseGoogleCoords('14°04\'20.3"N 87°11\'31.6"W');
assert.ok(dms);
assert.ok(Math.abs(dms.lat - 14.0723) < 0.001);
assert.ok(Math.abs(dms.lng - (-87.1921)) < 0.001);

const at = parser.parseGoogleCoords('https://www.google.com/maps/@14.0723,-87.1921,17z');
assert.equal(at.lat, 14.0723);
assert.equal(at.lng, -87.1921);
const q = parser.parseGoogleCoords('https://maps.google.com/?q=14.0723,-87.1921');
assert.equal(q.lat, 14.0723);
const bang = parser.parseGoogleCoords('https://www.google.com/maps/place/Foo/@14.07,-87.19,17z/data=!3d14.0723!4d-87.1921');
assert.equal(bang.lat, 14.0723);
assert.equal(bang.lng, -87.1921);
const geo = parser.parseGoogleCoords('geo:14.0723,-87.1921');
assert.equal(geo.lat, 14.0723);
const ll = parser.parseGoogleCoords('https://www.google.com/maps?ll=14.0723,-87.1921');
assert.equal(ll.lng, -87.1921);
const dest = parser.parseGoogleCoords('https://www.google.com/maps/dir/?api=1&destination=14.0723,-87.1921');
assert.equal(dest.lat, 14.0723);

assert.equal(parser.parseGoogleCoords('Mall Multiplaza Tegucigalpa'), null);
assert.equal(parser.parseGoogleCoords('Catedral de Comayagua'), null);
assert.equal(parser.extractGoogleMapsShareUrl('Ubicación https://maps.app.goo.gl/abc123'), 'https://maps.app.goo.gl/abc123');
assert.equal(parser.extractGoogleMapsShareUrl('https://goo.gl/maps/xyz'), 'https://goo.gl/maps/xyz');
assert.equal(parser.parseGoogleCoords('https://maps.app.goo.gl/abc123'), null);

const version = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url), 'utf8'));
assert.equal(version.version, '2026.10.26.180');

const shim = fs.readFileSync(new URL('../js/osm-google-shim.js', import.meta.url), 'utf8');
assert.match(shim, /resolveGoogleLocationInput/);
assert.match(shim, /commitGoogleLocationOnField/);
const mapsInit = fs.readFileSync(new URL('../js/maps-init.js', import.meta.url), 'utf8');
assert.match(mapsInit, /resolveGoogleLocationInput/);
assert.match(mapsInit, /commitGoogleLocationOnField/);
const delivery = fs.readFileSync(new URL('../js/delivery-wizard.js', import.meta.url), 'utf8');
assert.match(delivery, /resolveGoogleLocationInput/);

console.log('ok');
