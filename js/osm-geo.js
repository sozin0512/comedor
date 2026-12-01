/**
 * Mapas gratis (OpenFreeMap + Photon + OSRM). Sin red de Google.
 * El servidor de rutas es el mismo criterio que cursor/tarifa-osrm:
 * APP_CONFIG.osrmUrl o, si falta, el demo público. La línea del mapa pide
 * overview=full&geometries=geojson. La cotización de esa rama no se copia aquí.
 */

export const PUBLIC_OSRM = 'https://router.project-osrm.org';
export const PHOTON_URL = 'https://photon.komoot.io';
export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
/** Honduras: oeste, sur, este, norte. */
export const HN_BBOX = [-89.36, 12.98, -83.14, 16.52];
export const HN_CENTER = { lat: 14.4513, lng: -87.6374 };
/** Capital. Sesgo cuando no hay GPS y el mapa sigue en el centro de arranque. */
export const TEGUCIGALPA = { lat: 14.0818, lng: -87.2068 };
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map();

export function getMapProvider(config) {
    const raw = config && Object.prototype.hasOwnProperty.call(config, 'mapProvider')
        ? config.mapProvider
        : 'osm';
    return String(raw == null ? '' : raw).trim().toLowerCase() === 'google' ? 'google' : 'osm';
}

export function osrmBase(config) {
    const raw = config?.osrmUrl || PUBLIC_OSRM;
    return String(raw || PUBLIC_OSRM).replace(/\/$/, '');
}

/**
 * v139 · Segundo servidor OSRM público (FOSSGIS, perfil de carro). El demo de project-osrm
 * limita pedidos y a veces no responde; antes, al fallar, la tarifa caía SIN AVISO a línea
 * recta × 1.25 en vez de kilómetros por calle.
 */
export const FALLBACK_OSRM = ['https://routing.openstreetmap.de/routed-car'];

/** Servidores a probar, en orden: el propio (APP_CONFIG.osrmUrl), el demo y el de respaldo. */
export function osrmBases(config) {
    const out = [];
    [config?.osrmUrl, PUBLIC_OSRM, ...FALLBACK_OSRM].forEach((raw) => {
        const b = String(raw || '').trim().replace(/\/$/, '');
        if (b && !out.includes(b)) out.push(b);
    });
    return out;
}

export function osrmRouteUrlFor(base, from, to) {
    const a = coord(from);
    const b = coord(to);
    return `${String(base).replace(/\/$/, '')}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`;
}

/** Misma forma que tarifa-osrm, con geometría para dibujar la calle. */
export function osrmRouteUrl(from, to, config) {
    return osrmRouteUrlFor(osrmBase(config), from, to);
}

export function parseOsrmRoute(json) {
    const route = json?.routes?.[0];
    if (!route) return null;
    const path = (route.geometry?.coordinates || []).map(([lng, lat]) => ({ lat: Number(lat), lng: Number(lng) }))
        .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    const distanceMeters = Math.round(Number(route.distance) || 0);
    const durationMillis = Math.round((Number(route.duration) || 0) * 1000);
    if (path.length < 2 && distanceMeters <= 0) return null;
    return {
        path,
        distanceMeters,
        durationMillis,
        staticDurationMillis: durationMillis,
        legs: [{ path, distanceMeters, durationMillis, staticDurationMillis: durationMillis }],
    };
}

/**
 * GPS primero. Si el mapa se alejó del centro de arranque, sigue al mapa.
 * Si no, Tegucigalpa, para que "city mall" o "fuerza aerea" no caigan en otra ciudad.
 */
export function chooseSearchBias({ gps, mapCenter } = {}) {
    const point = (p) => {
        const lat = Number(p?.lat);
        const lng = Number(p?.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        return { lat, lng };
    };
    const fromGps = point(gps);
    if (fromGps) return fromGps;
    const fromMap = point(mapCenter);
    if (fromMap) {
        const dLat = fromMap.lat - HN_CENTER.lat;
        const dLng = fromMap.lng - HN_CENTER.lng;
        if (Math.hypot(dLat, dLng) > 0.25) return fromMap;
    }
    return { lat: TEGUCIGALPA.lat, lng: TEGUCIGALPA.lng };
}

export function photonSearchUrl(query, bias = TEGUCIGALPA) {
    const url = new URL(`${PHOTON_URL}/api/`);
    url.searchParams.set('q', String(query || '').trim());
    url.searchParams.set('lat', String(bias?.lat ?? TEGUCIGALPA.lat));
    url.searchParams.set('lon', String(bias?.lng ?? TEGUCIGALPA.lng));
    url.searchParams.set('bbox', HN_BBOX.join(','));
    url.searchParams.set('limit', '6');
    // Photon rechaza lang=es (400). default usa el nombre local del lugar.
    url.searchParams.set('lang', 'default');
    return url.toString();
}

export function photonReverseUrl(lat, lng) {
    const url = new URL(`${PHOTON_URL}/reverse`);
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lng));
    url.searchParams.set('lang', 'default');
    return url.toString();
}

