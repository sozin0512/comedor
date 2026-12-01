/** Distancia por calle para cotizaciones del servidor (WhatsApp). Sin Google. */

const PUBLIC_OSRM = 'https://router.project-osrm.org';
const FACTOR = 1.35;

function baseUrl() {
    return String(process.env.OSRM_URL || PUBLIC_OSRM).replace(/\/$/, '');
}

function haversineMeters(a, b) {
    const R = 6371000;
    const dLat = (b.lat - a.lat) * Math.PI / 180;
    const dLng = (b.lng - a.lng) * Math.PI / 180;
    const s = Math.sin(dLat / 2) ** 2
        + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function straightKm(a, b) {
    const m = haversineMeters(a, b);
    if (!Number.isFinite(m)) return 0;
    return Math.round((m / 1000) * FACTOR * 10) / 10;
}

async function osrmKm(a, b) {
    const url = `${baseUrl()}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`;
    let last = null;
    for (let i = 0; i < 2; i++) {
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(String(res.status));
            const json = await res.json();
            const meters = Number(json?.routes?.[0]?.distance);
            if (json.code === 'Ok' && meters > 0) {
                return { km: Math.round((meters / 1000) * 10) / 10, estimated: false, source: 'osrm' };
            }
            throw new Error(json.code || 'empty');
        } catch (err) {
            last = err;
        }
    }
    return { km: straightKm(a, b), estimated: true, source: 'straight', error: String(last?.message || last || '') };
}

module.exports = { osrmKm, straightKm, haversineMeters };
