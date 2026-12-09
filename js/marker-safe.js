/**
 * Actualiza un marcador sin asumir que es google.maps.Marker.
 * AdvancedMarkerElement usa .position, .title y .content.
 * El marcador del mapa OSM (osm-google-shim) tiene setPosition y setIcon,
 * y ahora también setTitle. Un sustituto a medias puede tener solo uno.
 * Nunca lanza: el GPS del conductor no puede depender del dibujo.
 */
export function applyDriverMarkerPatch(marker, patch = {}) {
    if (!marker || typeof marker !== 'object') return false;
    const pos = patch.position;
    const title = patch.title;
    const icon = patch.icon;
    const content = patch.content;
    try {
        if (pos != null) {
            if (typeof marker.setPosition === 'function') marker.setPosition(pos);
            else marker.position = pos;
        }
    } catch (_) {}
    try {
        if (icon != null && typeof marker.setIcon === 'function') marker.setIcon(icon);
    } catch (_) {}
    try {
        if (content != null) marker.content = content;
    } catch (_) {}
    try {
        if (title != null) {
            if (typeof marker.setTitle === 'function') marker.setTitle(title);
            else {
                marker.title = title;
                const el = marker.content || marker._el;
                if (el && typeof el === 'object') el.title = String(title);
            }
        }
    } catch (_) {}
    return true;
}

if (typeof window !== 'undefined') window.__hrApplyDriverMarkerPatch = applyDriverMarkerPatch;