export function nominatimSearchUrl(query, limit = 1) {
    const url = new URL(`${NOMINATIM_URL}/search`);
    url.searchParams.set('q', String(query || '').trim());
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('countrycodes', 'hn');
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('limit', String(Math.max(1, Number(limit) || 1)));
    return url.toString();
}

export function osmEmbedSrc(lat, lng) {
    const la = Number(lat);
    const ln = Number(lng);
    const d = 0.008;
    const bbox = [ln - d, la - d, ln + d, la + d].map((n) => n.toFixed(5)).join('%2C');
    return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${la.toFixed(5)}%2C${ln.toFixed(5)}`;
}

export function placeLabel(feature) {
    const p = feature?.properties || {};
    const name = p.name || p.street || '';
    const where = [p.city || p.town || p.village || p.county, p.state, p.country].filter(Boolean).join(', ');
    if (name && where) return `${name}, ${where}`;
    return name || where || '';
}

function inHonduras(country, countryCode) {
    const name = String(country || '').trim().toLowerCase();
    const code = String(countryCode || '').trim().toLowerCase();
    if (!name && !code) return true;
    return name === 'honduras' || code === 'hn';
}

export function featuresToPlaces(json) {
    return (json?.features || []).map((f) => {
        const [lng, lat] = f.geometry?.coordinates || [];
        const props = f.properties || {};
        if (!inHonduras(props.country, props.countrycode)) return null;
        const label = placeLabel(f);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || !label) return null;
        return {
            lat, lng, label,
            name: props.name || label.split(',')[0],
            placeId: `osm:${Number(lat).toFixed(5)},${Number(lng).toFixed(5)}`,
        };
    }).filter(Boolean);
}

function nominatimRowsToPlaces(rows) {
    return (Array.isArray(rows) ? rows : []).map((row) => {
        const lat = Number(row?.lat);
        const lng = Number(row?.lon);
        const label = String(row?.display_name || '').trim();
        const code = row?.address?.country_code;
        if (!inHonduras(row?.address?.country, code) || !Number.isFinite(lat) || !Number.isFinite(lng) || !label) {
            return null;
        }
        return {
            lat, lng, label,
            name: label.split(',')[0],
            placeId: `osm:${lat.toFixed(5)},${lng.toFixed(5)}`,
        };
    }).filter(Boolean);
}

function coord(p) {
    const lat = Number(p?.lat ?? p?.latitude);
    const lng = Number(p?.lng ?? p?.lon ?? p?.longitude);
    return { lat, lng };
}

/** Coordenada usable. Rechaza vacío, NaN y 0,0. No inventa un punto. */
export function externalNavLatLng(lat, lng) {
    const la = Number(lat);
    const ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
    if (Math.abs(la) < 0.00001 && Math.abs(ln) < 0.00001) return null;
    if (la < -90 || la > 90 || ln < -180 || ln > 180) return null;
    return { lat: la, lng: ln };
}

/** Punto del viaje ya guardado: recogida, o el destino (o la parada pendiente). */
export function driverExternalNavDestination(trip) {
    if (!trip) return null;
    const isDest = trip.status === 'in_progress' || (trip.status === 'accepted' && trip.driverArrived);
    if (isDest) {
        const stops = Array.isArray(trip.additionalStops) ? trip.additionalStops : [];
        const pending = stops.find((s) => s && s.done !== true && s.completed !== true);
        return externalNavLatLng(pending?.lat, pending?.lng)
            || externalNavLatLng(trip.destinationLat, trip.destinationLng);
    }
    return externalNavLatLng(trip.originLat, trip.originLng);
}

export function googleMapsNavUrl(dest, origin) {
    const d = externalNavLatLng(dest?.lat, dest?.lng);
    if (!d) return null;
    const o = origin ? externalNavLatLng(origin.lat, origin.lng) : null;
    let url = `https://www.google.com/maps/dir/?api=1&destination=${d.lat},${d.lng}&travelmode=driving`;
    if (o) url += `&origin=${o.lat},${o.lng}`;
    return url;
}

export function wazeNavUrl(dest) {
    const d = externalNavLatLng(dest?.lat, dest?.lng);
    if (!d) return null;
    return `https://waze.com/ul?ll=${d.lat},${d.lng}&navigate=yes`;
}

