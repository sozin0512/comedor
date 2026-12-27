/**
 * Coordenadas de Google Maps y Plus Codes (Open Location Code).
 * Matemática local: no pide clave ni red. Los links cortos se resuelven aparte.
 */

const OLC_ALPHABET = '23456789CFGHJMPQRVWX';
const OLC_BASE = 20;
const LAT_MAX = 90;
const LNG_MAX = 180;
const SEP = '+';
const SEP_POS = 8;
const PAD = '0';
const PAIR_LEN = 10;
const GRID_COLS = 4;
const GRID_ROWS = 5;
/** Ciudades y cabeceras de Honduras. Ciudad gana sobre departamento; luego el nombre más largo. */
export const HONDURAS_LOCALITIES = Object.freeze([
    { name: 'Tegucigalpa', lat: 14.0723, lng: -87.1921, city: true },
    { name: 'Comayagüela', lat: 14.0980, lng: -87.2160, city: true },
    { name: 'Comayagua', lat: 14.4513, lng: -87.6374, city: true },
    { name: 'San Pedro Sula', lat: 15.5042, lng: -88.0250, city: true },
    { name: 'La Ceiba', lat: 15.7835, lng: -86.7919, city: true },
    { name: 'Choloma', lat: 15.6144, lng: -87.9530, city: true },
    { name: 'El Progreso', lat: 15.4000, lng: -87.8000, city: true },
    { name: 'Choluteca', lat: 13.3003, lng: -87.1908, city: true },
    { name: 'Danlí', lat: 14.0333, lng: -86.5833, city: true },
    { name: 'Siguatepeque', lat: 14.5969, lng: -87.8311, city: true },
    { name: 'Juticalpa', lat: 14.6664, lng: -86.2194, city: true },
    { name: 'Villanueva', lat: 15.3167, lng: -88.0000, city: true },
    { name: 'La Lima', lat: 15.4333, lng: -87.9167, city: true },
    { name: 'Tela', lat: 15.7833, lng: -87.4667, city: true },
    { name: 'Puerto Cortés', lat: 15.8256, lng: -87.9414, city: true },
    { name: 'Santa Rosa de Copán', lat: 14.7667, lng: -88.7833, city: true },
    { name: 'Gracias', lat: 14.5833, lng: -88.5833, city: true },
    { name: 'Roatán', lat: 16.3167, lng: -86.5333, city: true },
    { name: 'Santa Bárbara', lat: 14.9194, lng: -88.2364, city: true },
    { name: 'Olanchito', lat: 15.4814, lng: -86.5742, city: true },
    { name: 'Tocoa', lat: 15.6833, lng: -86.0000, city: true },
    { name: 'Catacamas', lat: 14.8500, lng: -85.9000, city: true },
    { name: 'Nacaome', lat: 13.5333, lng: -87.4833, city: true },
    { name: 'Yuscarán', lat: 13.9333, lng: -86.8500, city: true },
    { name: 'La Esperanza', lat: 14.3000, lng: -88.1833, city: true },
    { name: 'Nueva Ocotepeque', lat: 14.4333, lng: -89.1833, city: true },
    { name: 'Ocotepeque', lat: 14.4333, lng: -89.1833, city: true },
    { name: 'Trujillo', lat: 15.9167, lng: -85.9500, city: true },
    { name: 'Puerto Lempira', lat: 15.2667, lng: -83.7667, city: true },
    { name: 'Yoro', lat: 15.1333, lng: -87.1333, city: true },
    { name: 'Marcala', lat: 14.1500, lng: -88.0333, city: true },
    { name: 'Talanga', lat: 14.4000, lng: -87.0833, city: true },
    { name: 'Guaimaca', lat: 14.5333, lng: -86.8167, city: true },
    { name: 'El Paraíso', lat: 13.8667, lng: -86.5500, city: true },
    { name: 'Copán Ruinas', lat: 14.8333, lng: -89.1500, city: true },
    { name: 'Utila', lat: 16.1000, lng: -86.9000, city: true },
    { name: 'Guanaja', lat: 16.4500, lng: -85.9000, city: true },
    { name: 'Francisco Morazán', lat: 14.0723, lng: -87.1921 },
    { name: 'Cortés', lat: 15.5042, lng: -88.0250 },
    { name: 'Atlántida', lat: 15.7835, lng: -86.7919 },
    { name: 'Olancho', lat: 14.6664, lng: -86.2194 },
    { name: 'Copán', lat: 14.7667, lng: -88.7833 },
    { name: 'Lempira', lat: 14.5833, lng: -88.5833 },
    { name: 'Intibucá', lat: 14.3000, lng: -88.1833 },
    { name: 'Valle', lat: 13.5333, lng: -87.4833 },
    { name: 'La Paz', lat: 14.1500, lng: -88.0333 },
    { name: 'Colón', lat: 15.9167, lng: -85.9500 },
    { name: 'Islas de la Bahía', lat: 16.3167, lng: -86.5333 },
    { name: 'Gracias a Dios', lat: 15.2667, lng: -83.7667 },
]);

