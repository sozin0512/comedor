/**
 * Embudo de avisos del panel de supervisión.
 *   node scripts/test-ops-trip-funnel.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

const src = fs.readFileSync(new URL('../js/ops-viajes-panel.js', import.meta.url), 'utf8');
assert.match(src, /alertFcmOkDriverIds/);
assert.match(src, /if \(b > 0\) return \{ text: 'Hay ofertas esperando/);
assert.match(src, /if \(v > 0\) return \{ text: 'Lo vieron, nadie ofertó todavía/);

const keysOf = (o) => (o && typeof o === 'object' ? (Array.isArray(o) ? o.map((v) => v?.driverId || v).filter(Boolean) : Object.keys(o)) : []);
const notifiedIds = (t) => (Array.isArray(t.alertNotifiedDriverIds) ? t.alertNotifiedDriverIds : []);
const notifiedCount = (t) => notifiedIds(t).length || Number(t.eligibleDriverAlertCount) || 0;
const deliveredIds = (t) => [...new Set([
    ...keysOf(t.deliveredTo),
    ...(Array.isArray(t.alertFcmOkDriverIds) ? t.alertFcmOkDriverIds.map(String) : []),
    ...keysOf(t.viewedBy),
    ...keysOf(t.driverBids),
])];
const viewerIds = (t) => keysOf(t.viewedBy);
const bidIds = (t) => keysOf(t.driverBids);
function possibleCause(t) {
    const n = notifiedCount(t);
    const v = viewerIds(t).length;
    const b = bidIds(t).length;
    if (b > 0) return { text: 'Hay ofertas esperando que el pasajero elija.', level: 'ok' };
    if (v > 0) return { text: 'Lo vieron, nadie ofertó todavía.', level: 'warn' };
    if (n === 0) return { text: 'Aún no se avisó a ningún conductor elegible.', level: 'bad' };
    return { text: 'Avisado, nadie lo ha abierto todavía.', level: 'warn' };
}

const trip = {
    status: 'pending',
    viewedBy: { a: { name: 'A' }, b: { name: 'B' } },
    driverBids: { c: { price: 90 } },
};
assert.equal(notifiedCount(trip), 0);
assert.equal(deliveredIds(trip).length, 3);
assert.notEqual(possibleCause(trip).text, 'Aún no se avisó a ningún conductor elegible.');
assert.equal(possibleCause(trip).text, 'Hay ofertas esperando que el pasajero elija.');
assert.equal(possibleCause({ viewedBy: { a: {} } }).text, 'Lo vieron, nadie ofertó todavía.');
assert.equal(possibleCause({}).text, 'Aún no se avisó a ningún conductor elegible.');

const version = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url), 'utf8'));
assert.equal(version.version, '2026.10.26.178');
console.log('ok');
