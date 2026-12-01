/**
 * Cotización OSRM y ajuste al final.
 * node --import ./scripts/import-query-register.mjs scripts/test-osrm-fare.mjs
 */
import {
    osrmRouteUrl, parseOsrmRoute, straightRoute, quoteMeterFare, settleTripFare,
    drivenSegmentMeters, destinationMoved, STRAIGHT_FACTOR
} from '../js/osrm-fare.js';

let failed = 0;
function eq(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) {
        failed += 1;
        console.error('FAIL', name, '\n  got ', actual, '\n  want', expected);
    } else console.log('PASS', name);
}

const url = osrmRouteUrl('https://router.project-osrm.org', { lat: 14.45, lng: -87.64 }, { lat: 14.46, lng: -87.65 });
eq('orden lon,lat', url.includes('/-87.64,14.45;-87.65,14.46'), true);
eq('overview false', url.includes('overview=false'), true);

const parsed = parseOsrmRoute({
    code: 'Ok',
    routes: [{ distance: 2800, duration: 420, geometry: { coordinates: [[-87.64, 14.45], [-87.65, 14.46]] } }]
}, { lat: 14.45, lng: -87.64 }, { lat: 14.46, lng: -87.65 });
eq('osrm km', Math.round(parsed.distanceMeters / 100) / 10, 2.8);
eq('osrm no es estimado', parsed.estimated, false);

const line = straightRoute({ lat: 14.45, lng: -87.64 }, { lat: 14.46, lng: -87.63 });
eq('respaldo marcado', line.estimated === true && line.quoteSource === 'straight', true);
eq('factor 1.35', line.distanceMeters > 0, true);

const meter = quoteMeterFare({ base: 0, perKm: 19, perMinute: 0, km: 2.8, minutes: 7, minFare: 40 });
eq('base + km sobre el mínimo', meter.price, 53.2);
const floored = quoteMeterFare({ base: 0, perKm: 19, km: 1, minFare: 40 });
eq('mínima', floored.price, 40);
eq('mínima marcada', floored.minApplied, true);
const fixed = quoteMeterFare({ base: 0, perKm: 19, km: 10, minFare: 40, fixedPrice: 80 });
eq('fija gana', fixed.price, 80);

const honor = settleTripFare({ quotedPrice: 53.2, quotedKm: 2.8, actualKm: 3.0, minFare: 40 });
eq('se honra si no pasa 15%', honor.honored, true);
eq('precio cotizado', honor.price, 53.2);
const over = settleTripFare({
    quotedPrice: 53.2, quotedKm: 2.8, actualKm: 4, actualMinutes: 12,
    base: 0, perKm: 19, minFare: 40
});
eq('recalcula si pasa 15%', over.honored, false);
eq('nuevo precio', over.price, 76);
const moved = settleTripFare({
    quotedPrice: 53.2, quotedKm: 2.8, actualKm: 2.8, destChanged: true,
    base: 0, perKm: 19, minFare: 40
});
eq('destino nuevo', moved.reason.includes('destino'), true);

const a = { lat: 14.45, lng: -87.64, at: 0, accuracy: 10 };
const b = { lat: 14.451, lng: -87.64, at: 3000, accuracy: 10 };
eq('tramo gps', drivenSegmentMeters(a, b) > 50 && drivenSegmentMeters(a, b) < 200, true);
eq('salto rápido', drivenSegmentMeters(a, { lat: 14.7, lng: -87.64, at: 3000, accuracy: 10 }), null);
eq('precisión mala', drivenSegmentMeters(a, { ...b, accuracy: 120 }), null);
eq('destino se movió', destinationMoved({ lat: 14.45, lng: -87.64 }, { lat: 14.46, lng: -87.65 }), true);
eq('factor', STRAIGHT_FACTOR, 1.35);

if (failed) {
    console.error(failed, 'fallaron');
    process.exit(1);
}
console.log('ok');
