/**
 * Con las tarifas vigentes, el viaje de referencia en San Pedro Sula.
 *   node --import ./scripts/import-query-register.mjs scripts/test-fixed-fares-quote.mjs
 *
 * El usuario citó ~8.39 km → L 133.91 Económico y L 78.91 Moto.
 * calculateServiceFare redondea a centavos: base + km × perKm.
 * 8.39 × 15.97 = 133.9883 → L 133.99
 * 8.39 × 9.41  = 78.9499  → L 78.95
 * Los montos L 133.91 / L 78.91 salen con 8.3853 km, el mismo viaje que
 * con la tarifa vieja (37+22 / 20+18) daba ~L 221.48 / L 170.93.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';

globalThis.window = globalThis.window || {};

const { DEFAULT_FIXED_FARES_CONFIG, setFixedFaresConfig } = await import('../js/route-fixed-fares.js');
const { calculateServiceFare } = await import('../js/service-types.js');
const { quoteCategoryFare } = await import('../js/ride-category-offer.js');

setFixedFaresConfig(DEFAULT_FIXED_FARES_CONFIG);

assert.equal(DEFAULT_FIXED_FARES_CONFIG.minFare, 33.63);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.minFareMoto, false);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.minFareVipAllCities, true);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.nightSurchargeEnabled, false);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.nightPercent, 25);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.dayHourStart, 5);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.dayHourEnd, 18);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.serviceRates.auto.base, 0);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.serviceRates.auto.perKm, 15.97);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.serviceRates.moto.perKm, 9.41);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.serviceRates.taxi.perKm, 7);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.serviceRates.delivery.perKm, 10);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.categoryUplifts.taxi_vip, 14.98);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.routes.find((r) => r.id === 'golf_airport').price, 400);
assert.equal(DEFAULT_FIXED_FARES_CONFIG.places.find((p) => p.id === 'siguatepeque').fixedPrice, 700);

const kmExact = 8.39;
const eco839 = calculateServiceFare('auto', kmExact, null, { passengers: 1, rideCategory: 'economico' });
const moto839 = calculateServiceFare('moto', kmExact, null, { passengers: 1, rideCategory: 'moto' });
assert.equal(eco839, 133.99);
assert.equal(moto839, 78.95);
assert.equal(quoteCategoryFare(DEFAULT_FIXED_FARES_CONFIG.serviceRates, 'economico', kmExact), 133.99);

const kmRef = 8.3853;
const eco = calculateServiceFare('auto', kmRef, null, { passengers: 1, rideCategory: 'economico' });
const moto = calculateServiceFare('moto', kmRef, null, { passengers: 1, rideCategory: 'moto' });
assert.equal(eco, 133.91);
assert.equal(moto, 78.91);

const version = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url), 'utf8'));
assert.equal(version.version, '2026.10.26.181');

console.log('ok', { kmExact, eco839, moto839, kmRef, eco, moto });
