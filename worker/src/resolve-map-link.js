/**
 * Expande links cortos de Google Maps y saca lat/lng.
 * Solo https y hosts de Google: cada redirect se revisa para no abrir SSRF.
 */
import { parseGoogleCoords, parseGoogleMapsUrl } from './google-coords-parser.js';

export const MAP_LINK_HOSTS = Object.freeze([
    'maps.app.goo.gl',
    'goo.gl',
    'maps.google.com',
    'www.google.com',
    'google.com',
]);

const MAX_HOPS = 5;
const MAX_HTML = 256 * 1024;
const FETCH_HEADERS = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'User-Agent': 'Mozilla/5.0 (compatible; HonduRaite/1.0; +https://honduraite.com)',
};

function hostAllowed(hostname) {
    return MAP_LINK_HOSTS.includes(String(hostname || '').toLowerCase());
}

function isPrivateHost(hostname) {
    const host = String(hostname || '').toLowerCase();
    if (!host) return true;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
    if (host === '::1' || host === '[::1]') return true;
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!ipv4) return false;
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
}

export function validateMapLinkUrl(raw) {
    const text = String(raw || '').trim();
    if (!text) return { ok: false, status: 400, error: 'bad-request', message: 'Falta el link.' };
    let url;
    try {
        url = new URL(text);
    } catch (_) {
        return { ok: false, status: 400, error: 'bad-request', message: 'El link no es válido.' };
    }
    if (url.protocol !== 'https:') {
        return { ok: false, status: 400, error: 'bad-request', message: 'Solo se aceptan links https.' };
    }
    if (url.username || url.password) {
        return { ok: false, status: 400, error: 'bad-request', message: 'El link no es válido.' };
    }
    if (isPrivateHost(url.hostname) || !hostAllowed(url.hostname)) {
        return { ok: false, status: 400, error: 'bad-request', message: 'Ese link no es de Google Maps.' };
    }
    if (url.hostname.toLowerCase() === 'goo.gl' && !url.pathname.toLowerCase().startsWith('/maps')) {
        return { ok: false, status: 400, error: 'bad-request', message: 'Ese link no es de Google Maps.' };
    }
    return { ok: true, url };
}

