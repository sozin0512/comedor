/**
 * Sustituto de google.maps cuando APP_CONFIG.mapProvider es 'osm'.
 * MapLibre + teselas OpenFreeMap (sin clave). Las rutas salen de osm-geo.js (OSRM).
 * Se instala en window.google para que maps-init.js siga dibujando marcadores y la línea.
 */
import { chooseSearchBias, drivingRoute, geocodeQuery, reverseGeocode, searchPlaces } from './osm-geo.js';
import {
    commitGoogleLocationOnField,
    googleLocationSuggestion,
    installGoogleCoordsResolver,
    looksLikeGoogleLocationInput,
    resolveGoogleLocationInput,
} from './google-coords-resolve.mjs';

installGoogleCoordsResolver();

async function searchPlacesOrGoogleCoords(query, opts = {}) {
    const q = String(query || '').trim();
    if (looksLikeGoogleLocationInput(q)) {
        const resolved = await resolveGoogleLocationInput(q).catch(() => null);
        const suggestion = googleLocationSuggestion(resolved);
        if (suggestion) return [suggestion];
    }
    return searchPlaces(q, opts);
}

const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
let seq = 0;

function num(v) {
    return typeof v === 'function' ? v() : v;
}
function latLngOf(p) {
    if (!p) return null;
    if (p instanceof LatLng) return p;
    const lat = num(p.lat ?? p.latitude);
    const lng = num(p.lng ?? p.lon ?? p.longitude);
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return null;
    return new LatLng(Number(lat), Number(lng));
}
function pathOf(raw) {
    if (!raw) return [];
    const arr = raw.getArray ? raw.getArray() : raw;
    return (Array.isArray(arr) ? arr : []).map(latLngOf).filter(Boolean);
}

class LatLng {
    constructor(lat, lng) { this._lat = lat; this._lng = lng; }
    lat() { return this._lat; }
    lng() { return this._lng; }
}
class LatLngBounds {
    constructor(sw, ne) {
        this._empty = true;
        if (sw && ne) { this.extend(sw); this.extend(ne); }
    }
    extend(p) {
        const ll = latLngOf(p);
        if (!ll) return this;
        if (this._empty) {
            this._s = this._n = ll.lat();
            this._w = this._e = ll.lng();
            this._empty = false;
        } else {
            this._s = Math.min(this._s, ll.lat());
            this._n = Math.max(this._n, ll.lat());
            this._w = Math.min(this._w, ll.lng());
            this._e = Math.max(this._e, ll.lng());
        }
        return this;
    }
    isEmpty() { return this._empty; }
    getSouthWest() { return new LatLng(this._s, this._w); }
    getNorthEast() { return new LatLng(this._n, this._e); }
    getCenter() { return new LatLng((this._s + this._n) / 2, (this._w + this._e) / 2); }
}
class Point { constructor(x, y) { this.x = x; this.y = y; } }
class Size { constructor(w, h) { this.width = w; this.height = h; } }

function listen(obj, name, fn) {
    if (!obj._ls) obj._ls = {};
    (obj._ls[name] ||= []).push(fn);
    return { remove() { obj._ls[name] = (obj._ls[name] || []).filter((f) => f !== fn); } };
}
function emit(obj, name, ev) {
    (obj._ls?.[name] || []).slice().forEach((fn) => { try { fn(ev); } catch (_) {} });
}

