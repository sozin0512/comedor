import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptTrip, clampOffer, negotiationAllowed, placeDriverBid, placePassengerCounter, takeDriverBid } from '../src/trip-logic.js';

const trip = {
    id: 't1', status: 'pending', clientId: 'pax', negotiationEnabled: true,
    suggestedPriceNum: 100, priceNum: 80, serviceType: 'moto',
};

test('el mínimo es el 70% del sugerido', () => {
    assert.equal(clampOffer(100, 70).ok, true);
    assert.equal(clampOffer(100, 69).ok, false);
    assert.equal(clampOffer(100, 250).ok, true);
    assert.equal(clampOffer(100, 251).ok, false);
    assert.equal(clampOffer(160, 500).message, 'El precio debe estar entre L. 112 y L. 400.');
    assert.equal(clampOffer(160, 100).message, 'El precio debe estar entre L. 112 y L. 400.');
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
    assert.equal(String(agreed.pin).length, 4);
    assert.equal(agreed.driverName, 'Carlos');
});

test('aceptar no usa la contraoferta de otro conductor ni el precio del cliente', () => {
    const now = 10_000;
    const shared = {
        ...trip,
        driverBids: {
            otro: { driverId: 'otro', price: 120, passengerCounterPrice: 70, passengerCounterAt: now },
        },
        negotiatedPrice: 70,
        negotiatedBy: 'passenger',
        passengerCounterTargetDriverId: 'otro',
    };
    const taken = acceptTrip(shared, { uid: 'libre' }, { priceNum: 1, negotiatedPrice: 1, price: 'L. 1' }, null, now);
    assert.equal(taken.priceNum, 80);
    assert.equal(taken.negotiatedPrice, null);

    const mine = {
        ...trip,
        driverBids: {
            libre: { driverId: 'libre', price: 110, passengerCounterPrice: 95, passengerCounterAt: now },
            otro: { driverId: 'otro', price: 120, passengerCounterPrice: 70, passengerCounterAt: now },
        },
        negotiatedPrice: 70,
        passengerCounterTargetDriverId: 'otro',
    };
    const withCounter = acceptTrip(mine, { uid: 'libre' }, { priceNum: 15 }, null, now);
    assert.equal(withCounter.priceNum, 95);
    assert.equal(withCounter.negotiatedBy, 'agreed');

    const pendingOffer = {
        ...trip,
        driverBids: { libre: { driverId: 'libre', price: 110, at: now } },
        negotiatedPrice: 70,
        negotiatedBy: 'passenger',
        passengerCounterTargetDriverId: 'otro',
    };
    const whileWaiting = acceptTrip(pendingOffer, { uid: 'libre' }, { priceNum: 110 }, null, now);
    assert.equal(whileWaiting.priceNum, 80);
    assert.equal(whileWaiting.negotiatedPrice, null);

    const expired = {
        ...trip,
        driverBids: {
            libre: { driverId: 'libre', price: 110, passengerCounterPrice: 95, passengerCounterAt: now - 5 * 60 * 1000 },
        },
    };
    const afterExpiry = acceptTrip(expired, { uid: 'libre' }, { priceNum: 110 }, null, now);
    assert.equal(afterExpiry.priceNum, 80);

    const wildCounter = {
        ...trip,
        driverBids: { libre: { driverId: 'libre', price: 110, passengerCounterPrice: 400, passengerCounterAt: now } },
    };
    assert.throws(() => acceptTrip(wildCounter, { uid: 'libre' }, { priceNum: 400 }, null, now), (err) => err.status === 400);
});
