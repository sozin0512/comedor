/**
 * Genera worker/src/trip-alert-rules.js copiando, sin cambios, las reglas de avisos de viaje
 * de functions/index.js (Cloud Functions). Así el Worker elige conductores y arma el aviso
 * igual que el servidor viejo, sin reescribir la lógica a mano.
 *
 *   node worker/scripts/extract-trip-alert-rules.mjs
 *
 * Toma las declaraciones de ENTRY y, en cadena, todas las funciones/constantes de nivel
 * superior que usen. Si alguna toca Firestore/Admin (db, FieldValue, getMessaging…) falla:
 * esas partes se reescriben aparte en el Worker.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const SRC = path.join(root, 'functions/index.js');
const OUT = path.join(root, 'worker/src/trip-alert-rules.js');

const ENTRY = [
    'driverNewTripAlertTier', 'resolveTripZoneId', 'getDepartmentForZone',
    'requiredRideVehicleType', 'requiredFreightVehicleType', 'requiredVehicleTypesForTrip',
    'isFreightService', 'isDriverOnline', 'isDriverForTripPush', 'isDriverBlockedFromTripPush',
    'driverCanReceiveTripAlert', 'tripVehicleBadgeLabel', 'looksLikeFcmToken',
    'fcmTokenMapFromDoc', 'liveFcmTokenRecordsFromMaps', 'isHonduRideAlertType',
    'resolveAndroidPushAudio', 'absolutePushClickUrl',
    'TRIP_OFFER_PUSH_TTL_S', 'HONDU_ICONIC_PUSH_SOUND', 'PUSH_ICON',
];
const FORBIDDEN = /\b(db|FieldValue|getMessaging|getAuth|admin|onCall|onDocumentCreated|onDocumentUpdated|HttpsError|crypto)\b/;

const text = fs.readFileSync(SRC, 'utf8');
const lines = text.split('\n');

// Índice de declaraciones de nivel superior: nombre → línea de inicio.
const decl = new Map();
lines.forEach((ln, i) => {
    let m = ln.match(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/);
    if (m) { decl.set(m[1], { line: i, kind: 'function' }); return; }
    m = ln.match(/^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/);
    if (m) { decl.set(m[1], { line: i, kind: 'const' }); return; }
    m = ln.match(/^const\s+\{([^}]+)\}\s*=\s*require\(/);
    if (m) {
        m[1].split(',').map((s) => s.trim().split(':').pop().trim()).filter(Boolean)
            .forEach((n) => decl.set(n, { line: i, kind: 'destructure' }));
    }
});

/** Texto de la declaración que empieza en `start`, con llaves/corchetes balanceados. */
function spanFrom(start) {
    let depth = 0;
    let seenOpen = false;
    let quote = null;
    let out = '';
    for (let i = start; i < lines.length; i += 1) {
        const ln = lines[i];
        for (let j = 0; j < ln.length; j += 1) {
            const c = ln[j];
            const prev = ln[j - 1];
            if (quote) {
                if (c === quote && prev !== '\\') quote = null;
                continue;
            }
            // Comentario de línea (no confundir con `\/\/` dentro de una expresión regular).
            if (c === '/' && ln[j + 1] === '/' && (j === 0 || /[\s;{}(),]/.test(prev))) break;
            if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
            if (c === '{' || c === '[' || c === '(') { depth += 1; seenOpen = true; }
            if (c === '}' || c === ']' || c === ')') depth -= 1;
        }
        if (quote === '"' || quote === "'") quote = null; // strings de una línea
        out += `${ln}\n`;
        if (seenOpen && depth === 0) {
            const t = ln.trim();
            if (t.endsWith('}') || t.endsWith('};') || t.endsWith(');') || t.endsWith('];')) return out;
        }
        if (!seenOpen && /;\s*(\/\/.*)?$/.test(ln)) return out;
        if (seenOpen && depth === 0 && /;\s*(\/\/.*)?$/.test(ln)) return out;
    }
    throw new Error(`Sin cierre para la línea ${start + 1}`);
}

// const { a, b } = require('./mod') en varias líneas: cada nombre sale de ese módulo.
const fromModule = new Map();
for (const m of text.matchAll(/^const\s*\{([\s\S]*?)\}\s*=\s*require\('\.\/([\w-]+)'\);/gm)) {
    m[1].split(',').map((x) => x.trim().split(':').pop().trim()).filter(Boolean)
        .forEach((n) => { fromModule.set(n, m[2]); decl.delete(n); });
}

const picked = new Map();
const pickedFromModule = new Map();
const queue = [...ENTRY];
while (queue.length) {
    const name = queue.shift();
    if (picked.has(name) || pickedFromModule.has(name)) continue;
    if (fromModule.has(name)) { pickedFromModule.set(name, fromModule.get(name)); continue; }
    const d = decl.get(name);
    if (!d) throw new Error(`No encuentro ${name} en functions/index.js`);
    const body = spanFrom(d.line);
    const code = body.replace(/\/\/.*$/gm, '').replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
    if (FORBIDDEN.test(code)) throw new Error(`${name} usa Firestore/Admin: hay que reescribirlo en el Worker`);
    picked.set(name, { ...d, body });
    for (const other of [...decl.keys(), ...fromModule.keys()]) {
        if (!picked.has(other) && new RegExp(`\\b${other.replace(/\$/g, '\\$')}\\b`).test(code)) queue.push(other);
    }
}

// Ordenar como en el original (las constantes antes de usarse).
const ordered = [...picked.entries()].sort((a, b) => a[1].line - b[1].line);
const seenLines = new Set();
const requires = new Map();
let body = '';
for (const [, d] of ordered) {
    if (seenLines.has(d.line)) continue; // varios nombres de un mismo destructuring
    seenLines.add(d.line);
    body += d.body.replace(/require\('\.\/([\w-]+)'\)/g, (_, mod) => {
        const id = `__fn_${mod.replace(/-/g, '_')}`;
        requires.set(mod, id);
        return id;
    });
    body += '\n';
}
for (const [n, mod] of pickedFromModule) {
    const id = `__fn_${mod.replace(/-/g, '_')}`;
    requires.set(mod, id);
    body = `const ${n} = ${id}.${n};\n${body}`;
}
const imports = [...requires.entries()]
    .map(([mod, id]) => `import ${id} from '../../functions/${mod}.js';`).join('\n');
const exported = ENTRY.filter((n) => picked.has(n));

const header = `/**
 * GENERADO por worker/scripts/extract-trip-alert-rules.mjs — no editar a mano.
 * Copia textual de las reglas de avisos de viaje de functions/index.js (Cloud Functions),
 * para que el Worker elija conductores y arme el aviso igual que el servidor viejo.
 */
/* eslint-disable */
const process = { env: {} };
`;
fs.writeFileSync(OUT, `${header}${imports}\n\n${body}export {\n    ${exported.join(',\n    ')},\n};\n`);
console.log(`trip-alert-rules.js: ${picked.size} declaraciones (${exported.length} exportadas), módulos: ${[...requires.keys()].join(', ')}`);