function remember(key, value, now) {
    cache.set(key, { value, ts: now });
    return value;
}

function recall(key, now) {
    const hit = cache.get(key);
    if (!hit) return undefined;
    if (now - hit.ts > CACHE_MS) {
        cache.delete(key);
        return undefined;
    }
    return hit.value;
}

export function clearGeoCache() {
    cache.clear();
}

async function readJson(url, fetchImpl) {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`geo ${res.status}`);
    return res.json();
}

export async function searchPlaces(query, { bias = TEGUCIGALPA, fetchImpl = fetch, now = Date.now() } = {}) {
    const q = String(query || '').trim();
    if (q.length < 2) return [];
    const key = `s:${q.toLowerCase()}:${Number(bias.lat).toFixed(2)},${Number(bias.lng).toFixed(2)}`;
    const hit = recall(key, now);
    if (hit) return hit;
    let places = [];
    try {
        places = featuresToPlaces(await readJson(photonSearchUrl(q, bias), fetchImpl));
    } catch (_) {}
    if (!places.length) {
        try {
            places = nominatimRowsToPlaces(await readJson(nominatimSearchUrl(q, 6), fetchImpl));
        } catch (_) {}
    }
    return remember(key, places, now);
}

export async function geocodeQuery(query, opts = {}) {
    const q = String(query || '').trim();
    if (!q) return null;
    const key = `g:${q.toLowerCase()}`;
    const now = opts.now || Date.now();
    const hit = recall(key, now);
    if (hit !== undefined) return hit;
    const fetchImpl = opts.fetchImpl || fetch;
    let places = [];
    try { places = await searchPlaces(q, opts); } catch (_) {}
    if (!places.length) {
        try {
            const rows = await readJson(nominatimSearchUrl(q), fetchImpl);
            const row = Array.isArray(rows) ? rows[0] : null;
            if (row) {
                places = [{
                    lat: Number(row.lat), lng: Number(row.lon),
                    label: row.display_name || q,
                    name: (row.display_name || q).split(',')[0],
                    placeId: `osm:${Number(row.lat).toFixed(5)},${Number(row.lon).toFixed(5)}`,
                }];
            }
        } catch (_) {}
    }
    const place = places[0] || null;
    return remember(key, place, now);
}

export async function reverseGeocode(lat, lng, opts = {}) {
    const key = `r:${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`;
    const now = opts.now || Date.now();
    const hit = recall(key, now);
    if (hit !== undefined) return hit;
    const fetchImpl = opts.fetchImpl || fetch;
    let place = null;
    try {
        const json = await readJson(photonReverseUrl(lat, lng), fetchImpl);
        place = featuresToPlaces(json)[0] || null;
    } catch (_) {}
    return remember(key, place, now);
}

async function readJsonWithTimeout(url, fetchImpl, ms) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    try {
        return await Promise.race([
            fetchImpl(url, { headers: { Accept: 'application/json' }, ...(ctrl ? { signal: ctrl.signal } : {}) })
                .then((res) => {
                    if (!res.ok) throw Object.assign(new Error(`geo ${res.status}`), { status: res.status });
                    return res.json();
                }),
            new Promise((_, rej) => { timer = setTimeout(() => { try { ctrl?.abort(); } catch (_) {} rej(new Error('geo timeout')); }, ms); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Ruta por calle. Prueba cada servidor OSRM (6 s cada uno); si el primero falló rápido
 * (p. ej. 429 por límite de pedidos), lo reintenta una vez al final.
 * Devuelve null solo si ninguno respondió con una ruta.
 */
export async function drivingRoute(from, to, opts = {}) {
    const fetchImpl = opts.fetchImpl || fetch;
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 6000;
    const bases = osrmBases(opts.config);
    let firstFailedFast = false;
    for (let i = 0; i < bases.length; i++) {
        const t0 = Date.now();
        try {
            const route = parseOsrmRoute(await readJsonWithTimeout(osrmRouteUrlFor(bases[i], from, to), fetchImpl, timeoutMs));
            if (route) return { ...route, osrmServer: bases[i] };
        } catch (_) {
            if (i === 0 && Date.now() - t0 < 2500) firstFailedFast = true;
        }
    }
    if (firstFailedFast) {
        await new Promise((r) => setTimeout(r, 700));
        try {
            const route = parseOsrmRoute(await readJsonWithTimeout(osrmRouteUrlFor(bases[0], from, to), fetchImpl, timeoutMs));
            if (route) return { ...route, osrmServer: bases[0] };
        } catch (_) {}
    }
    return null;
}
