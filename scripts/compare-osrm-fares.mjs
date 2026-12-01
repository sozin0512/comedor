/**
 * Tabla: distancia en línea recta ×1.35 (respaldo) contra OSRM público.
 * Google Routes no se llama: la facturación está cortada.
 * Pares típicos de Comayagua. Tarifa de ejemplo Taxi VIP: base 0 + L 19/km, mínima L 40.
 *
 * node scripts/compare-osrm-fares.mjs
 */
const BASE = 0;
const PER_KM = 19;
const MIN = 40;
const OSRM = process.env.OSRM_URL || 'https://router.project-osrm.org';

const pairs = [
    ['Parque Central', 'Hospital Santa Teresa', 14.4513, -87.6378, 14.4606, -87.6534],
    ['Parque Central', 'Mall Premier', 14.4513, -87.6378, 14.4492, -87.6248],
    ['Parque Central', 'Colonia Cabañas', 14.4513, -87.6378, 14.4465, -87.6415],
    ['Catedral', 'Campo La Sabana', 14.4552, -87.6405, 14.4628, -87.6310],
    ['Terminal', 'Barrio Torondón', 14.4480, -87.6450, 14.4538, -87.6342],
    ['Mercado', 'Colonia Escoto', 14.4502, -87.6388, 14.4395, -87.6360],
    ['Río Humuya', 'Independencia', 14.4440, -87.6480, 14.4478, -87.6335],
    ['La Libertad', 'Centro', 14.4588, -87.6295, 14.4513, -87.6378],
    ['San Jerónimo', 'Comayagua centro', 14.5120, -87.6160, 14.4513, -87.6378],
    ['Ajuterique', 'Comayagua centro', 14.3830, -87.7050, 14.4513, -87.6378],
    ['Villa de San Antonio', 'Mall', 14.3180, -87.6180, 14.4492, -87.6248],
    ['La Paz', 'Comayagua centro', 14.3190, -87.6790, 14.4513, -87.6378],
    ['Palmerola', 'Parque Central', 14.3820, -87.6210, 14.4513, -87.6378],
    ['Siguatepeque', 'Comayagua centro', 14.5970, -87.8320, 14.4513, -87.6378],
    ['El Rosario', 'Centro', 14.4680, -87.6120, 14.4513, -87.6378],
    ['Barrio Abajo', 'Hospital', 14.4470, -87.6395, 14.4606, -87.6534],
    ['Colonia Lomas', 'Terminal', 14.4565, -87.6505, 14.4480, -87.6450],
    ['Buenos Aires', 'Catedral', 14.4435, -87.6288, 14.4552, -87.6405]
];

function havKm(aLat, aLng, bLat, bLng) {
    const R = 6371;
    const dLat = (bLat - aLat) * Math.PI / 180;
    const dLng = (bLng - aLng) * Math.PI / 180;
    const s = Math.sin(dLat / 2) ** 2
        + Math.cos(aLat * Math.PI / 180) * Math.cos(bLat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.asin(Math.min(1, Math.sqrt(s)));
}
function fare(km) {
    return Math.max(MIN, Math.round(BASE + km * PER_KM));
}

const rows = [['Origen', 'Destino', 'Recta km', 'OSRM km', 'Min', 'L recta×1.35', 'L OSRM', 'Dif']];
for (const [from, to, aLat, aLng, bLat, bLng] of pairs) {
    const straight = havKm(aLat, aLng, bLat, bLng) * 1.35;
    let osrmKm = null;
    let minutes = null;
    try {
        const url = `${OSRM}/route/v1/driving/${aLng},${aLat};${bLng},${bLat}?overview=false`;
        const res = await fetch(url);
        const json = await res.json();
        const route = json?.routes?.[0];
        if (json.code === 'Ok' && route) {
            osrmKm = route.distance / 1000;
            minutes = Math.round(route.duration / 60);
        }
    } catch (_) {}
    const a = fare(straight);
    const b = osrmKm != null ? fare(osrmKm) : null;
    rows.push([
        from, to,
        straight.toFixed(2),
        osrmKm != null ? osrmKm.toFixed(2) : '—',
        minutes != null ? String(minutes) : '—',
        String(a),
        b != null ? String(b) : '—',
        b != null ? String(b - a) : '—'
    ]);
}

const width = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
for (const row of rows) {
    console.log(row.map((cell, i) => String(cell).padEnd(width[i])).join('  '));
}
console.log('\nGoogle Routes no se consultó (facturación cortada). Tarifa de ejemplo: base 0, L 19/km, mínima L 40.');
console.log('OSRM demo:', OSRM);
