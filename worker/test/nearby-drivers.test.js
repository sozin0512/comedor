import test from 'node:test';
import assert from 'node:assert/strict';
import { coordsFromBody, nearbyDriverFromRow, dedupeNearby, normalizeVehicleType } from '../src/nearby-drivers.js';
import { deviceFromBody, statusFromBody } from '../src/push-directory.js';

test('null no se vuelve 0,0', () => {
    assert.equal(coordsFromBody({ lat: null, lng: null }), null);
    assert.equal(coordsFromBody({}), null);
    assert.equal(coordsFromBody({ lat: 0, lng: 0 }), null);
    const ok = coordsFromBody({ lat: 13.3, lng: -87.19 });
    assert.equal(ok.lat, 13.3);
    const row = deviceFromBody('u', { token: 't'.repeat(30), role: 'driver', lat: null, lng: null }, 1000);
    assert.equal(row.lat, null);
    assert.equal(row.loc_updated_at, 0);
    assert.equal(row.has_loc, false);
    const patch = statusFromBody({ online: true, lat: null, lng: null }, 1000);
    assert.equal(patch.lat, undefined);
    assert.equal(patch.loc_updated_at, undefined);
});

test('el mapa solo ve motos en línea, aprobadas y frescas', () => {
    const now = 1_000_000;
    const base = {
        uid: 'm1', role: 'driver', online: 1, restricted: 0, approval_status: 'approved',
        vehicle_type: 'motocicleta', lat: 13.3, lng: -87.19, loc_updated_at: now - 10_000,
        display_name: 'Cecilio', zone_id: 'choluteca',
    };
    const moto = nearbyDriverFromRow(base, now);
    assert.equal(moto.vehicleType, 'moto');
    assert.equal(moto.name, 'Cecilio');
    assert.equal(nearbyDriverFromRow({ ...base, online: 0 }, now), null);
    assert.equal(nearbyDriverFromRow({ ...base, approval_status: 'pending' }, now), null);
    assert.equal(nearbyDriverFromRow({ ...base, restricted: 1 }, now), null);
    assert.equal(nearbyDriverFromRow({ ...base, loc_updated_at: now - 4 * 60 * 1000 }, now), null);
    assert.equal(nearbyDriverFromRow({ ...base, lat: 0, lng: 0 }, now), null);
    assert.equal(normalizeVehicleType('camion'), 'camion');
    const list = dedupeNearby([
        base,
        { ...base, loc_updated_at: now - 1000, vehicle_type: 'moto' },
    ], now);
    assert.equal(list.length, 1);
    assert.equal(list[0].vehicleType, 'moto');
});