class MarkerBase {
    constructor(opts = {}) {
        this._pos = latLngOf(opts.position || opts);
        this._title = opts.title || '';
        this._map = null;
        this._pin = null;
        this._el = opts.content instanceof HTMLElement ? opts.content : this._build(opts);
        if (opts.map) this.setMap(opts.map);
    }
    _build(opts) {
        const el = document.createElement('div');
        el.className = 'hr-osm-marker';
        el.style.cssText = 'width:28px;height:28px;border-radius:50% 50% 50% 0;background:#2563eb;border:2px solid #fff;transform:rotate(-45deg);box-shadow:0 1px 4px rgba(0,0,0,.35)';
        const icon = opts.icon?.url || (typeof opts.icon === 'string' ? opts.icon : '');
        if (icon) {
            el.style.background = 'transparent';
            el.style.border = '0';
            el.style.transform = 'none';
            el.style.width = `${opts.icon?.scaledSize?.width || 36}px`;
            el.style.height = `${opts.icon?.scaledSize?.height || 36}px`;
            const img = document.createElement('img');
            img.src = icon;
            img.alt = '';
            img.style.width = '100%';
            img.style.height = '100%';
            el.appendChild(img);
        }
        if (this._title) el.title = this._title;
        return el;
    }
    setMap(map) {
        this._pin?.remove();
        this._pin = null;
        this._map = map || null;
        const ml = map?._ml;
        if (!ml || !this._pos || !window.maplibregl) return;
        this._pin = new window.maplibregl.Marker({ element: this._el, anchor: 'bottom' })
            .setLngLat([this._pos.lng(), this._pos.lat()])
            .addTo(ml);
        this._el.addEventListener('click', () => emit(this, 'click', { latLng: this._pos }));
    }
    set map(m) { this.setMap(m); }
    get map() { return this._map; }
    setPosition(p) {
        this._pos = latLngOf(p);
        if (this._pos) this._pin?.setLngLat([this._pos.lng(), this._pos.lat()]);
    }
    set position(p) { this.setPosition(p); }
    get position() { return this._pos; }
    getPosition() { return this._pos; }
    setTitle(title) {
        this._title = String(title || '');
        if (this._el) this._el.title = this._title;
    }
    set title(value) { this.setTitle(value); }
    get title() { return this._title || ''; }
    setIcon(icon) { this.setMap(this._map); this._el = this._build({ icon, title: this._title }); if (this._map) this.setMap(this._map); }
    setVisible(on) { if (this._el) this._el.style.display = on ? '' : 'none'; }
    addListener(name, fn) { return listen(this, name, fn); }
}
class Marker extends MarkerBase {}
class AdvancedMarkerElement extends MarkerBase {}
class PinElement {
    constructor(opts = {}) {
        const el = document.createElement('div');
        el.style.cssText = `width:22px;height:22px;border-radius:50%;background:${opts.background || '#16a34a'};border:2px solid #fff`;
        this.element = el;
    }
}

class Polyline {
    constructor(opts = {}) {
        this._id = `hr-line-${++seq}`;
        this._opts = { strokeColor: '#2563eb', strokeWeight: 5, strokeOpacity: 0.9, ...opts };
        this._path = pathOf(opts.path);
        this._map = null;
        if (opts.map) this.setMap(opts.map);
    }
    setOptions(o) { Object.assign(this._opts, o || {}); if (o?.path) this._path = pathOf(o.path); this._draw(); }
    setPath(p) { this._path = pathOf(p); this._draw(); }
    getPath() {
        const arr = this._path;
        return {
            getLength: () => arr.length,
            getAt: (i) => arr[i],
            forEach: (fn) => arr.forEach(fn),
            getArray: () => arr.slice(),
        };
    }
    setMap(map) {
        const next = map || null;
        if (next === this._map && next?._ml?.getLayer?.(this._id)) return;
        this._remove();
        this._map = next;
        this._draw();
    }
    getMap() { return this._map; }
    set map(m) { this.setMap(m); }
    _remove() {
        const ml = this._map?._ml;
        if (!ml) return;
        try { if (ml.getLayer(this._id)) ml.removeLayer(this._id); } catch (_) {}
        try { if (ml.getSource(this._id)) ml.removeSource(this._id); } catch (_) {}
    }
    _draw() {
        const ml = this._map?._ml;
        if (!ml || this._path.length < 2) return;
        const data = {
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: this._path.map((p) => [p.lng(), p.lat()]) },
        };
        const paint = {
            'line-color': this._opts.strokeColor || '#2563eb',
            'line-width': Number(this._opts.strokeWeight) || 5,
            'line-opacity': this._opts.strokeOpacity == null ? 0.9 : Number(this._opts.strokeOpacity),
        };
        if (!ml.getSource(this._id)) {
            ml.addSource(this._id, { type: 'geojson', data });
            ml.addLayer({ id: this._id, type: 'line', source: this._id, paint });
        } else {
            ml.getSource(this._id).setData(data);
            Object.entries(paint).forEach(([k, v]) => { try { ml.setPaintProperty(this._id, k, v); } catch (_) {} });
        }
    }
}

