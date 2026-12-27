/**
 * ACEPTAR cierra al precio publicado, o a la contraoferta vigente de ese conductor.
 *   node scripts/test-accept-price.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { resolveDriverAcceptPrice, offerOutOfRangeMessage } = await loadEsm('../js/accept-price.mjs');

assert.equal(offerOutOfRangeMessage(160, 500), 'El precio debe estar entre L. 112 y L. 400.');
assert.equal(offerOutOfRangeMessage(160, 100), 'El precio debe estar entre L. 112 y L. 400.');
assert.equal(offerOutOfRangeMessage(160, 160), '');

const now = 10_000;
const trip = {
    priceNum: 80,
    suggestedPriceNum: 100,
    negotiatedPrice: 70,
    negotiatedBy: 'passenger',
    passengerCounterTargetDriverId: 'otro',
    driverBids: {
        otro: { price: 120, passengerCounterPrice: 70, passengerCounterAt: now },
        libre: { price: 110, passengerCounterPrice: 95, passengerCounterAt: now },
    },
};

assert.equal(resolveDriverAcceptPrice(trip, 'libre', now).priceNum, 95);
assert.equal(resolveDriverAcceptPrice(trip, 'libre', now).source, 'counter');

const pending = {
    priceNum: 80,
    suggestedPriceNum: 100,
    negotiatedPrice: 70,
    negotiatedBy: 'passenger',
    passengerCounterTargetDriverId: 'otro',
    driverBids: { libre: { price: 110 } },
};
assert.equal(resolveDriverAcceptPrice(pending, 'libre', now).priceNum, 80);
assert.equal(resolveDriverAcceptPrice(pending, 'libre', now).source, 'published');

const expired = {
    ...trip,
    driverBids: {
        ...trip.driverBids,
        libre: { price: 110, passengerCounterPrice: 95, passengerCounterAt: now - 5 * 60 * 1000 },
    },
};
assert.equal(resolveDriverAcceptPrice(expired, 'libre', now).priceNum, 80);
assert.equal(resolveDriverAcceptPrice(expired, 'libre', now).source, 'published');

const noBid = { ...trip, driverBids: { otro: trip.driverBids.otro } };
assert.equal(resolveDriverAcceptPrice(noBid, 'libre', now).priceNum, 80);
assert.equal(resolveDriverAcceptPrice(noBid, 'libre', now).source, 'published');

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /resolveDriverAcceptPrice\(t, currentUser\.uid\)/);
assert.match(app, /offerOutOfRangeMessage/);
assert.match(app, /finishPassengerCounterUi/);
assert.doesNotMatch(app, /priceNum = parseFloat\(t\.negotiatedPrice\)/);
assert.equal((app.match(/driverAcceptQuote\(t/g) || []).length, 3);
assert.doesNotMatch(app, /acceptPriceNum = hasPassengerCounter/);

console.log('ok');