function parseResolvedTarget(href, html = '') {
    const fromUrl = parseGoogleMapsUrl(href) || parseGoogleCoords(href);
    if (fromUrl) return fromUrl;
    const blob = String(html || '');
    if (!blob) return null;
    const fromHtmlUrl = parseGoogleMapsUrl(blob) || parseGoogleCoords(blob);
    if (fromHtmlUrl) return fromHtmlUrl;
    const patterns = [
        /!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/,
        /@(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/,
        /[?&](?:ll|q|query|destination|center)=(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/i,
        /\/maps\/(?:place|search|dir)\/(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/i,
    ];
    for (const re of patterns) {
        const match = blob.match(re);
        if (!match) continue;
        const parsed = parseGoogleCoords(`${match[1]}, ${match[2]}`);
        if (parsed) return parsed;
    }
    const refresh = blob.match(/url=(https:\/\/[^"'>\s]+)/i);
    if (refresh) {
        const nested = parseGoogleMapsUrl(refresh[1]) || parseGoogleCoords(refresh[1]);
        if (nested) return nested;
    }
    return null;
}

async function readLimitedText(response) {
    if (!response?.body) {
        const text = await response.text();
        return text.slice(0, MAX_HTML);
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (size < MAX_HTML) {
        const { done, value } = await reader.read();
        if (done) break;
        const piece = value instanceof Uint8Array ? value : new Uint8Array(value);
        const take = piece.byteLength + size > MAX_HTML ? piece.subarray(0, MAX_HTML - size) : piece;
        chunks.push(take);
        size += take.byteLength;
        if (take.byteLength < piece.byteLength) break;
    }
    try { await reader.cancel(); } catch (_) {}
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

function redirectTarget(current, response) {
    const location = response.headers.get('Location') || response.headers.get('location');
    if (!location) return null;
    try {
        return new URL(location, current);
    } catch (_) {
        return null;
    }
}

export async function resolveMapLink(rawUrl, { fetchImpl = fetch } = {}) {
    const checked = validateMapLinkUrl(rawUrl);
    if (!checked.ok) return checked;

    let current = checked.url;
    let lastResponse = null;
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
        const again = validateMapLinkUrl(current.toString());
        if (!again.ok) {
            return { ok: false, status: 400, error: 'bad-request', message: 'El link redirigió fuera de Google Maps.' };
        }
        let response;
        try {
            response = await fetchImpl(current.toString(), {
                method: 'GET',
                redirect: 'manual',
                headers: FETCH_HEADERS,
            });
        } catch (_) {
            return { ok: false, status: 422, error: 'unresolved', message: 'No se pudo abrir el link de Google Maps.' };
        }
        lastResponse = response;
        const status = Number(response.status) || 0;
        if (status >= 300 && status < 400) {
            if (hop === MAX_HOPS) {
                return { ok: false, status: 422, error: 'unresolved', message: 'El link de Google Maps dio demasiados redirects.' };
            }
            const next = redirectTarget(current, response);
            if (!next) {
                return { ok: false, status: 422, error: 'unresolved', message: 'El link de Google Maps no trajo destino.' };
            }
            const nextCheck = validateMapLinkUrl(next.toString());
            if (!nextCheck.ok) {
                return { ok: false, status: 400, error: 'bad-request', message: 'El link redirigió fuera de Google Maps.' };
            }
            current = nextCheck.url;
            continue;
        }

        const finalUrl = response.url && response.url !== current.toString() ? response.url : current.toString();
        const finalCheck = validateMapLinkUrl(finalUrl);
        if (!finalCheck.ok) {
            return { ok: false, status: 400, error: 'bad-request', message: 'El link redirigió fuera de Google Maps.' };
        }
        let parsed = parseResolvedTarget(finalCheck.url.toString());
        if (!parsed) {
            const html = await readLimitedText(response);
            parsed = parseResolvedTarget(finalCheck.url.toString(), html);
            if (!parsed) {
                const refresh = html.match(/url=(https:\/\/[^"'>\s]+)/i);
                if (refresh) {
                    const nested = validateMapLinkUrl(refresh[1]);
                    if (nested.ok) parsed = parseResolvedTarget(nested.url.toString(), html);
                    else {
                        return { ok: false, status: 400, error: 'bad-request', message: 'El link redirigió fuera de Google Maps.' };
                    }
                }
            }
        }
        if (!parsed) {
            return { ok: false, status: 422, error: 'unresolved', message: 'No se encontraron coordenadas en el link.' };
        }
        return {
            ok: true,
            status: 200,
            lat: parsed.lat,
            lng: parsed.lng,
            label: parsed.label,
            resolvedUrl: finalCheck.url.toString(),
        };
    }
    if (lastResponse) {
        return { ok: false, status: 422, error: 'unresolved', message: 'No se encontraron coordenadas en el link.' };
    }
    return { ok: false, status: 422, error: 'unresolved', message: 'No se pudo abrir el link de Google Maps.' };
}

export async function handleResolveMapLink(request, cors, json, { fetchImpl = fetch } = {}) {
    const url = new URL(request.url);
    const raw = url.searchParams.get('url') || '';
    const result = await resolveMapLink(raw, { fetchImpl });
    if (!result.ok) {
        return json(cors, result.status || 422, {
            ok: false,
            error: result.error || 'unresolved',
            message: result.message || 'No se pudo leer el link.',
        });
    }
    return json(cors, 200, {
        ok: true,
        lat: result.lat,
        lng: result.lng,
        label: result.label,
        resolvedUrl: result.resolvedUrl,
    });
}
