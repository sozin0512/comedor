import test from 'node:test';
import assert from 'node:assert/strict';
import { recordTripView } from '../src/trip-logic.js';

const now = 1_000_000;
const trip = {
    id: 't1', status: 'pending', clientId: 'pax', viewedBy: {}, serviceType: 'auto',
};

test('el conductor que mira queda en el viaje y el pasajero no', () => {
    const seen = recordTripView(trip, { uid: 'drv' }, { name: 'Carlos', vehicleType: 'auto', lat: 14.1, lng: -87.2 }, now);
    assert.equal(seen.viewedBy.drv.name, 'Carlos');
    assert.equal(seen.viewedBy.drv.vehicleType, 'auto');
    assert.equal(seen.viewedBy.drv.lastViewedAt, now);
    assert.equal(seen.viewedBy.drv.viewedAt, now);
    const again = recordTripView(seen, { uid: 'drv' }, { name: 'Carlos' }, now + 10_000);
    assert.equal(again.viewedBy.drv.viewedAt, now);
    assert.equal(again.viewedBy.drv.lastViewedAt, now + 10_000);
    assert.throws(() => recordTripView(trip, { uid: 'pax' }, { name: 'Ana' }, now), (err) => err.status === 403);
});

test('una mirada vieja se poda y no borra a quien sigue', () => {
    const withOld = {
        ...trip,
        viewedBy: {
            viejo: { driverId: 'viejo', name: 'Luis', lastViewedAt: now - 60_000, viewedAt: now - 80_000 },
        },
    };
    const next = recordTripView(withOld, { uid: 'nuevo' }, { name: 'Ana', vehicleType: 'moto' }, now);
    assert.equal(next.viewedBy.viejo, undefined);
    assert.equal(next.viewedBy.nuevo.name, 'Ana');
});