function circlePoly(center, radius) {
    const ll = latLngOf(center);
    if (!ll) return [];
    const coords = [];
    const R = 6378137;
    for (let i = 0; i <= 48; i += 1) {
        const br = (i / 48) * Math.PI * 2;
        const lat = Math.asin(Math.sin(ll.lat() * Math.PI / 180) * Math.cos(radius / R) + Math.cos(ll.lat() * Math.PI / 180) * Math.sin(radius / R) * Math.cos(br));
        const lng = ll.lng() * Math.PI / 180 + Math.atan2(Math.sin(br) * Math.sin(radius / R) * Math.cos(ll.lat() * Math.PI / 180), Math.cos(radius / R) - Math.sin(ll.lat() * Math.PI / 180) * Math.sin(lat));
        coords.push([lng * 180 / Math.PI, lat * 180 / Math.PI]);
    }
    return coords;
}
class Circle {
    constructor(opts = {}) {
        this._id = `hr-circle-${++seq}`;
        this._opts = opts;
        this._map = null;
        if (opts.map) this.setMap(opts.map);
    }
    setMap(map) { this._clear(); this._map = map || null; this._draw(); }
    set map(m) { this.setMap(m); }
    setCenter(c) { this._opts.center = c; this._draw(); }
    setOptions(o) { Object.assign(this._opts, o || {}); this._draw(); }
    _clear() {
        const ml = this._map?._ml;
        if (!ml) return;
        try { if (ml.getLayer(this._id)) ml.removeLayer(this._id); } catch (_) {}
        try { if (ml.getSource(this._id)) ml.removeSource(this._id); } catch (_) {}
    }
    _draw() {
        const ml = this._map?._ml;
        if (!ml) return;
        const ring = circlePoly(this._opts.center, Number(this._opts.radius) || 100);
        if (ring.length < 4) return;
        const data = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] } };
        if (!ml.getSource(this._id)) {
            ml.addSource(this._id, { type: 'geojson', data });
            ml.addLayer({
                id: this._id, type: 'fill', source: this._id,
                paint: { 'fill-color': this._opts.fillColor || '#f59e0b', 'fill-opacity': this._opts.fillOpacity ?? 0.25 },
            });
        } else ml.getSource(this._id).setData(data);
    }
}

class TrafficLayer {
    setMap() {}
    set map(_) {}
}

class OsmMap {
    constructor(el, opts = {}) {
        this._el = typeof el === 'string' ? document.getElementById(el) : el;
        this._ls = {};
        const c = latLngOf(opts.center) || new LatLng(14.4513, -87.6374);
        this._ml = new window.maplibregl.Map({
            container: this._el,
            style: STYLE,
            center: [c.lng(), c.lat()],
            zoom: opts.zoom || 14,
            attributionControl: true,
        });
        this._ml.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), 'top-right');
        this._ml.on('load', () => emit(this, 'idle', {}));
        this._ml.on('idle', () => emit(this, 'idle', {}));
        this._ml.on('dragend', () => emit(this, 'dragend', {}));
        this._ml.on('click', (e) => emit(this, 'click', { latLng: new LatLng(e.lngLat.lat, e.lngLat.lng) }));
        const note = document.createElement('div');
        note.textContent = '© OpenStreetMap · OpenFreeMap · búsqueda Photon';
        note.style.cssText = 'position:absolute;left:6px;bottom:6px;z-index:2;background:rgba(255,255,255,.88);font:11px/1.2 system-ui,sans-serif;padding:2px 6px;border-radius:4px;pointer-events:none';
        this._el.style.position = this._el.style.position || 'relative';
        this._el.appendChild(note);
    }
    setCenter(p) { const ll = latLngOf(p); if (ll) this._ml.setCenter([ll.lng(), ll.lat()]); }
    setZoom(z) { this._ml.setZoom(z); }
    panTo(p) { this.setCenter(p); }
    getCenter() { const c = this._ml.getCenter(); return new LatLng(c.lat, c.lng); }
    getZoom() { return this._ml.getZoom(); }
    getDiv() { return this._el; }
    getMapId() { return ''; }
    setOptions(o = {}) {
        if (o.center) this.setCenter(o.center);
        if (o.zoom != null) this.setZoom(o.zoom);
    }
    getBounds() {
        const b = this._ml.getBounds();
        const sw = b.getSouthWest();
        const ne = b.getNorthEast();
        return new LatLngBounds(new LatLng(sw.lat, sw.lng), new LatLng(ne.lat, ne.lng));
    }
    fitBounds(b, pad) {
        if (!b || b.isEmpty?.()) return;
        const sw = b.getSouthWest();
        const ne = b.getNorthEast();
        let padding = 48;
        if (typeof pad === 'number') padding = pad;
        else if (pad && (pad.top != null || pad.bottom != null || pad.left != null || pad.right != null)) {
            padding = {
                top: Number(pad.top) || 0,
                bottom: Number(pad.bottom) || 0,
                left: Number(pad.left) || 0,
                right: Number(pad.right) || 0,
            };
        }
        this._ml.fitBounds([[sw.lng(), sw.lat()], [ne.lng(), ne.lat()]], { padding, duration: 0 });
    }
    addListener(name, fn) { return listen(this, name, fn); }
    setTilt() {}
    setHeading() {}
}

