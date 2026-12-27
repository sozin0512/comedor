/**
 * Resuelve Plus Codes, coordenadas y links de Google Maps para origen/destino.
 * Los links cortos pasan por el Worker: el navegador no puede seguir el redirect.
 */
import {
    extractGoogleMapsShareUrl,
    extractPlusCodeMatch,
    isShortPlusCode,
    looksLikeGoogleLocationInput,
    matchHondurasLocality,
    parseGoogleCoords,
} from './google-coords-parser.mjs';
import { chooseSearchBias, geocodeQuery } from './osm-geo.js';

const DEFAULT_WORKER = 'https://honduraite-storage.honduraite.workers.dev';

function workerBase() {
    const raw = window.APP_CONFIG?.storageServiceUrl || DEFAULT_WORKER;
    return String(raw || DEFAULT_WORKER).replace(/\/$/, '');
}

export function currentGoogleCoordsRef() {
    const gps = window.currentPassengerPos || window.currentUserPos || window.currentDriverPos;
    let mapCenter = null;
    try {
        const c = window.gMap?.getCenter?.();
        if (c) {
            mapCenter = {
                lat: typeof c.lat === 'function' ? c.lat() : c.lat,
                lng: typeof c.lng === 'function' ? c.lng() : c.lng,
            };
        }
    } catch (_) {}
    const zone = window.activeServiceZone;
    const zoneCenter = zone && Number.isFinite(Number(zone.lat)) && Number.isFinite(Number(zone.lng))
        ? { lat: Number(zone.lat), lng: Number(zone.lng) }
        : null;
    return chooseSearchBias({ gps: gps || zoneCenter, mapCenter });
}

async function resolveShareLink(url) {
    const endpoint = `${workerBase()}/v1/resolve-map-link?url=${encodeURIComponent(url)}`;
    const res = await fetch(endpoint, { method: 'GET', headers: { Accept: 'application/json' } });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.ok || body.lat == null || body.lng == null) return null;
    return {
        lat: Number(body.lat),
        lng: Number(body.lng),
        label: body.label || `${Number(body.lat).toFixed(5)}, ${Number(body.lng).toFixed(5)}`,
        kind: 'share-link',
        resolvedUrl: body.resolvedUrl || url,
    };
}

export async function resolveGoogleLocationInput(text, opts = {}) {
    const raw = String(text || '').trim();
    if (!raw) return null;

    const share = extractGoogleMapsShareUrl(raw);
    if (share) {
        try {
            return await resolveShareLink(share);
        } catch (_) {
            return null;
        }
    }

    const ref = opts.ref || currentGoogleCoordsRef();
    const direct = parseGoogleCoords(raw, { refLat: ref?.lat, refLng: ref?.lng });
    if (direct) return direct;

    const plus = extractPlusCodeMatch(raw);
    if (!plus || !isShortPlusCode(plus.code)) return null;

    if (plus.locality && !matchHondurasLocality(plus.locality)) {
        try {
            const geo = await geocodeQuery(plus.locality, { bias: ref });
            if (geo && Number.isFinite(geo.lat) && Number.isFinite(geo.lng)) {
                const recovered = parseGoogleCoords(raw, { refLat: geo.lat, refLng: geo.lng });
                if (recovered) return recovered;
            }
        } catch (_) {}
    }

    return parseGoogleCoords(raw, { refLat: ref?.lat, refLng: ref?.lng });
}

export function googleLocationSuggestion(resolved) {
    if (!resolved || resolved.lat == null || resolved.lng == null) return null;
    const lat = Number(resolved.lat);
    const lng = Number(resolved.lng);
    const label = resolved.label || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    return {
        lat,
        lng,
        label: label.startsWith('📍') ? label : `📍 ${label}`,
        name: label.replace(/^📍\s*/, ''),
        placeId: `osm:${lat.toFixed(6)},${lng.toFixed(6)}`,
        googleCoords: true,
    };
}

export function predictionFromResolved(resolved) {
    const place = googleLocationSuggestion(resolved);
    if (!place) return null;
    const plain = place.name;
    return {
        place_id: place.placeId,
        description: plain,
        structured_formatting: { main_text: plain, secondary_text: place.label },
        text: { text: plain, toString() { return plain; } },
        mainText: { text: plain, toString() { return plain; } },
        toPlace() {
            return {
                location: { lat: place.lat, lng: place.lng },
                formattedAddress: plain,
                displayName: plain,
                id: place.placeId,
                fetchFields: async () => {},
            };
        },
    };
}

export async function commitGoogleLocationOnField(el, text) {
    if (!el) return null;
    const raw = String(text || window.readAutocompleteText?.(el) || '').trim();
    if (!looksLikeGoogleLocationInput(raw) && !extractGoogleMapsShareUrl(raw)) return null;
    const resolved = await resolveGoogleLocationInput(raw);
    if (!resolved) return null;
    const prediction = predictionFromResolved(resolved);
    const label = resolved.label;
    try { window.writeAutocompleteText?.(el, label); } catch (_) {}
    el._hrPlacePickedAt = Date.now();
    const ev = new Event('gmp-select', { bubbles: true });
    ev.placePrediction = prediction;
    ev.place = prediction.toPlace();
    el.dispatchEvent(ev);
    window.storeRouteEndpoint?.(el, {
        address: label,
        placeName: label,
        formattedAddress: label,
        latLng: { lat: resolved.lat, lng: resolved.lng },
        source: 'place',
    });
    window.currentRouteData = null;
    window.dispatchEvent(new CustomEvent('map-route-trigger'));
    window.showServiceOptionsIfReady?.();
    return resolved;
}

export function installGoogleCoordsResolver() {
    window.resolveGoogleLocationInput = resolveGoogleLocationInput;
    window.commitGoogleLocationOnField = commitGoogleLocationOnField;
    window.looksLikeGoogleLocationInput = looksLikeGoogleLocationInput;
}

export { looksLikeGoogleLocationInput };
