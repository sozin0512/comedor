import test from 'node:test';
import assert from 'node:assert/strict';
import { clampOffer, negotiationAllowed, placeDriverBid, placePassengerCounter, takeDriverBid } from '../src/trip-logic.js';

const trip = {
    id: 't1', status: 'pending', clientId: 'pax', negotiationEnabled: true,
    suggestedPriceNum: 100, priceNum: 80, serviceType: 'moto',
};

test('el mínimo es el 70% del sugerido', () => {
    assert.equal(clampOffer(100, 70).ok, true);
    assert.equal(clampOffer(100, 69).ok, false);
    assert.equal(clampOffer(100, 250).ok, true);
    assert.equal(clampOffer(100, 251).ok, false);
});

test('oferta, contraoferta y precio acordado', () => {
    assert.equal(negotiationAllowed(trip), true);
    assert.equal(negotiationAllowed({ ...trip, birthdayFree: true }), false);
    assert.equal(negotiationAllowed({ ...trip, paymentMethod: 'saldo' }), false);
    const bid = placeDriverBid(trip, { uid: 'drv' }, { price: 90, name: 'Carlos', vehicleType: 'moto' }, 1000);
    assert.equal(bid.driverBids.drv.price, 90);
    assert.equal(bid.driverBids.drv.vehicleType, 'moto');
    const counter = placePassengerCounter(bid, { uid: 'pax' }, 'drv', 85, 2000);
    assert.equal(counter.driverBids.drv.passengerCounterPrice, 85);
    assert.throws(() => takeDriverBid(counter, { uid: 'pax' }, 'drv', 3000));
    const agreed = takeDriverBid(bid, { uid: 'pax' }, 'drv', 3000);
    assert.equal(agreed.status, 'accepted');
    assert.equal(agreed.priceNum, 90);
    assert.equal(agreed.driverId, 'drv');
});