const PLUS_CODE_RE = /\b([23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{2,7})\b/i;
const MAP_HOSTS = new Set([
    'maps.app.goo.gl',
    'goo.gl',
    'maps.google.com',
    'www.google.com',
    'google.com',
    'maps.google.hn',
    'www.google.hn',
]);

export function foldText(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

export function isValidLatLng(lat, lng) {
    const la = Number(lat);
    const ln = Number(lng);
    return Number.isFinite(la) && Number.isFinite(ln)
        && la >= -90 && la <= 90
        && ln >= -180 && ln <= 180
        && !(la === 0 && ln === 0);
}

function clipLatitude(lat) {
    return Math.min(LAT_MAX, Math.max(-LAT_MAX, lat));
}

function normalizeLongitude(lng) {
    let value = lng;
    while (value < -LNG_MAX) value += 360;
    while (value >= LNG_MAX) value -= 360;
    return value;
}

function alphabetIndex(ch) {
    return OLC_ALPHABET.indexOf(ch);
}

const PAIR_FIRST_PLACE = OLC_BASE ** (PAIR_LEN / 2 - 1);
const PAIR_PRECISION = OLC_BASE ** 3;
const GRID_LEN = 5;
const GRID_LAT_FIRST = GRID_ROWS ** (GRID_LEN - 1);
const GRID_LNG_FIRST = GRID_COLS ** (GRID_LEN - 1);
const FINAL_LAT_PRECISION = PAIR_PRECISION * (GRID_ROWS ** GRID_LEN);
const FINAL_LNG_PRECISION = PAIR_PRECISION * (GRID_COLS ** GRID_LEN);
const MAX_DIGITS = 15;

export function isValidPlusCode(code) {
    const raw = String(code || '').trim().toUpperCase();
    if (!raw || raw.indexOf(SEP) === -1) return false;
    if (raw.indexOf(SEP) !== raw.lastIndexOf(SEP)) return false;
    if (raw.length === 1) return false;
    if (raw.indexOf(SEP) > SEP_POS || raw.indexOf(SEP) % 2 === 1) return false;
    if (raw.indexOf(PAD) !== -1) {
        if (raw.indexOf(SEP) < SEP_POS) return false;
        if (raw.indexOf(PAD) === 0) return false;
        const padMatch = raw.match(/0+/g);
        if (!padMatch || padMatch.length > 1 || padMatch[0].length % 2 === 1 || padMatch[0].length > SEP_POS - 2) {
            return false;
        }
        if (raw.charAt(raw.length - 1) !== SEP) return false;
    }
    if (raw.length - raw.indexOf(SEP) - 1 === 1) return false;
    const stripped = raw.replace(SEP, '').replace(/0+/g, '');
    for (const ch of stripped) {
        if (alphabetIndex(ch) === -1) return false;
    }
    return stripped.length > 0;
}

export function isShortPlusCode(code) {
    const raw = String(code || '').trim().toUpperCase();
    return isValidPlusCode(raw) && raw.indexOf(SEP) < SEP_POS;
}

export function isFullPlusCode(code) {
    const raw = String(code || '').trim().toUpperCase();
    if (!isValidPlusCode(raw) || isShortPlusCode(raw)) return false;
    const firstLat = alphabetIndex(raw[0]) * OLC_BASE;
    if (firstLat >= LAT_MAX * 2) return false;
    if (raw.length > 1) {
        const firstLng = alphabetIndex(raw[1]) * OLC_BASE;
        if (firstLng >= LNG_MAX * 2) return false;
    }
    return true;
}

export function decodePlusCode(code) {
    const raw = String(code || '').trim().toUpperCase();
    if (!isFullPlusCode(raw)) return null;
    const clean = raw.replace(SEP, '').replace(/0/g, '');
    let normalLat = -LAT_MAX * PAIR_PRECISION;
    let normalLng = -LNG_MAX * PAIR_PRECISION;
    let gridLat = 0;
    let gridLng = 0;
    let digits = Math.min(clean.length, PAIR_LEN);
    let pv = PAIR_FIRST_PLACE;
    for (let i = 0; i < digits; i += 2) {
        normalLat += alphabetIndex(clean.charAt(i)) * pv;
        normalLng += alphabetIndex(clean.charAt(i + 1)) * pv;
        if (i < digits - 2) pv /= OLC_BASE;
    }
    let latPrecision = pv / PAIR_PRECISION;
    let lngPrecision = pv / PAIR_PRECISION;
    if (clean.length > PAIR_LEN) {
        let rowpv = GRID_LAT_FIRST;
        let colpv = GRID_LNG_FIRST;
        digits = Math.min(clean.length, MAX_DIGITS);
        for (let i = PAIR_LEN; i < digits; i += 1) {
            const digitVal = alphabetIndex(clean.charAt(i));
            const row = Math.floor(digitVal / GRID_COLS);
            const col = digitVal % GRID_COLS;
            gridLat += row * rowpv;
            gridLng += col * colpv;
            if (i < digits - 1) {
                rowpv /= GRID_ROWS;
                colpv /= GRID_COLS;
            }
        }
        latPrecision = rowpv / FINAL_LAT_PRECISION;
        lngPrecision = colpv / FINAL_LNG_PRECISION;
    }
    const latLo = normalLat / PAIR_PRECISION + gridLat / FINAL_LAT_PRECISION;
    const lngLo = normalLng / PAIR_PRECISION + gridLng / FINAL_LNG_PRECISION;
    const latHi = latLo + latPrecision;
    const lngHi = lngLo + lngPrecision;
    const lat = Math.min(latLo + (latHi - latLo) / 2, LAT_MAX);
    const lng = Math.min(lngLo + (lngHi - lngLo) / 2, LNG_MAX);
    if (!isValidLatLng(lat, lng)) return null;
    return {
        lat,
        lng,
        latLo,
        lngLo,
        latHi,
        lngHi,
        code: raw,
        codeLength: Math.min(clean.length, MAX_DIGITS),
    };
}

function locationToIntegers(latitude, longitude) {
    let latVal = Math.floor(latitude * FINAL_LAT_PRECISION);
    latVal += LAT_MAX * FINAL_LAT_PRECISION;
    if (latVal < 0) latVal = 0;
    else if (latVal >= 2 * LAT_MAX * FINAL_LAT_PRECISION) latVal = 2 * LAT_MAX * FINAL_LAT_PRECISION - 1;
    let lngVal = Math.floor(longitude * FINAL_LNG_PRECISION);
    lngVal += LNG_MAX * FINAL_LNG_PRECISION;
    const lngRange = 2 * LNG_MAX * FINAL_LNG_PRECISION;
    if (lngVal < 0) lngVal = (lngVal % lngRange) + lngRange;
    else if (lngVal >= lngRange) lngVal %= lngRange;
    return [latVal, lngVal];
}

function encodeIntegers(latInt, lngInt, codeLength) {
    let length = codeLength == null ? PAIR_LEN : Math.min(MAX_DIGITS, Number(codeLength));
    if (length < 2 || (length < PAIR_LEN && length % 2 === 1)) length = PAIR_LEN;
    const code = new Array(MAX_DIGITS + 1);
    code[SEP_POS] = SEP;
    if (length > PAIR_LEN) {
        for (let i = MAX_DIGITS - PAIR_LEN; i >= 1; i -= 1) {
            const latDigit = latInt % GRID_ROWS;
            const lngDigit = lngInt % GRID_COLS;
            code[SEP_POS + 2 + i] = OLC_ALPHABET.charAt(latDigit * GRID_COLS + lngDigit);
            latInt = Math.floor(latInt / GRID_ROWS);
            lngInt = Math.floor(lngInt / GRID_COLS);
        }
    } else {
        latInt = Math.floor(latInt / (GRID_ROWS ** GRID_LEN));
        lngInt = Math.floor(lngInt / (GRID_COLS ** GRID_LEN));
    }
    code[SEP_POS + 1] = OLC_ALPHABET.charAt(latInt % OLC_BASE);
    code[SEP_POS + 2] = OLC_ALPHABET.charAt(lngInt % OLC_BASE);
    latInt = Math.floor(latInt / OLC_BASE);
    lngInt = Math.floor(lngInt / OLC_BASE);
    for (let i = PAIR_LEN / 2 + 1; i >= 0; i -= 2) {
        code[i] = OLC_ALPHABET.charAt(latInt % OLC_BASE);
        code[i + 1] = OLC_ALPHABET.charAt(lngInt % OLC_BASE);
        latInt = Math.floor(latInt / OLC_BASE);
        lngInt = Math.floor(lngInt / OLC_BASE);
    }
    if (length >= SEP_POS) return code.slice(0, length + 1).join('');
    return code.slice(0, length).join('') + PAD.repeat(SEP_POS - length) + SEP;
}

export function encodeFullPlusCode(lat, lng, codeLength = PAIR_LEN) {
    const latitude = clipLatitude(Number(lat));
    const longitude = normalizeLongitude(Number(lng));
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
    const [latInt, lngInt] = locationToIntegers(latitude, longitude);
    return encodeIntegers(latInt, lngInt, codeLength);
}

export function recoverNearest(shortCode, referenceLatitude, referenceLongitude) {
    const short = String(shortCode || '').trim().toUpperCase();
    if (!isShortPlusCode(short)) {
        if (isFullPlusCode(short)) return short;
        return null;
    }
    let refLat = clipLatitude(Number(referenceLatitude));
    let refLng = normalizeLongitude(Number(referenceLongitude));
    if (!Number.isFinite(refLat) || !Number.isFinite(refLng)) return null;

    const paddingLength = SEP_POS - short.indexOf(SEP);
    const resolution = OLC_BASE ** (2 - (paddingLength / 2));
    const halfResolution = resolution / 2.0;
    const recovered = decodePlusCode(encodeFullPlusCode(refLat, refLng).slice(0, paddingLength) + short);
    if (!recovered) return null;
    let recoveredLatitude = recovered.lat;
    let recoveredLongitude = recovered.lng;

    if (refLat + halfResolution < recoveredLatitude && recoveredLatitude - resolution >= -LAT_MAX) {
        recoveredLatitude -= resolution;
    } else if (refLat - halfResolution > recoveredLatitude && recoveredLatitude + resolution <= LAT_MAX) {
        recoveredLatitude += resolution;
    }
    if (refLng + halfResolution < recoveredLongitude) {
        recoveredLongitude -= resolution;
    } else if (refLng - halfResolution > recoveredLongitude) {
        recoveredLongitude += resolution;
    }
    return encodeFullPlusCode(recoveredLatitude, recoveredLongitude, recovered.codeLength);
}

export function matchHondurasLocality(text) {
    const folded = foldText(text);
    if (!folded) return null;
    let best = null;
    for (const row of HONDURAS_LOCALITIES) {
        const key = foldText(row.name);
        if (!key) continue;
        const re = new RegExp(`(?:^|[^a-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`);
        if (!re.test(folded)) continue;
        const better = !best
            || (!!row.city && !best.city)
            || (!!row.city === !!best.city && key.length > foldText(best.name).length);
        if (better) best = row;
    }
    return best ? { name: best.name, lat: best.lat, lng: best.lng } : null;
}

export function extractPlusCodeMatch(text) {
    const raw = String(text || '');
    const match = PLUS_CODE_RE.exec(raw);
    if (!match) return null;
    const code = match[1].toUpperCase();
    if (!isValidPlusCode(code)) return null;
    const before = raw.slice(0, match.index).trim();
    const after = raw.slice(match.index + match[1].length).trim();
    const locality = [before, after].filter(Boolean).join(' ').replace(/^[,;\s]+|[,;\s]+$/g, '').trim();
    return { code, locality, index: match.index };
}

function formatCoordLabel(lat, lng) {
    return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
}

function cleanLocalityLabel(locality) {
    return String(locality || '')
        .replace(/\b\d{5}\b/g, '')
        .replace(/\bHonduras\b/ig, '')
        .replace(/\s*,\s*,+/g, ',')
        .replace(/^[,.\s]+|[,.\s]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function labelForResolvedPlace({ lat, lng, locality, plusCode, fallback } = {}) {
    const cleaned = cleanLocalityLabel(locality);
    if (cleaned && plusCode) {
        const city = matchHondurasLocality(cleaned);
        const parts = cleaned.split(',').map((p) => p.trim()).filter(Boolean)
            .filter((p) => !/^(francisco morazan|cortes|atlantida|olancho|copan|lempira|intibuca|valle|la paz|colon|islas de la bahia|gracias a dios|honduras)$/i.test(foldText(p)));
        const head = parts[0] || cleaned;
        if (city && !foldText(head).includes(foldText(city.name))) {
            return `${head}, ${city.name} (${plusCode})`;
        }
        return `${parts.slice(0, 2).join(', ') || cleaned} (${plusCode})`;
    }
    if (cleaned) return cleaned;
    if (plusCode && isValidLatLng(lat, lng)) return `${formatCoordLabel(lat, lng)} (${plusCode})`;
    if (fallback) return String(fallback);
    if (isValidLatLng(lat, lng)) return formatCoordLabel(lat, lng);
    return '';
}

function resultOf({ lat, lng, label, kind, plusCode, locality, resolvedUrl }) {
    if (!isValidLatLng(lat, lng)) return null;
    return {
        lat: Number(lat),
        lng: Number(lng),
        label: label || formatCoordLabel(lat, lng),
        kind: kind || 'coords',
        plusCode: plusCode || null,
        locality: locality || null,
        resolvedUrl: resolvedUrl || null,
    };
}

function parseDecimalPair(text) {
    const raw = String(text || '').trim();
    const match = raw.match(/^\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*\)?$/);
    if (!match) return null;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (!isValidLatLng(lat, lng)) return null;
    if (Math.abs(lat) > 90) return null;
    return resultOf({ lat, lng, label: formatCoordLabel(lat, lng), kind: 'decimal' });
}

function dmsToDecimal(deg, min, sec, hemi) {
    const sign = /[SW]/i.test(hemi) ? -1 : 1;
    const value = Math.abs(Number(deg)) + (Number(min) || 0) / 60 + (Number(sec) || 0) / 3600;
    return sign * value;
}

function parseDms(text) {
    const raw = String(text || '').trim();
    const dms = String.raw`(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:\.\d+)?)\s*["″”]?\s*([NSEW])`;
    const re = new RegExp(`${dms}\\s*[,;]?\\s*${dms}`, 'i');
    const match = raw.match(re);
    if (!match) return null;
    const a = { deg: match[1], min: match[2], sec: match[3], hemi: match[4].toUpperCase() };
    const b = { deg: match[5], min: match[6], sec: match[7], hemi: match[8].toUpperCase() };
    let latPart = a;
    let lngPart = b;
    if (/[EW]/.test(a.hemi) && /[NS]/.test(b.hemi)) {
        latPart = b;
        lngPart = a;
    }
    if (!/[NS]/.test(latPart.hemi) || !/[EW]/.test(lngPart.hemi)) return null;
    const lat = dmsToDecimal(latPart.deg, latPart.min, latPart.sec, latPart.hemi);
    const lng = dmsToDecimal(lngPart.deg, lngPart.min, lngPart.sec, lngPart.hemi);
    if (!isValidLatLng(lat, lng)) return null;
    return resultOf({ lat, lng, label: formatCoordLabel(lat, lng), kind: 'dms' });
}

function firstUrlInText(text) {
    const match = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
    if (match) return match[0].replace(/[),.;]+$/, '');
    const geo = String(text || '').match(/\bgeo:[^\s<>"']+/i);
    return geo ? geo[0] : '';
}

export function extractGoogleMapsShareUrl(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const candidate = firstUrlInText(raw) || raw;
    try {
        const url = new URL(candidate);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        const host = url.hostname.toLowerCase();
        if (host === 'maps.app.goo.gl') return url.toString();
        if (host === 'goo.gl' && url.pathname.toLowerCase().startsWith('/maps')) return url.toString();
        return null;
    } catch (_) {
        return null;
    }
}

function parseCoordPairFromString(value) {
    const raw = decodeURIComponent(String(value || '').replace(/\+/g, ' ')).trim();
    const match = raw.match(/(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/);
    if (!match) return null;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    return isValidLatLng(lat, lng) ? { lat, lng } : null;
}

export function parseGoogleMapsUrl(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    const geo = raw.match(/^geo:\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/i);
    if (geo) {
        const lat = Number(geo[1]);
        const lng = Number(geo[2]);
        return resultOf({ lat, lng, label: formatCoordLabel(lat, lng), kind: 'url', resolvedUrl: raw });
    }

    let url;
    try {
        url = new URL(firstUrlInText(raw) || raw);
    } catch (_) {
        return null;
    }
    const host = url.hostname.toLowerCase();
    const looksGoogle = MAP_HOSTS.has(host) || host.endsWith('.google.com') || host.endsWith('.google.hn')
        || /google\./.test(host) || raw.includes('google.') || raw.includes('goo.gl');
    if (!looksGoogle && !raw.includes('@') && !raw.includes('!3d')) {
        // still allow a pasted maps path if it has coord markers
    }

    const href = url.href;
    const bang = href.match(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
    if (bang) {
        const lat = Number(bang[1]);
        const lng = Number(bang[2]);
        const found = resultOf({ lat, lng, label: formatCoordLabel(lat, lng), kind: 'url', resolvedUrl: href });
        if (found) return found;
    }

    const at = href.match(/@(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/);
    if (at) {
        const lat = Number(at[1]);
        const lng = Number(at[2]);
        const found = resultOf({ lat, lng, label: formatCoordLabel(lat, lng), kind: 'url', resolvedUrl: href });
        if (found) return found;
    }

    for (const key of ['q', 'll', 'query', 'destination', 'daddr', 'sll', 'center']) {
        const value = url.searchParams.get(key);
        if (!value) continue;
        const pair = parseCoordPairFromString(value);
        if (pair) {
            return resultOf({
                lat: pair.lat,
                lng: pair.lng,
                label: formatCoordLabel(pair.lat, pair.lng),
                kind: 'url',
                resolvedUrl: href,
            });
        }
        const nestedPlus = extractPlusCodeMatch(value);
        if (nestedPlus) {
            const parsed = parsePlusCodeInput(value, {});
            if (parsed) return { ...parsed, kind: 'url', resolvedUrl: href };
        }
    }

    const pathPlus = extractPlusCodeMatch(decodeURIComponent(url.pathname.replace(/\+/g, ' ')));
    if (pathPlus) {
        const parsed = parsePlusCodeInput(`${pathPlus.code} ${pathPlus.locality}`.trim(), {});
        if (parsed) return { ...parsed, kind: 'url', resolvedUrl: href };
    }

    if (looksGoogle) {
        const loose = parseCoordPairFromString(href);
        if (loose && (href.includes('maps') || href.includes('q=') || href.includes('ll='))) {
            return resultOf({
                lat: loose.lat,
                lng: loose.lng,
                label: formatCoordLabel(loose.lat, loose.lng),
                kind: 'url',
                resolvedUrl: href,
            });
        }
    }
    return null;
}

function parsePlusCodeInput(text, opts = {}) {
    const found = extractPlusCodeMatch(text);
    if (!found) return null;
    const { code, locality } = found;
    if (isFullPlusCode(code)) {
        const decoded = decodePlusCode(code);
        if (!decoded) return null;
        return resultOf({
            lat: decoded.lat,
            lng: decoded.lng,
            label: labelForResolvedPlace({
                lat: decoded.lat,
                lng: decoded.lng,
                locality,
                plusCode: code,
            }),
            kind: 'plus-full',
            plusCode: code,
            locality,
        });
    }
    if (!isShortPlusCode(code)) return null;

    const table = matchHondurasLocality(locality);
    const refLat = table ? table.lat : Number(opts.refLat);
    const refLng = table ? table.lng : Number(opts.refLng);
    if (!Number.isFinite(refLat) || !Number.isFinite(refLng)) return null;
    const recovered = recoverNearest(code, refLat, refLng);
    if (!recovered) return null;
    const decoded = decodePlusCode(recovered);
    if (!decoded) return null;
    return resultOf({
        lat: decoded.lat,
        lng: decoded.lng,
        label: labelForResolvedPlace({
            lat: decoded.lat,
            lng: decoded.lng,
            locality: locality || table?.name,
            plusCode: code,
        }),
        kind: 'plus-short',
        plusCode: code,
        locality: locality || table?.name || null,
        recoveredCode: recovered,
    });
}

/**
 * Interpreta un texto pegado o escrito. Devuelve null si es una dirección normal.
 * opts.refLat / opts.refLng: punto de referencia para Plus Codes cortos.
 */
export function parseGoogleCoords(input, opts = {}) {
    const text = String(input || '').trim();
    if (!text) return null;

    const share = extractGoogleMapsShareUrl(text);
    if (share) return null;

    const fromUrl = parseGoogleMapsUrl(text);
    if (fromUrl) return fromUrl;

    const decimal = parseDecimalPair(text);
    if (decimal) return decimal;

    const dms = parseDms(text);
    if (dms) return dms;

    const plus = parsePlusCodeInput(text, opts);
    if (plus) return plus;

    return null;
}

export function looksLikeGoogleLocationInput(input) {
    const text = String(input || '').trim();
    if (!text) return false;
    if (extractGoogleMapsShareUrl(text)) return true;
    if (parseGoogleMapsUrl(text)) return true;
    if (parseDecimalPair(text) || parseDms(text)) return true;
    return !!extractPlusCodeMatch(text);
}

export function shortPlusNeedsReference(input, opts = {}) {
    const found = extractPlusCodeMatch(input);
    if (!found || !isShortPlusCode(found.code)) return false;
    if (matchHondurasLocality(found.locality)) return false;
    return !(Number.isFinite(Number(opts.refLat)) && Number.isFinite(Number(opts.refLng)));
}
