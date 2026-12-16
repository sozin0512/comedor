/**
 * GENERADO por worker/scripts/extract-trip-alert-rules.mjs — no editar a mano.
 * Copia textual de las reglas de avisos de viaje de functions/index.js (Cloud Functions),
 * para que el Worker elija conductores y arme el aviso igual que el servidor viejo.
 */
/* eslint-disable */
const process = { env: {} };
import __fn_zone_departments from '../../functions/zone-departments.js';
import __fn_us_zone_departments from '../../functions/us-zone-departments.js';
import __fn_hn_city_centers from '../../functions/hn-city-centers.js';
import __fn_store_delivery_rotation from '../../functions/store-delivery-rotation.js';

const isStoreDeliveryTrip = __fn_store_delivery_rotation.isStoreDeliveryTrip;
const PUSH_ICON = `https://${process.env.GCLOUD_PROJECT || 'comedor-86278'}.web.app/icons/icon-192.png`;

const PUSH_SITE = 'https://honduraite.com';

function absolutePushClickUrl(path) {
    const raw = String(path || '/');
    try {
        if (/^https:\/\//i.test(raw)) return raw;
        return new URL(raw, PUSH_SITE).toString();
    } catch (_) {
        return `${PUSH_SITE}/`;
    }
}

const ZONE_DEPARTMENT = {
    ...__fn_zone_departments,
    ...__fn_us_zone_departments
};

const HN_CITY_CENTERS = __fn_hn_city_centers;

const NEARBY_CITY_SPILL_KM = 80;

function getDepartmentForZone(zoneId) {
    if (!zoneId) return null;
    return ZONE_DEPARTMENT[String(zoneId)] || null;
}

function sameDepartment(zoneA, zoneB) {
    const a = getDepartmentForZone(zoneA);
    const b = getDepartmentForZone(zoneB);
    if (!a || !b) return false;
    return a === b;
}

const SAME_METRO_GROUPS = [
    ['tegucigalpa', 'comayaguela']
];

function zonesAreSameMetro(zoneA, zoneB) {
    const a = String(zoneA || '').toLowerCase();
    const b = String(zoneB || '').toLowerCase();
    if (!a || !b) return false;
    if (a === b) return true;
    return SAME_METRO_GROUPS.some((g) => g.includes(a) && g.includes(b));
}

function getHnCityCenter(zoneId) {
    if (!zoneId) return null;
    const id = String(zoneId).toLowerCase();
    return HN_CITY_CENTERS.find((c) => String(c.id).toLowerCase() === id) || null;
}

function cityCenterDistanceKm(zoneA, zoneB) {
    const a = getHnCityCenter(zoneA);
    const b = getHnCityCenter(zoneB);
    if (!a || !b || a.lat == null || b.lat == null) return Infinity;
    return haversineKm(Number(a.lat), Number(a.lng), Number(b.lat), Number(b.lng));
}

function driverNewTripAlertTier(userData, loc, trip) {
    const tripZone = resolveTripZoneId(trip);
    if (!tripZone) return 'city';
    if (driverIsInTripCity(userData, loc, trip)) return 'city';

    const driverZone = userData?.serviceZoneId || userData?.cityId
        || loc?.serviceZoneId || loc?.cityId || null;
    if (driverZone) {
        if (!sameDepartment(driverZone, tripZone)) return null;
        const dist = cityCenterDistanceKm(driverZone, tripZone);
        if (!Number.isFinite(dist) || dist === Infinity) return 'nearby';
        if (dist <= NEARBY_CITY_SPILL_KM) return 'nearby';
        return null;
    }

    if (
        loc?.lat != null && loc?.lng != null
        && trip.originLat != null && trip.originLng != null
    ) {
        const d = haversineKm(
            Number(trip.originLat), Number(trip.originLng),
            Number(loc.lat), Number(loc.lng)
        );
        const cityKm = getCityCoverageKm(tripZone);
        const limit = Math.max(cityKm, NEARBY_CITY_SPILL_KM);
        if (!Number.isFinite(d) || d > limit) return null;
        const gpsCity = findNearestHnCity(loc.lat, loc.lng);
        if (gpsCity?.id && gpsCity.department && !sameDepartment(gpsCity.id, tripZone)) return null;
        return d <= cityKm ? 'city' : 'nearby';
    }
    return null;
}

const CITY_COVERAGE_KM = {
    comayagua: 18,
    siguatepeque: 14,
    tegucigalpa: 22,
    comayaguela: 22,
    'san-pedro-sula': 22,
    choloma: 16,
    'la-ceiba': 18,
    'la-lima': 14,
    danli: 14,
    choluteca: 16,
    'santa-rosa-copan': 12,
    roatan: 12,
    utila: 10,
    talanga: 12,
    'valle-angeles': 10,
    'la-paz': 14,
    // Alrededores Comayagua / Francisco Morazán (pueblos sin flota propia)
    lepaterique: 12,
    'villa-de-san-antonio': 12,
    ajuterique: 12,
    lejamani: 12,
    'san-sebastian': 12
};

const ONLINE_STALE_MS = 45 * 60 * 1000; // 45 min — no sacar de ofertas si minimizan WhatsApp/otra app

function getCityCoverageKm(zoneId) {
    if (zoneId && CITY_COVERAGE_KM[zoneId] != null) return CITY_COVERAGE_KM[zoneId];
    if (zoneId && String(zoneId).startsWith('us-')) return 32;
    return 14;
}

function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findNearestHnCity(lat, lng) {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return null;
    let best = null;
    let bestDist = Infinity;
    for (const c of HN_CITY_CENTERS) {
        const d = haversineKm(Number(lat), Number(lng), c.lat, c.lng);
        if (d < bestDist) {
            best = c;
            bestDist = d;
        }
    }
    return best ? { ...best, distanceKm: bestDist } : null;
}

function resolveTripZoneId(trip) {
    const declared = trip?.serviceZoneId || trip?.cityId || null;
    const fromWa = trip?.createdVia === 'whatsapp' || trip?.staffCreatedBy === 'whatsapp-assistant';
    if (!fromWa) return declared;
    const nearest = findNearestHnCity(trip.originLat, trip.originLng);
    return nearest?.id || declared;
}

function storeDeliveryChoice(t) {
    const v = String(t?.deliveryVehicle || t?.deliveryDetails?.deliveryVehicle || '').toLowerCase();
    if (v === 'auto' || v === 'carro' || v === 'car') return 'auto';
    if (v === 'moto') return 'moto';
    const allowed = Array.isArray(t?.allowedDriverVehicles) ? t.allowedDriverVehicles.map((x) => String(x).toLowerCase()) : [];
    if (allowed.length === 1 && (allowed[0] === 'moto' || allowed[0] === 'auto')) return allowed[0];
    return 'both';
}

function requiredVehicleTypesForTrip(t) {
    const svc = String(t?.serviceType || 'auto').toLowerCase();
    if (svc === 'delivery' && isStoreDeliveryTrip(t)) {
        const choice = storeDeliveryChoice(t);
        if (choice === 'moto') return ['moto'];
        if (choice === 'auto') return ['auto'];
        return ['moto', 'auto'];
    }
    const one = requiredVehicleTypeForTrip(svc);
    return one ? [one] : [];
}

function requiredVehicleTypeForTrip(tripServiceType) {
    const trip = tripServiceType || 'auto';
    if (isFreightService(trip)) return requiredFreightVehicleType(trip);
    if (trip === 'grua') return 'grua';
    return requiredRideVehicleType(trip);
}

function isDriverOnline(loc) {
    if (!loc || loc.online === false) return false;
    const updated = loc.updatedAt || 0;
    return Date.now() - updated <= ONLINE_STALE_MS;
}

function isFreightService(type) {
    return type === 'flete_paila' || type === 'flete_camion';
}

function requiredFreightVehicleType(tripServiceType) {
    if (tripServiceType === 'flete_paila') return 'paila';
    if (tripServiceType === 'flete_camion') return 'camion';
    return null;
}

function normalizeVehicleTypeForMatching(t) {
    const d = (t || 'auto').toLowerCase().trim();
    if (['vip', 'taxi_vip', 'auto'].includes(d)) return 'auto';
    return d;
}

function collectDriverVehicleTypes(userData, loc) {
    const types = new Set();
    const add = (t) => {
        const n = normalizeVehicleTypeForMatching(t);
        if (n) types.add(n);
    };
    add(userData?.vehicleType);
    add(loc?.vehicleType);
    const vehicles = Array.isArray(userData?.vehicles) ? userData.vehicles : [];
    for (const v of vehicles) {
        if (!v) continue;
        if (v.approvalStatus === 'rejected' || v.approvalStatus === 'suspended') continue;
        add(v.type);
    }
    return types;
}

function isDriverForTripPush(userData, loc) {
    const role = String(userData?.role || loc?.role || '').toLowerCase();
    // Zona u online no alcanzan: un cliente o un supervisor con ciudad guardada no es conductor.
    if (['client', 'passenger', 'user', 'customer', 'supervisor', 'admin', 'merchant', 'staff', 'business', 'guest'].includes(role)) {
        return false;
    }
    if (role === 'driver' || role === 'conductor') return true;
    // Rol vacío en filas viejas: hace falta vehículo, no solo la zona.
    if (loc?.vehicleType || userData?.vehicleType || userData?.driverStatus || userData?.activeVehicleId) return true;
    if (Array.isArray(userData?.vehicles) && userData.vehicles.length) return true;
    return false;
}

function isDriverBlockedFromTripPush(userData, loc) {
    const status = String(userData?.approvalStatus || loc?.approvalStatus || '').toLowerCase();
    if (status === 'suspended' || status === 'rejected') return true;
    if (userData?.accountRestricted) return true;
    return false;
}

function driverCanReceiveTripAlert(userData, loc, requiredType) {
    if (!requiredType) return true;
    const required = normalizeVehicleTypeForMatching(requiredType);
    if (collectDriverVehicleTypes(userData, loc).has(required)) return true;
    if (userData?.approvalStatus === 'approved' && normalizeVehicleTypeForMatching(userData?.vehicleType) === required) {
        return true;
    }
    return false;
}

function collectDriverCityIds(userData, loc) {
    return [userData?.serviceZoneId, userData?.cityId, loc?.serviceZoneId, loc?.cityId]
        .filter(Boolean)
        .map((z) => String(z).toLowerCase());
}

function driverIsInTripCity(userData, loc, trip) {
    const tripZone = resolveTripZoneId(trip);
    if (!tripZone) return true;
    const tripCity = String(tripZone).toLowerCase();
    const driverCities = collectDriverCityIds(userData, loc);
    if (driverCities.includes(tripCity)) return true;
    if (driverCities.some((id) => zonesAreSameMetro(id, tripCity))) return true;

    const declaredZone = userData?.serviceZoneId || loc?.serviceZoneId || userData?.cityId || loc?.cityId || null;
    if (declaredZone && !sameDepartment(declaredZone, tripZone)) return false;
    if (declaredZone && zonesAreSameMetro(declaredZone, tripZone)) return true;
    // Otra ciudad del mismo depto. no es "esta ciudad" (el spill se decide aparte).
    if (declaredZone) return false;

    const coverage = Math.max(getCityCoverageKm(tripZone), 16);
    if (
        loc?.lat != null && loc?.lng != null
        && trip.originLat != null && trip.originLng != null
    ) {
        const d = haversineKm(
            Number(trip.originLat), Number(trip.originLng),
            Number(loc.lat), Number(loc.lng)
        );
        if (Number.isFinite(d) && d <= coverage) return true;
    }
    return false;
}

function looksLikeFcmToken(value) {
    return typeof value === 'string' && value.length > 20;
}

const FCM_TOKEN_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;

const FCM_TOKEN_MAX_KEEP = 24;

function fcmTokenMapEntries(raw) {
    if (!raw) return [];
    if (typeof raw === 'string') {
        return looksLikeFcmToken(raw) ? [{ key: raw.replace(/\./g, '_'), token: raw, updatedAt: 0 }] : [];
    }
    if (Array.isArray(raw)) {
        return raw.map((t, i) => {
            const token = typeof t === 'string' ? t : (t?.token || t?.value || '');
            const updatedAt = (t && typeof t === 'object') ? (Number(t.updatedAt) || 0) : 0;
            return { key: String(i), token, updatedAt };
        }).filter((e) => looksLikeFcmToken(e.token));
    }
    if (typeof raw !== 'object') return [];
    return Object.entries(raw).map(([key, entry]) => {
        const token = typeof entry === 'string'
            ? entry
            : (entry?.token || entry?.value || (looksLikeFcmToken(key) ? key.replace(/_/g, '.') : ''));
        const updatedAt = (entry && typeof entry === 'object') ? (Number(entry.updatedAt) || 0) : 0;
        const obj = (entry && typeof entry === 'object') ? entry : {};
        const platform = String(obj.platform || '');
        return {
            key, token, updatedAt, platform,
            model: String(obj.model || ''),
            osVersion: String(obj.osVersion || ''),
            brand: String(obj.brand || ''),
            appVersion: String(obj.appVersion || '')
        };
    }).filter((e) => e.key);
}

const FCM_LITERAL_PREFIX = 'fcmTokens.';

function fcmTokenMapFromDoc(docData) {
    if (!docData || typeof docData !== 'object') return null;
    const out = {};
    let n = 0;
    for (const [k, v] of Object.entries(docData)) {
        if (!k.startsWith(FCM_LITERAL_PREFIX) || !v) continue;
        const key = k.slice(FCM_LITERAL_PREFIX.length);
        if (!key) continue;
        if (typeof v === 'object') out[key] = { ...v, literalField: true };
        else if (typeof v === 'string') out[key] = { token: v, updatedAt: 0, literalField: true };
        n += 1;
    }
    const map = docData.fcmTokens;
    if (map && typeof map === 'object' && !Array.isArray(map)) {
        for (const [k, v] of Object.entries(map)) {
            const prev = out[k];
            const at = (v && typeof v === 'object') ? (Number(v.updatedAt) || 0) : 0;
            if (!prev || at >= (Number(prev.updatedAt) || 0)) out[k] = v;
            n += 1;
        }
    } else if (Array.isArray(map) || typeof map === 'string') {
        for (const e of fcmTokenMapEntries(map)) {
            if (!out[e.key]) out[e.key] = { token: e.token, updatedAt: e.updatedAt || 0 };
            n += 1;
        }
    }
    return n ? out : null;
}

function liveFcmTokenRecordsFromMaps(maps, { maxAgeMs = FCM_TOKEN_MAX_AGE_MS, maxKeep = FCM_TOKEN_MAX_KEEP } = {}) {
    const byToken = new Map();
    for (const raw of maps) {
        for (const e of fcmTokenMapEntries(raw)) {
            if (!looksLikeFcmToken(e.token)) continue;
            const prev = byToken.get(e.token);
            if (!prev || (e.updatedAt || 0) > (prev.updatedAt || 0)) byToken.set(e.token, e);
        }
    }
    const cutoff = Date.now() - maxAgeMs;
    const ranked = [...byToken.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const fresh = ranked.filter((e) => e.updatedAt >= cutoff);
    // Antes, si todos eran viejos (>60 días) se mandaba igual a todos: fallos seguros.
    // Ahora: frescos; si no hay, solo los sin fecha (tokens antiguos sin updatedAt); nunca vencidos.
    const unknownAge = ranked.filter((e) => !(e.updatedAt > 0));
    return (fresh.length ? fresh : unknownAge).slice(0, maxKeep);
}

function requiredRideVehicleType(tripServiceType) {
    const trip = String(tripServiceType || 'auto').toLowerCase();
    if (trip === 'taxi') return 'taxi';
    if (trip === 'auto' || trip === 'vip' || trip === 'taxi_vip') return 'auto';
    if (trip === 'moto' || trip === 'delivery') return 'moto';
    return null;
}

function tripVehicleBadgeLabel(serviceType, tripDoc = null) {
    const trip = String(serviceType || tripDoc?.serviceType || 'auto').toLowerCase();
    if (tripDoc && isStoreDeliveryTrip(tripDoc)) {
        const types = requiredVehicleTypesForTrip(tripDoc);
        if (types.length === 1 && types[0] === 'moto') return '🛍️ Tienda · en MOTO';
        if (types.length === 1 && types[0] === 'auto') return '🛍️ Tienda · en CARRO';
        return '🛍️ Tienda · MOTO o CARRO';
    }
    if (trip === 'moto') return '🏍️ Viaje en MOTO';
    if (trip === 'delivery') return '📦 Envío en MOTO';
    if (trip === 'taxi') return '🚕 Viaje en TAXI tradicional';
    if (trip === 'flete_paila') return '🛻 Flete en PAILA';
    if (trip === 'flete_camion') return '🚛 Flete en CAMIÓN';
    if (trip === 'grua') return '🚨 Servicio de GRÚA';
    return '🚗 Viaje en CARRO · Taxi VIP';
}

const WA_ALERT_CHANNEL_ID = 'hondu_wa_alert_v10';

const HONDU_ICONIC_PUSH_SOUND = 'hondu_iconic';

const HONDU_TEMU_VIBRATE_MS = [0, 500, 80, 500, 80, 600, 100, 800, 80, 1000, 150, 500];

function isHonduRideAlertType(type) {
    return type === 'ride_demand_alert'
        || type === 'trip_offer'
        || type === 'freight_trip_alert'
        || type === 'new_trip_staff'
        // Ofertas de precio al pasajero / contraofertas al conductor (tipo Temu: suenan fuera de la app)
        || type === 'driver_bid'
        || type === 'passenger_counter'
        || type === 'trip_accepted'
        || type === 'trip_arrived'
        || type === 'trip_price_boost'
        || type === 'trip_started'
        || type === 'scheduled_trip_active'
        || type === 'scheduled_reminder'
        || type === 'trip_scheduled_reserved'
        || type === 'staff_created_trip'
        || type === 'push_test'
        // Pedidos de tiendas virtuales (emprendedor / cliente)
        || type === 'store_order'
        || type === 'store_order_update';
}

function resolveAndroidPushAudio() {
    return {
        channelId: WA_ALERT_CHANNEL_ID,
        sound: HONDU_ICONIC_PUSH_SOUND,
        vibrate: HONDU_TEMU_VIBRATE_MS,
        sticky: true,
        forceHigh: true
    };
}

const TRIP_OFFER_PUSH_TTL_S = 3600;

export {
    driverNewTripAlertTier,
    resolveTripZoneId,
    getDepartmentForZone,
    requiredRideVehicleType,
    requiredFreightVehicleType,
    requiredVehicleTypesForTrip,
    isFreightService,
    isDriverOnline,
    isDriverForTripPush,
    isDriverBlockedFromTripPush,
    driverCanReceiveTripAlert,
    tripVehicleBadgeLabel,
    looksLikeFcmToken,
    fcmTokenMapFromDoc,
    liveFcmTokenRecordsFromMaps,
    isHonduRideAlertType,
    resolveAndroidPushAudio,
    absolutePushClickUrl,
    TRIP_OFFER_PUSH_TTL_S,
    HONDU_ICONIC_PUSH_SOUND,
    PUSH_ICON,
};
