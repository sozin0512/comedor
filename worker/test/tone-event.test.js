import test from 'node:test';
import assert from 'node:assert/strict';
import { toneEventForTrip, toneEventForWinningBid } from '../src/tone-event.js';
import { pushDataFor } from '../src/trip-alerts.js';
import { staffTripPush } from '../src/staff-trip-alert.js';

test('cada servicio manda su tono y el auto sigue en driver_offer', () => {
    assert.equal(toneEventForTrip({ serviceType: 'auto' }), 'driver_offer');
    assert.equal(toneEventForTrip({ serviceType: 'taxi' }), 'driver_offer');
    assert.equal(toneEventForTrip({ serviceType: 'moto' }), 'moto_offer');
    assert.equal(toneEventForTrip({ serviceType: 'delivery' }), 'delivery_offer');
    assert.equal(toneEventForTrip({ serviceType: 'delivery', storeOrderId: 'ord1' }), 'store_delivery_offer');
    assert.equal(toneEventForTrip({ serviceType: 'delivery' }, { boost: false }), 'delivery_offer');
    assert.equal(toneEventForTrip({ serviceType: 'flete_paila' }), 'freight');
    assert.equal(toneEventForTrip({ serviceType: 'flete_camion' }), 'freight');
    assert.equal(toneEventForTrip({ serviceType: 'freight' }), 'freight');
    assert.equal(toneEventForTrip({ serviceType: 'grua' }), 'tow_offer');
    assert.equal(toneEventForTrip({ serviceType: 'tow' }), 'tow_offer');
    assert.equal(toneEventForTrip({ serviceType: 'moto' }, { boost: true }), 'trip_price_boost');
    assert.equal(toneEventForWinningBid(), 'driver_bid_chosen');
});

test('el push de oferta lleva el toneEvent del servicio', () => {
    assert.equal(pushDataFor('t1', { serviceType: 'moto' }, 'd1', false).toneEvent, 'moto_offer');
    assert.equal(pushDataFor('t1', { serviceType: 'delivery' }, 'd1', false).toneEvent, 'delivery_offer');
    assert.equal(pushDataFor('t1', { serviceType: 'delivery' }, 'd1', true).toneEvent, 'store_delivery_offer');
    assert.equal(pushDataFor('t1', { serviceType: 'flete_camion' }, 'd1', false).toneEvent, 'freight');
    assert.equal(pushDataFor('t1', { serviceType: 'grua' }, 'd1', false).toneEvent, 'tow_offer');
    assert.equal(pushDataFor('t1', { serviceType: 'auto' }, 'd1', false).toneEvent, 'driver_offer');
    assert.equal(pushDataFor('t1', { serviceType: 'taxi' }, 'd1', false).toneEvent, 'driver_offer');
});

test('supervisión y pedido de tienda conservan su tono', () => {
    assert.equal(staffTripPush('t1', { serviceType: 'auto', origin: 'Parque', price: 'L. 80' }).data.toneEvent, 'staff_trip');
});
