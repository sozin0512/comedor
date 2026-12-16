/** Quien sigue mirando. El latido es más corto que este plazo. */
export const VIEWER_TTL_MS = 40_000;
export const VIEWER_HEARTBEAT_MS = 10_000;

function seenAt(viewer) {
    return Number(viewer?.lastViewedAt || viewer?.viewedAt || 0);
}

/**
 * Une la lista anterior con la que acaba de llegar.
 * Una lectura vacía o fallida no borra a quien todavía está dentro del plazo.
 */
export function keepFreshViewers(previous, incoming, now = Date.now(), ttl = VIEWER_TTL_MS) {
    const map = new Map();
    for (const viewer of [...(previous || []), ...(incoming || [])]) {
        if (!viewer) continue;
        const at = seenAt(viewer);
        if (!at || now - at > ttl) continue;
        const key = viewer.driverId || `name:${String(viewer.name || '').toLowerCase()}`;
        const prev = map.get(key);
        if (!prev || at >= seenAt(prev)) map.set(key, viewer);
    }
    return [...map.values()];
}