class Geocoder {
    geocode(req, cb) {
        const done = (result, status) => { if (typeof cb === 'function') cb(result, status); };
        const run = async () => {
            if (req?.location) {
                const ll = latLngOf(req.location);
                const place = ll ? await reverseGeocode(ll.lat(), ll.lng()) : null;
                if (!place) return done([], 'ZERO_RESULTS');
                return done([{ formatted_address: place.label, geometry: { location: new LatLng(place.lat, place.lng) } }], 'OK');
            }
            const raw = req?.address || '';
            if (looksLikeGoogleLocationInput(raw)) {
                const resolved = await resolveGoogleLocationInput(raw);
                if (resolved) {
                    return done([{
                        formatted_address: resolved.label,
                        geometry: { location: new LatLng(resolved.lat, resolved.lng) },
                    }], 'OK');
                }
            }
            const place = await geocodeQuery(raw);
            if (!place) return done([], 'ZERO_RESULTS');
            return done([{ formatted_address: place.label, geometry: { location: new LatLng(place.lat, place.lng) } }], 'OK');
        };
        run().catch(() => done([], 'ERROR'));
    }
}

function currentSearchBias() {
    const gps = window.currentPassengerPos || window.currentUserPos || window.currentDriverPos;
    let mapCenter = null;
    try {
        const c = window.gMap?.getCenter?.();
        if (c) mapCenter = { lat: num(c.lat), lng: num(c.lng) };
    } catch (_) {}
    return chooseSearchBias({ gps, mapCenter });
}

function prediction(place) {
    return {
        place_id: place.placeId,
        description: place.label,
        structured_formatting: { main_text: place.name, secondary_text: place.label },
        text: { text: place.label, toString() { return place.label; } },
        mainText: { text: place.name, toString() { return place.name; } },
        toPlace() {
            return {
                location: { lat: place.lat, lng: place.lng },
                formattedAddress: place.label,
                displayName: place.name,
                id: place.placeId,
                fetchFields: async () => {},
            };
        },
    };
}

