/**
 * Staff cancela por D1; Firestore solo si el viaje no está en el Worker.
 *   node scripts/test-staff-cancel-d1.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const {
    STAFF_CANCELLABLE_STATUSES,
    tripExistsInD1,
    cancelStaffTripPreferCloud,
    staffCancelErrorMessage,
    isQuotaError,
    markStaffCancelledTrip,
} = await loadEsm('../js/staff-cancel-trip.mjs');

assert.deepEqual(STAFF_CANCELLABLE_STATUSES, ['pending', 'accepted', 'in_progress', 'scheduled', 'verifying']);
assert.equal(tripExistsInD1({ id: 't_abc', backend: 'd1' }), true);
assert.equal(tripExistsInD1({ id: 't_abc' }), true);
assert.equal(tripExistsInD1({ id: 'legacy1' }), false);
assert.equal(tripExistsInD1({ id: 'legacy1' }, { isCloud: () => true }), true);

const cloudTrip = { id: 't_live', backend: 'd1', status: 'pending', clientId: 'pax' };
let cancelCalls = 0;
const cloudOk = {
    enabled: () => true,
    isCloud: (id) => id === 't_live',
    cancel: async (id, trip, extra) => {
        cancelCalls += 1;
        assert.equal(id, 't_live');
        assert.equal(extra.asStaff, true);
        assert.equal(extra.reason, 'telefono');
        return { ...trip, status: 'cancelled', cancelledByStaff: true };
    },
};
const d1 = await cancelStaffTripPreferCloud({ trip: cloudTrip, reason: 'telefono', cloud: cloudOk });
assert.equal(d1.via, 'd1');
assert.equal(d1.trip.status, 'cancelled');
assert.equal(cancelCalls, 1);

const cloudFail = {
    enabled: () => true,
    isCloud: () => true,
    cancel: async () => {
        const err = new Error('Este viaje ya no se puede cancelar.');
        err.status = 403;
        err.code = 'permission-denied';
        throw err;
    },
};
await assert.rejects(
    () => cancelStaffTripPreferCloud({ trip: cloudTrip, reason: '', cloud: cloudFail }),
    (err) => err.status === 403,
);

const cloudMissing = {
    enabled: () => true,
    isCloud: () => false,
    cancel: async () => {
        const err = new Error('El viaje no existe.');
        err.status = 404;
        err.code = 'not-found';
        throw err;
    },
    lookup: async () => ({ trip: null, missing: true }),
};
const legacy = await cancelStaffTripPreferCloud({
    trip: { id: 'legacyTrip', status: 'accepted', clientId: 'pax' },
    reason: '',
    cloud: cloudMissing,
});
assert.equal(legacy.via, 'firestore');

assert.equal(staffCancelErrorMessage({ message: 'No participas en este viaje.' }), 'No participas en este viaje.');
assert.equal(isQuotaError({ status: 429, message: 'Quota exceeded' }), true);
assert.equal(markStaffCancelledTrip({ id: 't1' }, { reason: 'x', role: 'admin' }).cancelledByRole, 'admin');

const panel = fs.readFileSync(new URL('../js/ops-viajes-panel.js', import.meta.url), 'utf8');
assert.match(panel, /cancelStaffTripPreferCloud/);
assert.match(panel, /hrTripCloud/);
assert.match(panel, /markCancelledOnBoard/);
assert.match(panel, /result\.via === 'd1'/);
assert.match(panel, /viajes viejos|Firestore únicamente|callFn\('cancelTrip'/);

const classic = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(classic, /cancelStaffTripPreferCloud/);
assert.match(classic, /STAFF_CANCELLABLE_STATUSES/);
assert.match(classic, /staffCancelErrorMessage/);

const orders = fs.readFileSync(new URL('../js/ops-store-orders.js', import.meta.url), 'utf8');
assert.match(orders, /cancelStaffTripPreferCloud/);
assert.match(orders, /isQuotaError/);
assert.match(orders, /staffCancelledTripIds/);

const cloudSrc = fs.readFileSync(new URL('../js/trip-cloud.js', import.meta.url), 'utf8');
assert.match(cloudSrc, /asStaff/);
assert.match(cloudSrc, /body.reason/);

console.log('ok');
