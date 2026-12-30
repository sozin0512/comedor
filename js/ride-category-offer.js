/**
 * Categorías de un Viaje (Moto, Económico, Confort, Familiar, VIP).
 * Económico lo puede tomar cualquier carro. Sin año/aire/asientos = solo Económico.
 * No cambia Envío, Flete ni Grúa.
 */
import { suggestRideCategory, normalizeCutoffs } from './vehicle-categories.js';

export const RIDE_CATEGORY_IDS = ['moto', 'economico', 'confort', 'familiar', 'vip'];

export const RIDE_CATEGORY_LABELS = {
    moto: 'Moto',
    economico: 'Raite Económico',
    confort: 'Raite Confort',
    familiar: 'Raite Familiar',
    vip: 'Premium'
};

/** Tarjetas del pasajero, en el orden de la lista. La clave vip no cambia. */
export const RIDE_CARD_IDS = ['moto', 'economico', 'taxi_vip', 'confort', 'familiar', 'vip'];

/**
 * Recargo sobre el precio final de Económico (mínimo, ruta fija y noche ya incluidos).
 * Taxi VIP +14.98, Confort +20, Familiar +30, Premium (vip) +50. El admin puede cambiarlos.
 */
export const CATEGORY_UPLIFT_IDS = ['taxi_vip', 'confort', 'familiar', 'vip'];

export const CATEGORY_UPLIFT_DEFAULTS = {
    taxi_vip: 14.98,
    confort: 20,
    familiar: 30,
    vip: 50
};

export const CATEGORY_UPLIFT_LABELS = {
    taxi_vip: 'Taxi VIP',
    confort: 'Confort',
    familiar: 'Familiar',
    vip: 'Premium'
};