const places = {
    PlacesServiceStatus: { OK: 'OK', ZERO_RESULTS: 'ZERO_RESULTS' },
    AutocompleteSessionToken: class {},
    AutocompleteService: class {
        getPlacePredictions(req, cb) {
            const bias = req?.locationBias?.center || currentSearchBias();
            searchPlacesOrGoogleCoords(req?.input || '', { bias }).then((list) => {
                cb(list.map(prediction), list.length ? 'OK' : 'ZERO_RESULTS');
            }).catch(() => cb([], 'ERROR'));
        }
    },
    AutocompleteSuggestion: {
        async fetchAutocompleteSuggestions(req) {
            const list = await searchPlacesOrGoogleCoords(req?.input || '', {
                bias: req?.locationBias?.center || currentSearchBias(),
            });
            return { suggestions: list.map((p) => ({ placePrediction: prediction(p) })) };
        },
    },
    PlacesService: class {
        getDetails(req, cb) {
            const id = String(req?.placeId || '');
            const m = id.match(/^osm:(-?\d+\.?\d*),(-?\d+\.?\d*)$/);
            if (!m) { cb(null, 'ZERO_RESULTS'); return; }
            const lat = Number(m[1]);
            const lng = Number(m[2]);
            cb({
                name: '',
                formatted_address: `${lat}, ${lng}`,
                geometry: { location: new LatLng(lat, lng) },
            }, 'OK');
        }
    },
    Autocomplete: class {
        constructor(input) {
            this._input = input;
            this._place = null;
            let timer = 0;
            const box = document.createElement('div');
            box.style.cssText = 'position:absolute;z-index:30;background:#fff;border:1px solid #e2e8f0;border-radius:8px;max-height:220px;overflow:auto;width:100%';
            input.parentElement?.appendChild(box);
            input.addEventListener('input', () => {
                clearTimeout(timer);
                timer = setTimeout(async () => {
                    const list = await searchPlacesOrGoogleCoords(input.value, { bias: currentSearchBias() }).catch(() => []);
                    box.innerHTML = '';
                    list.forEach((p) => {
                        const b = document.createElement('button');
                        b.type = 'button';
                        b.textContent = p.label;
                        b.style.cssText = 'display:block;width:100%;text-align:left;padding:8px 10px;border:0;background:#fff;font:13px system-ui';
                        b.onclick = () => {
                            this._place = prediction(p).toPlace();
                            input.value = p.label;
                            box.innerHTML = '';
                            emit(this, 'place_changed', {});
                        };
                        box.appendChild(b);
                    });
                }, 250);
            });
        }
        addListener(name, fn) { return listen(this, name, fn); }
        getPlace() {
            const p = this._place;
            if (!p) return {};
            return {
                name: p.displayName,
                formatted_address: p.formattedAddress,
                geometry: { location: new LatLng(p.location.lat, p.location.lng) },
            };
        }
    },
};

async function computeRoutes(req) {
    const origin = latLngOf(req?.origin);
    const destination = latLngOf(req?.destination);
    if (!origin || !destination) return { routes: [] };
    const cfg = window.APP_CONFIG || {};
    const built = await drivingRoute(
        { lat: origin.lat(), lng: origin.lng() },
        { lat: destination.lat(), lng: destination.lng() },
        { config: cfg }
    );
    return { routes: built ? [built] : [] };
}

class DirectionsService {
    route(req, cb) {
        const origin = latLngOf(req?.origin);
        const destination = latLngOf(req?.destination);
        computeRoutes({ origin, destination }).then((res) => {
            const r = res.routes[0];
            if (!r) { cb(null, 'ZERO_RESULTS'); return; }
            cb({
                routes: [{
                    overview_path: r.path.map((p) => new LatLng(p.lat, p.lng)),
                    legs: [{ distance: { value: r.distanceMeters }, duration: { value: Math.round(r.durationMillis / 1000) } }],
                }],
            }, 'OK');
        }).catch(() => cb(null, 'ERROR'));
    }
}

const maps = {
    Map: OsmMap,
    Marker,
    LatLng,
    LatLngBounds,
    Point,
    Size,
    Polyline,
    Circle,
    TrafficLayer,
    Geocoder,
    DirectionsService,
    DirectionsStatus: { OK: 'OK' },
    places,
    marker: { AdvancedMarkerElement, PinElement },
    event: {
        addListener: (obj, name, fn) => (obj?.addListener ? obj.addListener(name, fn) : listen(obj, name, fn)),
        addListenerOnce(obj, name, fn) {
            const h = this.addListener(obj, name, (ev) => { h.remove?.(); fn(ev); });
            return h;
        },
        removeListener(h) { h?.remove?.(); },
        trigger(obj, name, ev) { emit(obj, name, ev || {}); },
    },
    SymbolPath: { CIRCLE: 0 },
    importLibrary(name) {
        if (name === 'places') return Promise.resolve(places);
        if (name === 'routes') return Promise.resolve({ Route: { computeRoutes } });
        if (name === 'marker') return Promise.resolve(maps.marker);
        if (name === 'geometry') return Promise.resolve({ spherical: {}, encoding: { decodePath: () => [] } });
        if (name === 'geocoding') return Promise.resolve({ Geocoder });
        return Promise.resolve({});
    },
};

