import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../src/handler.js';
import { deviceFromBody, statusFromBody } from '../src/push-directory.js';
import { countRideSupply, supplyFromRows } from '../src/ride-supply.js';
import { pickRecipients } from '../src/trip-alerts.js';
import { driversFromDeviceRows } from '../src/push-directory.js';

const now = Date.now();
const TOKEN = 'tok-android-supply-abcdefghijklmnopqrstuvwxyz';

test('la categoría sugerida se guarda al registrar y al actualizar', () => {
    const row = deviceFromBody('drv', {
        token: TOKEN, role: 'driver', vehicleType: 'auto', suggestedCategory: 'Confort',
    }, now);
    assert.equal(row.suggested_category, 'confort');
    const patch = statusFromBody({ suggestedCategory: 'familiar' }, now);
    assert.equal(patch.suggested_category, 'familiar');
});

test('cuenta conductores aprobados aunque estén fuera de línea', () => {
    const rows = [
        { uid: 'm1', role: 'driver', restricted: 0, approval_status: 'approved', zone_id: 'comayagua', city_id: 'comayagua', vehicle_type: 'moto', online: 0 },
        { uid: 'c1', role: 'driver', restricted: 0, approval_status: 'approved', zone_id: 'comayagua', vehicle_type: 'auto', suggested_category: 'confort', online: 0 },
        { uid: 'c1', role: 'driver', restricted: 0, approval_status: 'approved', zone_id: 'comayagua', vehicle_type: 'auto', suggested_category: 'confort', online: 0 },
        { uid: 'c2', role: 'driver', restricted: 0, approval_status: '', zone_id: 'comayagua', vehicle_type: 'taxi_vip', suggested_category: '', online: 1 },
        { uid: 'off', role: 'driver', restricted: 0, approval_status: 'pending', zone_id: 'comayagua', vehicle_type: 'auto', online: 1 },
        { uid: 'ban', role: 'driver', restricted: 1, approval_status: 'approved', zone_id: 'comayagua', vehicle_type: 'auto', online: 1 },
        { uid: 'far', role: 'driver', restricted: 0, approval_status: 'approved', zone_id: 'tegucigalpa', vehicle_type: 'auto', suggested_category: 'vip', online: 1 },
    ];
    const supply = supplyFromRows(rows, 'comayagua');
    assert.equal(supply.known, true);
    assert.equal(supply.total, 3);
    assert.equal(supply.counts.moto, 1);
    assert.equal(supply.counts.car, 2);
    assert.equal(supply.counts.confort, 1);
    assert.equal(supply.categorizedCarDrivers, 1);
    assert.equal(countRideSupply([]).known, false);
});

test('un conductor fuera de línea igual recibe el aviso de la categoría', () => {
    const drivers = driversFromDeviceRows([
        deviceFromBody('drv', {
            token: TOKEN, role: 'driver', online: false, zoneId: 'comayagua',
            vehicleType: 'auto', approvalStatus: 'approved', suggestedCategory: 'confort',
        }, now),
    ], now);
    const picked = pickRecipients({
        serviceType: 'auto', serviceZoneId: 'comayagua', rideCategory: 'economico',
    }, drivers);
    assert.deepEqual(picked.cityList, ['drv']);
    const confortDrivers = driversFromDeviceRows([
        deviceFromBody('drv', {
            token: TOKEN, role: 'driver', online: false, zoneId: 'comayagua',
            vehicleType: 'auto', approvalStatus: 'approved',
        }, now),
    ], now).map((entry) => ({
        ...entry,
        user: { ...entry.user, vehicleYear: 2018, hasAC: true, seats: 4 },
    }));
    const confort = pickRecipients({
        serviceType: 'auto', serviceZoneId: 'comayagua', rideCategory: 'confort',
    }, confortDrivers);
    assert.deepEqual(confort.cityList, ['drv']);
});

test('GET /v1/supply pide sesión y no exige que el conductor esté en línea', async () => {
    const handler = createHandler({
        config: {
            origins: ['https://honduraite.com'],
            appId: 'app',
            publicUrl: 'https://pub.example',
            uploadExpires: 60,
            readExpires: 60,
        },
        verifyIdToken: async (token) => {
            if (token !== 'ok') throw new Error('bad');
            return { uid: 'pax' };
        },
        rideSupply: async (zoneId) => supplyFromRows([
            { uid: 'c1', role: 'driver', restricted: 0, approval_status: 'approved', zone_id: zoneId, vehicle_type: 'auto', suggested_category: 'vip', online: 0 },
        ], zoneId),
    });
    const denied = await handler(new Request('https://w/v1/supply?zoneId=comayagua'));
    assert.equal(denied.status, 401);
    const ok = await handler(new Request('https://w/v1/supply?zoneId=comayagua', {
        headers: { Authorization: 'Bearer ok', Origin: 'https://honduraite.com' },
    }));
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.counts.car, 1);
    assert.equal(body.counts.vip, 1);
    assert.equal(body.total, 1);
});