export function categoryUpliftKey({ pick, rideCategory } = {}) {
    const chosen = String(pick || rideCategory || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(CATEGORY_UPLIFT_DEFAULTS, chosen) ? chosen : null;
}

export function resolveCategoryUplifts(saved) {
    const src = saved && typeof saved === 'object' ? saved : {};
    const out = {};
    CATEGORY_UPLIFT_IDS.forEach((id) => {
        const n = Number(src[id]);
        out[id] = Number.isFinite(n) && n >= 0 ? Math.min(300, n) : CATEGORY_UPLIFT_DEFAULTS[id];
    });
    return out;
}

/** Redondeo a centavos: 383.97 × 1.10 = 422.37. */
export function applyCategoryUplift(fare, key, saved) {
    const amount = Math.round((Number(fare) || 0) * 100) / 100;
    const id = categoryUpliftKey({ pick: key });
    if (!id) return amount;
    const pct = resolveCategoryUplifts(saved)[id];
    return Math.round(amount * (1 + pct / 100) * 100) / 100;
}

/** Igual a la tarifa actual de Taxi VIP / Moto, hasta que el admin las cambie. */
export const RIDE_CATEGORY_RATE_DEFAULTS = {
    moto: { base: 0, perKm: 9.41 },
    economico: { base: 0, perKm: 15.97 },
    confort: { base: 0, perKm: 15.97 },
    familiar: { base: 0, perKm: 15.97 },
    vip: { base: 0, perKm: 15.97 }
};

/** Quién toma Taxi VIP. El taxi tradicional (placa T-) no entra: sigue en el botón Taxi. */
const CAR_TYPES = new Set(['auto', 'vip', 'taxi_vip']);

export function rideCategoryLabel(id) {
    return RIDE_CATEGORY_LABELS[id] || '';
}

export function isRideCategory(id) {
    return RIDE_CATEGORY_IDS.includes(String(id || '').toLowerCase());
}

export function driverVehicleType(driver) {
    return String(driver?.vehicleType || driver?.type || driver?.vehicle?.type || 'auto').toLowerCase();
}

function comfortOf(driver) {
    const vehicle = driver?.vehicle || {};
    const type = driverVehicleType(driver);
    const rideType = (type === 'taxi' || type === 'vip' || type === 'taxi_vip') ? 'auto' : type;
    return {
        type: rideType,
        year: driver?.vehicleYear ?? vehicle.year ?? null,
        hasAC: driver?.hasAC ?? vehicle.hasAC,
        seats: driver?.seats ?? vehicle.seats ?? null
    };
}

/** Categoría que le corresponde al vehículo. Sin datos de año/aire/asientos → null (solo Económico). */
export function driverRideCategory(driver, cutoffs) {
    const type = driverVehicleType(driver);
    if (type === 'moto') return 'moto';
    if (!CAR_TYPES.has(type)) return null;
    const comfort = comfortOf(driver);
    if (comfort.year == null || comfort.year === '') return null;
    return suggestRideCategory({ ...comfort, cutoffs: normalizeCutoffs(cutoffs) });
}

/**
 * ¿Este conductor puede recibir este Viaje?
 * Económico: cualquier carro. Moto: solo motos.
 * Confort / Familiar / VIP: solo quien califica por año, aire y asientos.
 */
export function driverQualifiesForCategory(driver, category, cutoffs) {
    const cat = String(category || '').toLowerCase();
    if (!isRideCategory(cat)) return true;
    const type = driverVehicleType(driver);
    if (cat === 'moto') return type === 'moto';
    if (cat === 'economico') return CAR_TYPES.has(type);
    if (!CAR_TYPES.has(type)) return false;
    return driverRideCategory(driver, cutoffs) === cat;
}

export function categoryRate(rates, category) {
    const id = isRideCategory(category) ? category : 'economico';
    const factory = RIDE_CATEGORY_RATE_DEFAULTS[id] || RIDE_CATEGORY_RATE_DEFAULTS.economico;
    const auto = rates && rates.auto && typeof rates.auto === 'object' ? rates.auto : null;
    const autoBase = Number(auto?.base);
    const autoKm = Number(auto?.perKm);
    const fallback = {
        base: Number.isFinite(autoBase) && autoBase >= 0 ? autoBase : factory.base,
        perKm: Number.isFinite(autoKm) && autoKm >= 0 ? autoKm : factory.perKm
    };
    const row = rates && rates[id] && typeof rates[id] === 'object' ? rates[id] : {};
    const base = Number(row.base);
    const perKm = Number(row.perKm);
    return {
        base: Number.isFinite(base) && base >= 0 ? base : fallback.base,
        perKm: Number.isFinite(perKm) && perKm >= 0 ? perKm : fallback.perKm
    };
}

/** base + km × precio/km. Misma fórmula del admin. */
export function quoteCategoryFare(rates, category, km) {
    const rate = categoryRate(rates, category);
    const distance = Math.max(0, Number(km) || 0);
    return Math.round((rate.base + distance * rate.perKm) * 100) / 100;
}

/**
 * Categorías que se pueden tocar. Económico nunca se apaga por falta de conductores.
 * Sin lista de conductores (aún no llegó el mapa) no se apaga ninguna.
 */
export function categoryAvailability(drivers, cutoffs, { known = true } = {}) {
    const out = {};
    for (const id of RIDE_CATEGORY_IDS) {
        if (!known || id === 'economico') {
            out[id] = true;
            continue;
        }
        out[id] = (drivers || []).some((driver) => driverQualifiesForCategory(driver, id, cutoffs));
    }
    return out;
}

/**
 * Conductores aprobados y registrados en la ciudad.
 * Económico y Taxi VIP comparten el conteo de carros (auto / vip / taxi_vip).
 */
export function registeredCardFlags(counts, { known = true } = {}) {
    if (!known || !counts) return null;
    const car = Number(counts.car) > 0;
    return {
        moto: Number(counts.moto) > 0,
        economico: car,
        taxi_vip: car,
        confort: Number(counts.confort) > 0,
        familiar: Number(counts.familiar) > 0,
        vip: Number(counts.vip) > 0
    };
}

/**
 * Gris solo si la ciudad bloquea el servicio o no hay ningún conductor
 * aprobado registrado de esa categoría. Estar fuera de línea no apaga la tarjeta:
 * el aviso le llega igual.
 */
export function rideCardIsOff(id, {
    registeredFlags = null,
    registeredKnown = false,
    cityBlocked = false
} = {}) {
    if (cityBlocked) return true;
    if (registeredKnown && registeredFlags && registeredFlags[id] === false) return true;
    return false;
}

/**
 * Si D1 todavía no tiene la categoría de los carros, Confort, Familiar y Premium
 * siguen elegibles. Un conteo vacío o fallido no apaga ninguna tarjeta.
 */
export function supplyCardFlags(counts, { known = true, categorizedCarDrivers = null } = {}) {
    if (!known || !counts) return null;
    const flags = registeredCardFlags(counts, { known: true });
    if (!flags) return null;
    const car = Number(counts.car) > 0;
    const categorized = categorizedCarDrivers == null ? null : Number(categorizedCarDrivers);
    if (car && categorized === 0) {
        flags.confort = true;
        flags.familiar = true;
        flags.vip = true;
    }
    return flags;
}

export function firstSelectableCard(ids, isOff) {
    return (ids || []).find((id) => !isOff(id)) || null;
}

export function rideCategoryPresenceFields(profile) {
    const vehicle = profile?.vehicle || {};
    return {
        vehicleYear: profile?.vehicleYear ?? vehicle.year ?? null,
        hasAC: profile?.hasAC === true ? true : (profile?.hasAC === false ? false : (vehicle.hasAC === true ? true : (vehicle.hasAC === false ? false : null))),
        seats: profile?.seats ?? vehicle.seats ?? null,
        suggestedCategory: profile?.suggestedCategory || vehicle.suggestedCategory || null
    };
}