if (!customElements.get('gmp-place-autocomplete')) {
    class PlaceBox extends HTMLElement {
        connectedCallback() {
            if (this.querySelector('input')) return;
            const input = document.createElement('input');
            input.className = 'hr-osm-ac';
            input.placeholder = this.getAttribute('placeholder') || '';
            input.autocomplete = 'off';
            input.style.cssText = 'width:100%;box-sizing:border-box;border:0;background:transparent;font:inherit;padding:14px 92px 14px 12px;outline:none';
            const list = document.createElement('div');
            list.setAttribute('role', 'listbox');
            list.hidden = true;
            list.style.cssText = 'position:fixed;z-index:6000;background:#fff;border-radius:12px;box-shadow:0 8px 24px rgba(15,23,42,.18);overflow:auto;max-height:240px';
            this.append(input);
            document.body.appendChild(list);
            const placeList = () => {
                const r = input.getBoundingClientRect();
                if (r.width < 40 || r.height < 8) {
                    list.hidden = true;
                    return false;
                }
                list.hidden = list.childElementCount === 0;
                list.style.left = `${Math.max(8, Math.round(r.left))}px`;
                list.style.top = `${Math.round(r.bottom + 4)}px`;
                list.style.width = `${Math.round(r.width)}px`;
                return true;
            };
            let timer = 0;
            const pickPlace = (p) => {
                input.value = String(p.label || '').replace(/^📍\s*/, '');
                list.innerHTML = '';
                list.hidden = true;
                const ev = new Event('gmp-select', { bubbles: true });
                ev.placePrediction = prediction({ ...p, label: input.value, name: p.name || input.value });
                this._hrPlacePickedAt = Date.now();
                this.dispatchEvent(ev);
            };
            const renderFound = (found) => {
                list.innerHTML = '';
                document.querySelectorAll('[role="listbox"]').forEach((other) => {
                    if (other !== list) other.hidden = true;
                });
                found.forEach((p) => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.textContent = p.label;
                    b.style.cssText = 'display:block;width:100%;text-align:left;padding:10px 12px;border:0;border-bottom:1px solid #f1f5f9;background:#fff;font:14px/1.3 system-ui';
                    b.addEventListener('click', () => pickPlace(p));
                    list.appendChild(b);
                });
                if (!found.length || !placeList()) list.hidden = true;
            };
            const runSearch = async (q, { immediate = false } = {}) => {
                const found = await searchPlacesOrGoogleCoords(q, { bias: currentSearchBias() }).catch(() => []);
                renderFound(found);
                return found;
            };
            input.addEventListener('input', () => {
                clearTimeout(timer);
                const q = input.value;
                const wait = looksLikeGoogleLocationInput(q) ? 40 : 280;
                timer = setTimeout(() => { void runSearch(q); }, wait);
            });
            input.addEventListener('paste', () => {
                setTimeout(async () => {
                    const q = input.value;
                    if (!looksLikeGoogleLocationInput(q)) return;
                    const found = await runSearch(q, { immediate: true });
                    if (found[0]?.googleCoords) pickPlace(found[0]);
                }, 0);
            });
            input.addEventListener('keydown', (ev) => {
                if (ev.key !== 'Enter') return;
                const first = list.querySelector('button');
                if (first && !list.hidden) {
                    ev.preventDefault();
                    first.click();
                    return;
                }
                if (!looksLikeGoogleLocationInput(input.value)) return;
                ev.preventDefault();
                void commitGoogleLocationOnField(this, input.value);
            });
            input.addEventListener('blur', () => {
                if (!looksLikeGoogleLocationInput(input.value)) return;
                void commitGoogleLocationOnField(this, input.value);
            });
        }
    }
    customElements.define('gmp-place-autocomplete', PlaceBox);
}

window.google = window.google || {};
window.google.maps = maps;
window.hrOsmActive = true;
window.hrMapProvider = () => 'osm';
window.hrOsmEmbedSrc = (lat, lng) => {
    const d = 0.008;
    const la = Number(lat);
    const ln = Number(lng);
    return `https://www.openstreetmap.org/export/embed.html?bbox=${(ln - d).toFixed(5)}%2C${(la - d).toFixed(5)}%2C${(ln + d).toFixed(5)}%2C${(la + d).toFixed(5)}&layer=mapnik&marker=${la.toFixed(5)}%2C${ln.toFixed(5)}`;
};

export { maps };
