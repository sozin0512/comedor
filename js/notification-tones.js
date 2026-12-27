/**
 * Tonos propios HonduRaite (Web Audio + archivos subidos).
 * No usan el sonido del sistema del celular.
 * Web y nativo pueden mapear eventos a tonos distintos.
 * Admin configura en Personalización → aplica a todos (Firestore appSettings).
 */
import { isCapacitorNative } from './capacitor-native.js';
import {
    canonicalToneEvent,
    r2FallbackToneRecord,
    resolveToneWithR2Fallback,
} from './tone-r2-fallback.mjs';
import {
    formatClientOfferSpeech,
    formatDriverBoostSpeech,
    pickSpanishSpeechVoice,
    speechIsMuted,
    spokenAmountKey,
} from './spoken-trip-amount.mjs';

const PREFS_KEY = 'honduraite_notif_tone_map_v1';
const CUSTOM_KEY = 'honduraite_custom_tones_v1';
const MAX_CUSTOM_BYTES = 2.5 * 1024 * 1024; // 2.5 MB
const ALLOWED_AUDIO = /audio\/(mpeg|mp3|wav|wave|x-wav|ogg|webm|mp4|aac|x-m4a|m4a)|application\/ogg/i;

/** Eventos de notificación que se pueden mapear a un tono (Personalización admin) */
export const TONE_EVENTS = [
    { id: 'general', label: 'Aviso general', desc: 'Notificaciones normales (admin, versión, etc.)' },
    { id: 'chat', label: 'Chat', desc: 'Mensajes del chat de viaje' },
    {
        id: 'driver_offer',
        label: 'Conductor · nuevo viaje',
        desc: 'Push de oferta de viaje (app abierta o al tocar el aviso)'
    },
    {
        id: 'trip_price_boost',
        label: 'Conductor · cliente subió tarifa',
        desc: 'Cuando el pasajero aumenta el precio de la solicitud'
    },
    {
        id: 'passenger_counter',
        label: 'Conductor · contraoferta del pasajero',
        desc: 'El pasajero propone otro precio a tu oferta'
    },
    {
        id: 'ride_demand',
        label: 'Conductor · demanda (activar)',
        desc: 'Aviso para conductores offline: ponerse en línea'
    },
    {
        id: 'passenger_offer',
        label: 'Pasajero · oferta de precio',
        desc: 'Un conductor te ofreció / actualizó un precio'
    },
    {
        id: 'passenger_waiting',
        label: 'Pasajero · esperando conductor',
        desc: 'Se repite mientras busca conductor (hasta que acepten)'
    },
    {
        id: 'passenger_accepted',
        label: 'Pasajero · viaje aceptado',
        desc: 'Cuando un conductor acepta el viaje'
    },
    {
        id: 'driver_bid_chosen',
        label: 'Conductor · oferta elegida',
        desc: 'El pasajero eligió tu oferta'
    },
    {
        id: 'passenger_arrived',
        label: 'Pasajero · conductor llegó',
        desc: 'El conductor marcó llegada al punto de encuentro'
    },
    { id: 'staff_trip', label: 'Staff · viaje nuevo', desc: 'Admin / supervisor: viaje pendiente' },
    { id: 'freight', label: 'Flete / carga', desc: 'Alertas de flete o paila' },
    { id: 'moto_offer', label: 'Conductor · viaje en moto', desc: 'Oferta de viaje en moto' },
    { id: 'delivery_offer', label: 'Conductor · envío', desc: 'Envío o mandado, no pedido de tienda' },
    { id: 'store_delivery_offer', label: 'Conductor · pedido de tienda', desc: 'Entrega de restaurante o tienda' },
    { id: 'tow_offer', label: 'Conductor · grúa', desc: 'Viaje de grúa o remolque' },
    { id: 'deposit', label: 'Depósito / plazo', desc: 'Recordatorios y bloqueos de depósito' },
    {
        id: 'store_order',
        label: 'Tienda · pedido nuevo',
        desc: 'Emprendedor: llega un pedido a tu tienda virtual (push + sonido)'
    },
    {
        id: 'store_order_update',
        label: 'Tienda · actualización de pedido',
        desc: 'Cliente o negocio: el pedido cambió de estado (aceptado, listo, en camino…)'
    }
];

/** Catálogo de tonos sintetizados (id estable) */
export const TONE_CATALOG = [
    {
        id: 'soft_ding',
        name: 'Ding suave',
        flavor: 'web',
        blurb: 'Un toque corto y limpio — ideal para avisos web',
        notes: [{ f: 880, t: 0, d: 0.55, v: 0.22, wave: 'sine' }]
    },
    {
        id: 'web_chime',
        name: 'Campanita web',
        flavor: 'web',
        blurb: 'Dos notas suaves (estilo PWA / navegador)',
        notes: [
            { f: 740, t: 0, d: 0.18, v: 0.2, wave: 'sine' },
            { f: 988, t: 0.16, d: 0.35, v: 0.24, wave: 'sine' }
        ]
    },
    {
        id: 'web_bubble',
        name: 'Burbuja',
        flavor: 'web',
        blurb: 'Sube de tono, amable para chat o avisos ligeros',
        notes: [
            { f: 520, t: 0, d: 0.12, v: 0.18, wave: 'triangle' },
            { f: 680, t: 0.1, d: 0.12, v: 0.2, wave: 'triangle' },
            { f: 860, t: 0.2, d: 0.22, v: 0.22, wave: 'triangle' }
        ]
    },
    {
        id: 'native_pulse',
        name: 'Pulso nativo',
        flavor: 'native',
        blurb: 'Ritmo más marcado para la APK (se distingue del web)',
        notes: [
            { f: 660, t: 0, d: 0.12, v: 0.34, wave: 'square' },
            { f: 660, t: 0.18, d: 0.12, v: 0.34, wave: 'square' },
            { f: 880, t: 0.4, d: 0.28, v: 0.3, wave: 'triangle' }
        ]
    },
    {
        id: 'native_siren',
        name: 'Sirena corta',
        flavor: 'native',
        blurb: 'Urgente: ofertas y demanda en la app nativa',
        notes: [
            { f: 540, t: 0, d: 0.14, v: 0.36, wave: 'sawtooth' },
            { f: 900, t: 0.16, d: 0.14, v: 0.36, wave: 'sawtooth' },
            { f: 540, t: 0.34, d: 0.14, v: 0.34, wave: 'sawtooth' },
            { f: 1100, t: 0.52, d: 0.28, v: 0.32, wave: 'triangle' }
        ]
    },
    {
        id: 'trip_offer_rise',
        name: 'Oferta (ascenso)',
        flavor: 'shared',
        blurb: 'Do–Mi–Sol clásico de “hay viaje”',
        notes: [
            { f: 784, t: 0, d: 0.16, v: 0.32, wave: 'triangle' },
            { f: 1046, t: 0.2, d: 0.16, v: 0.32, wave: 'triangle' },
            { f: 1318, t: 0.4, d: 0.32, v: 0.38, wave: 'triangle' }
        ]
    },
    {
        id: 'staff_dispatch',
        name: 'Despacho staff',
        flavor: 'shared',
        blurb: 'Alerta de control para admin/supervisor',
        notes: [
            { f: 620, t: 0, d: 0.18, v: 0.42, wave: 'sawtooth' },
            { f: 920, t: 0.22, d: 0.18, v: 0.42, wave: 'sawtooth' },
            { f: 620, t: 0.48, d: 0.22, v: 0.48, wave: 'sawtooth' },
            { f: 1150, t: 0.78, d: 0.32, v: 0.4, wave: 'triangle' },
            { f: 620, t: 1.15, d: 0.14, v: 0.36, wave: 'sawtooth' }
        ]
    },
    {
        id: 'chat_pip',
        name: 'Pip de chat',
        flavor: 'shared',
        blurb: 'Pito corto y agudo para mensajes',
        notes: [{ f: 1200, t: 0, d: 0.28, v: 0.2, wave: 'sine' }]
    },
    {
        id: 'chat_double',
        name: 'Chat doble',
        flavor: 'shared',
        blurb: 'Dos pips — se oye bien en móvil',
        notes: [
            { f: 1100, t: 0, d: 0.1, v: 0.22, wave: 'sine' },
            { f: 1400, t: 0.14, d: 0.16, v: 0.24, wave: 'sine' }
        ]
    },
    {
        id: 'deposit_warn',
        name: 'Aviso depósito',
        flavor: 'shared',
        blurb: 'Tono grave → agudo para plazos y deudas',
        notes: [
            { f: 380, t: 0, d: 0.22, v: 0.3, wave: 'triangle' },
            { f: 520, t: 0.28, d: 0.22, v: 0.28, wave: 'triangle' },
            { f: 720, t: 0.56, d: 0.4, v: 0.26, wave: 'sine' }
        ]
    },
    {
        id: 'freight_horn',
        name: 'Claxon flete',
        flavor: 'shared',
        blurb: 'Más grueso y largo — fletes / carga',
        notes: [
            { f: 280, t: 0, d: 0.2, v: 0.4, wave: 'sawtooth' },
            { f: 340, t: 0.22, d: 0.2, v: 0.38, wave: 'sawtooth' },
            { f: 280, t: 0.5, d: 0.35, v: 0.42, wave: 'square' }
        ]
    },
    {
        id: 'success_ping',
        name: 'Éxito',
        flavor: 'shared',
        blurb: 'Confirmación positiva (depósito validado, etc.)',
        notes: [
            { f: 660, t: 0, d: 0.12, v: 0.22, wave: 'sine' },
            { f: 880, t: 0.12, d: 0.28, v: 0.26, wave: 'sine' }
        ]
    },
    {
        id: 'wait_tick',
        name: 'Espera (tick)',
        flavor: 'shared',
        blurb: 'Tick suave para repetir mientras el cliente espera conductor',
        notes: [
            { f: 620, t: 0, d: 0.1, v: 0.16, wave: 'sine' },
            { f: 780, t: 0.12, d: 0.16, v: 0.18, wave: 'triangle' }
        ]
    },
    {
        id: 'wait_pulse',
        name: 'Espera (pulso)',
        flavor: 'shared',
        blurb: 'Pulso más notorio para la espera (bueno en nativo)',
        notes: [
            { f: 480, t: 0, d: 0.12, v: 0.22, wave: 'triangle' },
            { f: 640, t: 0.18, d: 0.2, v: 0.2, wave: 'sine' }
        ]
    },
    {
        id: 'accepted_fanfare',
        name: 'Aceptado (fanfarria)',
        flavor: 'shared',
        blurb: 'Tres notas alegres cuando aceptan el viaje',
        notes: [
            { f: 659, t: 0, d: 0.12, v: 0.28, wave: 'triangle' },
            { f: 784, t: 0.14, d: 0.12, v: 0.3, wave: 'triangle' },
            { f: 988, t: 0.28, d: 0.35, v: 0.34, wave: 'sine' }
        ]
    },
    {
        id: 'store_cash_ring',
        name: 'Pedido tienda (caja)',
        flavor: 'shared',
        blurb: 'Timbre de caja · ideal para nuevo pedido al emprendedor',
        notes: [
            { f: 1200, t: 0, d: 0.08, v: 0.28, wave: 'square' },
            { f: 1600, t: 0.09, d: 0.1, v: 0.3, wave: 'square' },
            { f: 980, t: 0.22, d: 0.18, v: 0.26, wave: 'triangle' },
            { f: 1320, t: 0.42, d: 0.28, v: 0.32, wave: 'sine' }
        ]
    }
];

const BUILTIN_BY_ID = Object.fromEntries(TONE_CATALOG.map((t) => [t.id, t]));

/** Tonos personalizados en memoria (archivos subidos) */
let customTones = [];
let remoteToneState = { loaded: false, toneMap: null };
const spokenAmountSeen = new Set();

const DEFAULT_MAP_WEB = {
    general: 'web_chime',
    chat: 'chat_pip',
    driver_offer: 'trip_offer_rise',
    trip_price_boost: 'trip_offer_rise',
    passenger_counter: 'trip_offer_rise',
    ride_demand: 'trip_offer_rise',
    passenger_offer: 'success_ping',
    passenger_waiting: 'wait_tick',
    passenger_accepted: 'accepted_fanfare',
    passenger_arrived: 'accepted_fanfare',
    driver_bid_chosen: 'accepted_fanfare',
    staff_trip: 'staff_dispatch',
    freight: 'freight_horn',
    moto_offer: 'trip_offer_rise',
    delivery_offer: 'trip_offer_rise',
    store_delivery_offer: 'trip_offer_rise',
    tow_offer: 'trip_offer_rise',
    deposit: 'deposit_warn',
    store_order: 'store_cash_ring',
    store_order_update: 'web_chime'
};

const DEFAULT_MAP_NATIVE = {
    general: 'native_pulse',
    chat: 'chat_double',
    driver_offer: 'native_siren',
    trip_price_boost: 'native_siren',
    passenger_counter: 'native_siren',
    ride_demand: 'native_siren',
    passenger_offer: 'success_ping',
    passenger_waiting: 'wait_pulse',
    passenger_accepted: 'accepted_fanfare',
    passenger_arrived: 'accepted_fanfare',
    driver_bid_chosen: 'accepted_fanfare',
    staff_trip: 'staff_dispatch',
    freight: 'freight_horn',
    moto_offer: 'native_siren',
    delivery_offer: 'native_siren',
    store_delivery_offer: 'native_siren',
    tow_offer: 'native_siren',
    deposit: 'deposit_warn',
    store_order: 'store_cash_ring',
    store_order_update: 'native_pulse'
};

/** Intervalo del bucle de espera (ms) */
export const PASSENGER_WAIT_LOOP_MS = 2800;

let sharedCtx = null;
let lastFileAudio = null;
let loopTimer = null;
let loopEventId = null;
let loopPlatform = null;
/** Safari/iOS: Audio desbloqueado por gesto del usuario */
let audioUnlocked = false;
/** Pool de <audio> pre-calentados (Safari exige play() previo con gesto) */
const unlockedAudioPool = new Map();
/** URLs ya precalentadas en silencio (nunca re-play audible de warm) */
const warmedAudioUrls = new Set();
/** Buffers Web Audio decodificados (custom / URL) */
const decodedBufferCache = new Map();
let unlockInFlight = null;
let silentKeepAlive = null;
let pendingToneQueue = [];

function isSafariLike() {
    try {
        const ua = navigator.userAgent || '';
        const isIOS = /iPad|iPhone|iPod/i.test(ua)
            || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        const isSafari = /Safari/i.test(ua) && !/Chrome|CriOS|Chromium|Edg|Firefox|FxiOS/i.test(ua);
        return isIOS || isSafari;
    } catch (_) {
        return false;
    }
}

function getAudioContext() {
    try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        if (!sharedCtx || sharedCtx.state === 'closed') {
            sharedCtx = new AC();
        }
        return sharedCtx;
    } catch (_) {
        return null;
    }
}

async function resumeAudioContext() {
    const ctx = getAudioContext();
    if (!ctx) return null;
    try {
        if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
            await ctx.resume();
        }
    } catch (_) {}
    return ctx;
}

/** Mantiene vivo el AudioContext en Safari (si no, se vuelve a suspender) */
function startSilentKeepAlive() {
    if (silentKeepAlive || !sharedCtx) return;
    try {
        const ctx = sharedCtx;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0.00001;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        silentKeepAlive = { osc, gain };
    } catch (_) {}
}

function playSilentTick(ctx) {
    if (!ctx) return;
    try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0.00001;
        osc.connect(gain);
        gain.connect(ctx.destination);
        const t = ctx.currentTime;
        osc.start(t);
        osc.stop(t + 0.04);
    } catch (_) {}
}

function isAndroidWebView() {
    try {
        if (isCapacitorNative()) return true;
    } catch (_) {}
    try {
        return /Android/i.test(navigator.userAgent || '');
    } catch (_) {
        return false;
    }
}

function stopAllPooledAudio(exceptUrl = null) {
    try {
        unlockedAudioPool.forEach((audio, url) => {
            if (exceptUrl && url === exceptUrl) return;
            try {
                audio.pause();
                if (Number.isFinite(audio.currentTime)) audio.currentTime = 0;
                audio.muted = true;
                audio.volume = 0;
            } catch (_) {}
        });
    } catch (_) {}
}

/**
 * Tonos cuyo archivo no carga (p. ej. Firebase Storage responde 402 con la facturación
 * de Google apagada). Para esos se usa el tono de fábrica del evento: antes no sonaba nada.
 */
const brokenToneUrls = new Set();
function markToneUrlBroken(url) {
    if (!url || brokenToneUrls.has(url)) return;
    brokenToneUrls.add(url);
    try { console.warn('[tonos] archivo no disponible, se usa el tono de fábrica:', String(url).slice(0, 90)); } catch (_) {}
}
export function isToneUrlBroken(url) {
    return !!url && brokenToneUrls.has(url);
}
function watchAudioLoad(audio, url) {
    try {
        audio.addEventListener('error', () => markToneUrlBroken(url), { once: true });
    } catch (_) {}
    return audio;
}
/** Comprueba una vez cada archivo de tono personalizado (sin reproducirlo). */
function probeToneUrl(url) {
    if (!url || brokenToneUrls.has(url) || typeof fetch !== 'function') return;
    fetch(url, { mode: 'cors', credentials: 'omit', cache: 'force-cache' })
        .then((res) => { if (!res.ok) markToneUrlBroken(url); })
        .catch(() => {});
}

async function warmHtmlAudio(url) {
    if (!url) return null;
    // Ya precalentado: no volver a play() (eso es lo que hacía sonar TODOS los tonos en web)
    if (warmedAudioUrls.has(url) && unlockedAudioPool.has(url)) {
        return unlockedAudioPool.get(url);
    }
    try {
        let audio = unlockedAudioPool.get(url);
        if (!audio) {
            audio = new Audio();
            audio.preload = 'auto';
            audio.playsInline = true;
            audio.setAttribute('playsinline', 'true');
            audio.setAttribute('webkit-playsinline', 'true');
            watchAudioLoad(audio, url);
            audio.src = url;
            unlockedAudioPool.set(url, audio);
        }
        // APK / Android WebView: muted play() IGUAL suena. Solo preload.
        if (isAndroidWebView()) {
            try { audio.load?.(); } catch (_) {}
            audio.muted = true;
            audio.volume = 0;
            warmedAudioUrls.add(url);
            return audio;
        }
        // Siempre silencioso durante warm — NUNCA subir volumen aquí
        audio.muted = true;
        audio.volume = 0;
        try {
            const p = audio.play();
            if (p?.then) await p.catch(() => {});
        } catch (_) {}
        try {
            audio.pause();
            if (Number.isFinite(audio.duration) && audio.duration > 0) {
                audio.currentTime = 0;
            }
        } catch (_) {}
        // Dejar muteado hasta un playFileUrl real
        audio.muted = true;
        audio.volume = 0;
        warmedAudioUrls.add(url);
        return audio;
    } catch (_) {
        return null;
    }
}
async function prefetchDecodeBuffer(url) {
    if (!url || decodedBufferCache.has(url)) return decodedBufferCache.get(url) || null;
    try {
        const ctx = await resumeAudioContext();
        if (!ctx) return null;
        const res = await fetch(url, { mode: 'cors', credentials: 'omit', cache: 'force-cache' });
        if (!res.ok) { markToneUrlBroken(url); return null; }
        const ab = await res.arrayBuffer();
        const buf = await ctx.decodeAudioData(ab.slice(0));
        decodedBufferCache.set(url, buf);
        return buf;
    } catch (_) {
        // Safari sin CORS en el bucket: se usa <audio> del pool
        return null;
    }
}

function enqueuePendingTone(item) {
    if (!item || !item.type) return;
    const key = item.type === 'event'
        ? `e:${item.eventId}:${item.platform || ''}`
        : item.type === 'id'
            ? `i:${item.toneId}`
            : item.type === 'url'
                ? `u:${item.url}`
                : null;
    if (!key) return;
    // Sustituir pendiente del mismo tipo (evitar cola enorme)
    pendingToneQueue = pendingToneQueue.filter((x) => {
        const k = x.type === 'event'
            ? `e:${x.eventId}:${x.platform || ''}`
            : x.type === 'id'
                ? `i:${x.toneId}`
                : x.type === 'url'
                    ? `u:${x.url}`
                    : '';
        return k !== key;
    });
    pendingToneQueue.push(item);
    // Máximo 2 pendientes: el más reciente gana
    if (pendingToneQueue.length > 2) {
        pendingToneQueue = pendingToneQueue.slice(-2);
    }
}

function flushPendingTones() {
    if (!pendingToneQueue.length) return;
    // Solo el último (evita “suenan todos” al desbloquear audio en web)
    const last = pendingToneQueue[pendingToneQueue.length - 1];
    pendingToneQueue = [];
    try {
        if (last?.type === 'event') playEventTone(last.eventId, { platform: last.platform, _fromFlush: true });
        else if (last?.type === 'id') playToneById(last.toneId, { _fromFlush: true });
        else if (last?.type === 'url') playFileUrl(last.url);
    } catch (_) {}
}
export function unlockNotificationTones() {
    // Ya desbloqueado: no re-calentar ni vaciar colas de nuevo en cada click (web)
    if (audioUnlocked && sharedCtx && sharedCtx.state === 'running') {
        if (pendingToneQueue.length) flushPendingTones();
        return Promise.resolve(true);
    }
    if (unlockInFlight) return unlockInFlight;
    unlockInFlight = (async () => {
        try {
            const ctx = await resumeAudioContext();
            if (ctx) {
                playSilentTick(ctx);
                if (isSafariLike()) startSilentKeepAlive();
            }
            // Precalentar en SILENCIO solo tonos custom aún no warmed
            const urls = customTones.map((t) => t.url).filter(Boolean);
            await Promise.all(urls.map(async (url) => {
                await warmHtmlAudio(url);
                prefetchDecodeBuffer(url).catch(() => {});
            }));
            audioUnlocked = true;
            flushPendingTones();
        } catch (_) {
            // reintentar en el próximo gesto
        } finally {
            unlockInFlight = null;
        }
        return true;
    })();
    return unlockInFlight;
}
export function isNotificationAudioUnlocked() {
    return audioUnlocked && (!sharedCtx || sharedCtx.state === 'running');
}

function platformKey() {
    return isCapacitorNative() ? 'native' : 'web';
}

function defaultMapForPlatform(platform = platformKey()) {
    return { ...(platform === 'native' ? DEFAULT_MAP_NATIVE : DEFAULT_MAP_WEB) };
}

function loadCustomTonesLocal() {
    try {
        const raw = localStorage.getItem(CUSTOM_KEY);
        if (!raw) return [];
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr.filter((t) => t?.id && t?.url) : [];
    } catch (_) {
        return [];
    }
}

function persistCustomTonesLocal() {
    try {
        localStorage.setItem(CUSTOM_KEY, JSON.stringify(customTones));
    } catch (_) {}
}

/** Inicializa custom tones desde localStorage al arrancar */
export function initCustomTonesFromCache() {
    customTones = loadCustomTonesLocal();
    installR2FallbackTones();
}

export function getCustomTones() {
    return [...customTones];
}

export function setCustomTones(list = []) {
    customTones = (Array.isArray(list) ? list : [])
        .filter((t) => t?.id && (t.url || t.notes))
        .map((t) => ({
            id: String(t.id),
            name: String(t.name || 'Tono personalizado').slice(0, 60),
            flavor: 'custom',
            kind: t.kind || (t.url ? 'file' : 'synth'),
            blurb: t.blurb || 'Subido por admin',
            url: t.url || null,
            notes: t.notes || null,
            fileName: t.fileName || null,
            createdAt: t.createdAt || Date.now()
        }));
    persistCustomTonesLocal();
    return getCustomTones();
}

export function upsertCustomTone(tone) {
    if (!tone?.id) return getCustomTones();
    const next = getCustomTones().filter((t) => t.id !== tone.id);
    next.unshift({
        id: String(tone.id),
        name: String(tone.name || 'Tono personalizado').slice(0, 60),
        flavor: 'custom',
        kind: tone.kind || (tone.url ? 'file' : 'synth'),
        blurb: tone.blurb || 'Subido por admin',
        url: tone.url || null,
        notes: tone.notes || null,
        fileName: tone.fileName || null,
        createdAt: tone.createdAt || Date.now()
    });
    return setCustomTones(next);
}

export function removeCustomTone(toneId) {
    return setCustomTones(getCustomTones().filter((t) => t.id !== toneId));
}

export function getToneById(id) {
    if (!id) return null;
    if (BUILTIN_BY_ID[id]) return BUILTIN_BY_ID[id];
    return customTones.find((t) => t.id === id) || null;
}

export function listTones({ flavor = null, includeCustom = true } = {}) {
    let list = [...TONE_CATALOG];
    if (includeCustom) list = list.concat(customTones);
    if (!flavor) return list;
    if (flavor === 'custom') return customTones.slice();
    return list.filter((t) => t.flavor === flavor || t.flavor === 'shared' || t.flavor === 'custom');
}

/**
 * Preferencias:
 * { web: { eventId: toneId }, native: { ... } }
 */
export function loadTonePrefs() {
    const base = {
        web: defaultMapForPlatform('web'),
        native: defaultMapForPlatform('native')
    };
    try {
        const raw = localStorage.getItem(PREFS_KEY);
        if (!raw) return base;
        const parsed = JSON.parse(raw);
        if (parsed?.web && typeof parsed.web === 'object') {
            base.web = { ...base.web, ...parsed.web };
        }
        if (parsed?.native && typeof parsed.native === 'object') {
            base.native = { ...base.native, ...parsed.native };
        }
        if (!parsed.web && !parsed.native && typeof parsed === 'object') {
            TONE_EVENTS.forEach((ev) => {
                if (parsed[ev.id]) {
                    base.web[ev.id] = parsed[ev.id];
                    base.native[ev.id] = parsed[ev.id];
                }
            });
        }
    } catch (_) {}
    return base;
}

export function saveTonePrefs(prefs) {
    const next = {
        web: { ...defaultMapForPlatform('web'), ...(prefs?.web || {}) },
        native: { ...defaultMapForPlatform('native'), ...(prefs?.native || {}) }
    };
    try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch (_) {}
    return next;
}

/**
 * Aplica config remota (appSettings) para todos los usuarios.
 * @param {{ toneMap?: object, customTones?: array }} remote
 */
export function applyRemoteToneConfig(remote = {}) {
    remoteToneState = {
        loaded: true,
        toneMap: remote.toneMap && typeof remote.toneMap === 'object' ? remote.toneMap : (remoteToneState.toneMap || null),
    };
    if (Array.isArray(remote.customTones)) {
        setCustomTones(remote.customTones);
    }
    if (remote.toneMap && typeof remote.toneMap === 'object') {
        saveTonePrefs(remote.toneMap);
    }
    installR2FallbackTones();
    // No reproducir tonos al cargar config remota (en web sonaba "todo" al desbloquear).
    // Solo crear elementos <audio> muteados sin play; el warm real va en el primer gesto.
    try {
        customTones.forEach((t) => {
            if (!t?.url || unlockedAudioPool.has(t.url)) return;
            try {
                const audio = new Audio();
                audio.preload = 'auto';
                audio.playsInline = true;
                audio.muted = true;
                audio.volume = 0;
                watchAudioLoad(audio, t.url);
                audio.src = t.url;
                unlockedAudioPool.set(t.url, audio);
            } catch (_) {}
            probeToneUrl(t.url);
        });
    } catch (_) {}
return {
        toneMap: loadTonePrefs(),
        customTones: getCustomTones()
    };
}

const SERVICE_TONE_FALLBACK = new Set([
    'moto_offer', 'delivery_offer', 'store_delivery_offer', 'tow_offer', 'trip_price_boost'
]);

function rawToneAssignment(eventId, platform) {
    try {
        const raw = localStorage.getItem(PREFS_KEY);
        if (!raw) return '';
        const parsed = JSON.parse(raw);
        return String(parsed?.[platform]?.[eventId] || parsed?.[eventId] || '');
    } catch (_) {
        return '';
    }
}

export function toneEventForTrip(trip = {}, { boost = false } = {}) {
    if (boost) return 'trip_price_boost';
    const store = trip.storeOrder === true
        || trip.storeOrder === 'true'
        || trip.storeTrip === true
        || trip.storeTrip === 'true'
        || trip.isStoreDelivery === true
        || !!(trip.storeOrderId || trip.storeId || trip.deliveryDetails?.storeId);
    if (store) return 'store_delivery_offer';
    const svc = String(trip.serviceType || 'auto').toLowerCase();
    if (svc === 'moto') return 'moto_offer';
    if (svc === 'delivery') return 'delivery_offer';
    if (svc === 'freight' || svc === 'flete' || svc === 'flete_paila' || svc === 'flete_camion' || String(svc).startsWith('flete')) return 'freight';
    if (svc === 'tow' || svc === 'grua' || svc === 'remolque') return 'tow_offer';
    return 'driver_offer';
}

function installR2FallbackTones() {
    const extras = [];
    ['passenger_accepted', 'passenger_offer', 'passenger_arrived', 'passenger_counter', 'ride_demand', 'store_order_update', 'deposit', 'general', 'driver_bid_chosen']
        .forEach((eventId) => {
            const tone = r2FallbackToneRecord(eventId);
            if (tone && !customTones.some((item) => item.id === tone.id)) extras.push(tone);
        });
    if (extras.length) customTones = customTones.concat(extras);
}

export function getEventToneId(eventId, platform = platformKey()) {
    const canonical = canonicalToneEvent(eventId);
    installR2FallbackTones();
    const resolved = resolveToneWithR2Fallback(canonical, {
        remoteLoaded: remoteToneState.loaded,
        remoteToneMap: remoteToneState.toneMap,
        platform,
    });
    if (resolved.source === 'remote' || resolved.source === 'r2') {
        const tone = getToneById(resolved.toneId) || (resolved.url ? { id: resolved.toneId, url: resolved.url } : null);
        if (tone && !(tone.url && brokenToneUrls.has(tone.url))) return resolved.toneId;
    }
    eventId = canonical;
    const prefs = loadTonePrefs();
    const map = prefs[platform] || defaultMapForPlatform(platform);
    if (SERVICE_TONE_FALLBACK.has(eventId)) {
        const assigned = rawToneAssignment(eventId, platform);
        const builtIn = defaultMapForPlatform(platform)[eventId];
        if (!assigned || assigned === builtIn) return getEventToneId('driver_offer', platform);
    }
    const id = map[eventId] || defaultMapForPlatform(platform)[eventId] || 'soft_ding';
    const tone = getToneById(id);
    if (tone && !(tone.url && brokenToneUrls.has(tone.url))) return id;
    if (SERVICE_TONE_FALLBACK.has(eventId)) return getEventToneId('driver_offer', platform);
    // Tono borrado o con archivo que no carga: el de fábrica para este evento.
    const fallback = defaultMapForPlatform(platform)[eventId] || 'soft_ding';
    const fbTone = getToneById(fallback);
    if (fbTone && !(fbTone.url && brokenToneUrls.has(fbTone.url))) return fallback;
    return 'soft_ding';
}

function playNotes(notes = [], ctxOverride = null) {
    const ctx = ctxOverride || getAudioContext();
    if (!ctx || !notes.length) return false;
    // Safari: si sigue suspendido, no “fingir” éxito
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
        resumeAudioContext().then((c) => {
            if (c && c.state === 'running') playNotes(notes, c);
        }).catch(() => {});
        return false;
    }
    try {
        const endPad = 0.06;
        notes.forEach((n) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            const filter = ctx.createBiquadFilter();
            osc.type = n.wave || 'sine';
            osc.frequency.value = n.f;
            filter.type = 'lowpass';
            filter.frequency.value = Math.max(1200, (n.f || 800) * 1.8);
            const t0 = ctx.currentTime + (n.t || 0);
            const dur = Math.max(0.05, n.d || 0.2);
            // Safari suena más bajo: un poco más de volumen en iOS
            const baseVol = Math.min(0.6, Math.max(0.05, n.v ?? 0.28));
            const vol = isSafariLike() ? Math.min(0.65, baseVol * 1.25) : baseVol;
            gain.gain.setValueAtTime(0.0001, t0);
            gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
            osc.connect(filter);
            filter.connect(gain);
            gain.connect(ctx.destination);
            osc.start(t0);
            osc.stop(t0 + dur + endPad);
        });
        if (ctx.state === 'running') markToneStarted();
        return true;
    } catch (_) {
        return false;
    }
}

function playDecodedBuffer(buffer) {
    try {
        const ctx = getAudioContext();
        if (!ctx || !buffer || ctx.state !== 'running') return false;
        const src = ctx.createBufferSource();
        const gain = ctx.createGain();
        gain.gain.value = isSafariLike() ? 0.95 : 0.9;
        src.buffer = buffer;
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(0);
        markToneStarted();
        return true;
    } catch (_) {
        return false;
    }
}

function playFileUrl(url) {
    if (!url || brokenToneUrls.has(url)) return false;
    stopAllPooledAudio(url);

    // 1) Buffer Web Audio ya decodificado (más fiable que <audio> en Safari tras unlock)
    const cached = decodedBufferCache.get(url);
    if (cached && playDecodedBuffer(cached)) return true;

    // 2) Prefetch async para la próxima vez
    prefetchDecodeBuffer(url).then((buf) => {
        if (buf && !lastFileAudio) {
            // no auto-reproducir de nuevo si ya sonó por HTMLAudio
        }
    }).catch(() => {});

    try {
        if (lastFileAudio && lastFileAudio !== unlockedAudioPool.get(url)) {
            try {
                lastFileAudio.pause();
                lastFileAudio.currentTime = 0;
            } catch (_) {}
        }

        // Reusar elemento pre-calentado (Safari: play() sin gesto falla si es new Audio cada vez)
        let audio = unlockedAudioPool.get(url);
        if (!audio) {
            audio = new Audio();
            audio.preload = 'auto';
            audio.playsInline = true;
            audio.setAttribute('playsinline', 'true');
            audio.setAttribute('webkit-playsinline', 'true');
            watchAudioLoad(audio, url);
            audio.src = url;
            unlockedAudioPool.set(url, audio);
        }
        try {
            audio.pause();
            audio.currentTime = 0;
        } catch (_) {}
        audio.muted = false;
        audio.volume = isSafariLike() ? 1 : 0.9;
        lastFileAudio = audio;

        const p = audio.play();
        if (p?.then) {
            p.then(() => {
                audioUnlocked = true;
                markToneStarted();
            }).catch(() => {
                // Cola para el próximo gesto del usuario (Safari)
                enqueuePendingTone({ type: 'url', url });
                // Reintento corto tras resume + synth hondu de respaldo
                resumeAudioContext().then((ctx) => {
                    try {
                        audio.muted = false;
                        audio.play().catch(() => {
                            if (ctx?.state === 'running') {
                                playNotes(FILE_FAIL_FALLBACK_NOTES, ctx);
                            }
                        });
                    } catch (_) {
                        if (ctx?.state === 'running') playNotes(FILE_FAIL_FALLBACK_NOTES, ctx);
                    }
                });
            });
        }
        return true;
    } catch (_) {
        enqueuePendingTone({ type: 'url', url });
        return false;
    }
}

/** Fallback synth si el archivo custom no suena (Safari bloqueado / CORS) */
const FILE_FAIL_FALLBACK_NOTES = [
    { f: 784, t: 0, d: 0.14, v: 0.34, wave: 'triangle' },
    { f: 1046, t: 0.16, d: 0.14, v: 0.34, wave: 'triangle' },
    { f: 1318, t: 0.32, d: 0.28, v: 0.38, wave: 'sine' }
];

/** Reproduce un tono del catálogo o personalizado */
export function playToneById(toneId, opts = {}) {
    if (!opts._fromFlush) unlockNotificationTones();
    const tone = getToneById(toneId);
    if (!tone) return false;
    if (tone.url || tone.kind === 'file') {
        const ok = playFileUrl(tone.url);
        // Si el archivo no arranca ya, reforzar con synth hondu (Safari a veces mutea el primero)
        if (!ok || (isSafariLike() && !audioUnlocked)) {
            // Intento inmediato de synth de respaldo solo si context está running
            const ctx = getAudioContext();
            if (ctx?.state === 'running') {
                // No pisar el archivo si play() fue aceptado: en Safari ok=true pero puede fallar async
                // El catch de playFileUrl encola; aquí solo fallback si play devolvió false
                if (!ok) playNotes(tone.notes?.length ? tone.notes : FILE_FAIL_FALLBACK_NOTES, ctx);
            }
        }
        return ok;
    }
    if (tone.notes?.length) return playNotes(tone.notes);
    return false;
}

/**
 * v.111 · Un solo sonido a la vez. Antes sonaban dos juntos cuando:
 *  - llegaban dos avisos distintos del mismo suceso (p. ej. «viaje nuevo» de staff + oferta + campana),
 *  - el push en primer plano y el aviso de la app sonaban cada uno por su lado,
 *  - en iPhone el reintento a 120/400 ms volvía a reproducir el archivo encima del primero.
 * La compuerta vive en window: este módulo se carga en varias copias (distintas ?v=).
 */
const TONE_GATE_MS = 1500;
function toneGate() {
    try {
        if (typeof window === 'undefined') return null;
        return window.__hrToneGate || (window.__hrToneGate = { at: 0, startedAt: 0 });
    } catch (_) { return null; }
}
function markToneStarted() {
    const g = toneGate();
    if (g) g.startedAt = Date.now();
}
function toneStartedRecently(ms = 1200) {
    const g = toneGate();
    return !!(g && Date.now() - g.startedAt < ms);
}

const lastPlayedEvent = { id: '', at: 0 };
const EVENT_DEDUP_MS = {
    driver_offer: 4500,
    staff_trip: 2500,
    ride_demand: 2500,
    freight: 2500
};

export function playEventTone(eventId, { platform = platformKey(), _fromFlush = false } = {}) {
    try {
        const id = String(eventId || 'general');
        const now = Date.now();
        const windowMs = EVENT_DEDUP_MS[id] || 1600;
        if (!_fromFlush && lastPlayedEvent.id === id && now - lastPlayedEvent.at < windowMs) {
            const g0 = toneGate();
            const failedBefore = g0 && g0.id === id && g0.startedAt < g0.at;
            if (!failedBefore) return true;
        }
        // Otro sonido (de cualquier tipo) empezó hace muy poco: no encimar un segundo.
        const gate = toneGate();
        if (!_fromFlush && gate && now - gate.at < TONE_GATE_MS) {
            // Reintento del MISMO aviso cuando el primer intento no llegó a sonar (Safari): dejarlo pasar
            const retryOfFailed = gate.id === id && gate.startedAt < gate.at;
            if (!retryOfFailed) return true;
        }
        if (gate) { gate.at = now; gate.id = id; }
        lastPlayedEvent.id = id;
        lastPlayedEvent.at = now;
        if (!_fromFlush) unlockNotificationTones();
        const toneId = getEventToneId(id, platform);
        const tone = getToneById(toneId);
        const ok = playToneById(toneId, { _fromFlush });

        // Safari: si el contexto está suspendido, encolar y reintentar al desbloquear
        try {
            const ctx = sharedCtx;
            if (ctx && (ctx.state === 'suspended' || ctx.state === 'interrupted')) {
                enqueuePendingTone({ type: 'event', eventId, platform });
                return false;
            }
        } catch (_) {}

        // Archivo custom falló en silencio: synth de respaldo para que SÍ se oiga algo Hondu
        if (!ok && tone) {
            if (tone.notes?.length) return playNotes(tone.notes);
            return playNotes(FILE_FAIL_FALLBACK_NOTES);
        }

        // Safari + archivo: reintento a 120ms y 400ms (resume async)
        if (isSafariLike() && tone?.url) {
            [120, 400].forEach((ms) => {
                setTimeout(() => {
                    try {
                        // Solo reintentar si el primer intento NO llegó a sonar
                        if (toneStartedRecently()) return;
                        if (sharedCtx?.state === 'running' || audioUnlocked) {
                            playFileUrl(tone.url);
                        }
                    } catch (_) {}
                }, ms);
            });
        }
        return !!ok;
    } catch (_) {
        return false;
    }
}

export function playGeneralTone() {
    return playEventTone('general');
}
export function playChatTone() {
    return playEventTone('chat');
}
export function playDriverOfferTone() {
    return playEventTone('driver_offer');
}
export function playRideDemandTone() {
    return playEventTone('ride_demand');
}
export function playStaffTripTone() {
    return playEventTone('staff_trip');
}
export function playFreightTone() {
    return playEventTone('freight');
}
export function playDepositTone() {
    return playEventTone('deposit');
}
export function playPassengerWaitingTone() {
    return playEventTone('passenger_waiting');
}
export function playPassengerAcceptedTone() {
    return playEventTone('passenger_accepted');
}

function appIsActive() {
    try {
        return typeof document === 'undefined' || document.visibilityState === 'visible';
    } catch (_) {
        return true;
    }
}

export function speakTripAmount(text, { key = '', delayMs = 0 } = {}) {
    const phrase = String(text || '').trim();
    if (!phrase || !appIsActive() || speechIsMuted()) return false;
    if (key) {
        if (spokenAmountSeen.has(key)) return false;
        spokenAmountSeen.add(key);
    }
    const run = () => {
        try {
            const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
            if (!synth || typeof synth.speak !== 'function') return;
            const utter = new SpeechSynthesisUtterance(phrase);
            utter.lang = 'es-HN';
            const voice = pickSpanishSpeechVoice(synth.getVoices?.() || []);
            if (voice) utter.voice = voice;
            synth.speak(utter);
        } catch (_) {}
    };
    try {
        if (delayMs > 0) setTimeout(run, delayMs);
        else run();
        return true;
    } catch (_) {
        return false;
    }
}

export function speakClientOfferAmount({ name = '', amount, tripId = '' } = {}) {
    const phrase = formatClientOfferSpeech({ name, amount });
    return speakTripAmount(phrase, {
        key: spokenAmountKey('passenger_offer', tripId, amount),
        delayMs: 400,
    });
}

export function speakDriverBoostAmount({ amount, tripId = '' } = {}) {
    const phrase = formatDriverBoostSpeech({ amount });
    return speakTripAmount(phrase, {
        key: spokenAmountKey('trip_price_boost', tripId, amount),
        delayMs: 400,
    });
}
// playStoreOrderTone / playStoreOrderUpdateTone definidos junto a resolveToneEventFromPush

/**
 * Reproduce en bucle el tono de un evento (p. ej. espera del pasajero).
 * Se detiene con stopLoopingTone().
 */
export function startLoopingEventTone(eventId, {
    intervalMs = PASSENGER_WAIT_LOOP_MS,
    platform = platformKey(),
    playImmediately = true
} = {}) {
    if (!eventId) return false;
    // Si ya suena el mismo evento, no reiniciar (evita “reset” en cada snapshot)
    if (loopTimer && loopEventId === eventId && loopPlatform === platform) {
        return true;
    }
    stopLoopingTone();
    loopEventId = eventId;
    loopPlatform = platform;
    unlockNotificationTones();
    const tick = () => {
        if (loopEventId !== eventId) return;
        playEventTone(eventId, { platform });
    };
    if (playImmediately) tick();
    loopTimer = setInterval(tick, Math.max(1200, Number(intervalMs) || PASSENGER_WAIT_LOOP_MS));
    return true;
}

export function stopLoopingTone() {
    if (loopTimer) {
        clearInterval(loopTimer);
        loopTimer = null;
    }
    loopEventId = null;
    loopPlatform = null;
    if (lastFileAudio) {
        try {
            lastFileAudio.pause();
            lastFileAudio.currentTime = 0;
        } catch (_) {}
    }
}

export function isLoopingToneActive(eventId = null) {
    if (!loopTimer) return false;
    if (eventId) return loopEventId === eventId;
    return true;
}

/** Espera del pasajero: bucle hasta que acepten o cancelen */
export function startPassengerWaitingLoop(opts = {}) {
    return startLoopingEventTone('passenger_waiting', {
        intervalMs: opts.intervalMs ?? PASSENGER_WAIT_LOOP_MS,
        platform: opts.platform,
        playImmediately: opts.playImmediately !== false
    });
}

export function stopPassengerWaitingLoop() {
    if (loopEventId === 'passenger_waiting' || !loopEventId) {
        stopLoopingTone();
    }
}

export function resolveToneEventFromPush(data = {}) {
    const type = String(data.type || '');
    const tag = String(data.tag || '');
    // Admin puede forzar evento de tono desde el payload
    if (data.toneEvent) {
        const forced = canonicalToneEvent(data.toneEvent);
        if (TONE_EVENTS.some((e) => e.id === forced)) return forced;
    }
    if (type === 'chat' || data.openChat === 'true' || tag.startsWith('chat-')) return 'chat';
    if (type === 'freight_trip_alert' || tag.startsWith('freight-')) return 'freight';
    if (data.serviceType) {
        const byService = toneEventForTrip(data);
        if (byService !== 'driver_offer' && (type === 'trip_offer' || type === 'ride_demand_alert' || !type)) return byService;
    }
    if (type === 'ride_demand_alert' || tag.startsWith('ride-demand-')) return 'ride_demand';
    if (type === 'new_trip_staff' || tag.startsWith('staff-trip-')) return 'staff_trip';
    if (type === 'trip_offer' || tag.startsWith('trip-offer-')) return toneEventForTrip(data);
    if (type === 'trip_price_boost' || tag.startsWith('trip-price-boost-') || tag.startsWith('trip-boost-')) return 'trip_price_boost';
    if (type === 'passenger_counter' || tag.startsWith('passenger-counter-')) return 'passenger_counter';
    if (type === 'driver_bid' || tag.startsWith('driver-bid-')) return 'passenger_offer';
    if (type === 'staff_created_trip' || tag.startsWith('staff-created-')) return 'passenger_waiting';
    if (type === 'trip_accepted' || tag.startsWith('trip-accepted-')) {
        if (data.openDriver === 'true' || data.openDriver === true) return 'driver_bid_chosen';
        return 'passenger_accepted';
    }
    if (type === 'trip_arrived' || tag.startsWith('trip-arrived-')) return 'passenger_arrived';
    if (type === 'store_order' || tag.startsWith('store-order-')) return 'store_order';
    if (type === 'store_order_update' || tag.startsWith('store-order-upd-')) return 'store_order_update';
    if (
        type === 'deposit_deadline_warning'
        || type === 'deposit_auto_blocked'
        || type === 'deposit_grace'
        || type === 'deposit_verified'
        || tag.startsWith('deposit-')
        || tag.startsWith('dep-')
    ) return 'deposit';
    return 'general';
}

export function playStoreOrderTone() {
    return playEventTone('store_order');
}
export function playStoreOrderUpdateTone() {
    return playEventTone('store_order_update');
}

export function getPlatformToneLabel() {
    return isCapacitorNative() ? 'App nativa (APK)' : 'Web / PWA';
}

export function isAllowedAudioFile(file) {
    if (!file) return false;
    if (file.size > MAX_CUSTOM_BYTES) return false;
    const type = String(file.type || '');
    if (type && ALLOWED_AUDIO.test(type)) return true;
    // Algunos SO no mandan type: mirar extensión
    const name = String(file.name || '').toLowerCase();
    return /\.(mp3|wav|ogg|m4a|aac|webm)$/i.test(name);
}

export function makeCustomToneId() {
    return `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function getMaxCustomBytes() {
    return MAX_CUSTOM_BYTES;
}

/** Opciones HTML para <select> de tonos */
export function buildToneOptionsHtml(selectedId = '') {
    const groups = [
        { label: 'Web', items: listTones({ flavor: 'web', includeCustom: false }) },
        { label: 'Nativo', items: listTones({ flavor: 'native', includeCustom: false }) },
        { label: 'Compartidos', items: listTones({ flavor: 'shared', includeCustom: false }) },
        { label: 'Personalizados', items: getCustomTones() }
    ];
    let html = '';
    groups.forEach((g) => {
        if (!g.items.length) return;
        html += `<optgroup label="${g.label}">`;
        g.items.forEach((t) => {
            const sel = t.id === selectedId ? ' selected' : '';
            const safeName = String(t.name || t.id).replace(/</g, '&lt;').replace(/"/g, '&quot;');
            html += `<option value="${t.id}"${sel}>${safeName}</option>`;
        });
        html += '</optgroup>';
    });
    return html;
}

export function installNotificationTonesApi() {
    initCustomTonesFromCache();

    window.resolveToneEventFromPush = resolveToneEventFromPush;
    window.playEventNotificationTone = (eventId) => playEventTone(eventId);
    window.HonduTones = {
        catalog: TONE_CATALOG,
        events: TONE_EVENTS,
        listTones,
        getToneById,
        playToneById,
        playEventTone,
        loadTonePrefs,
        saveTonePrefs,
        getEventToneId,
        resolveToneEventFromPush,
        toneEventForTrip,
        getPlatformToneLabel,
        unlock: unlockNotificationTones,
        isUnlocked: isNotificationAudioUnlocked,
        defaults: { web: DEFAULT_MAP_WEB, native: DEFAULT_MAP_NATIVE },
        getCustomTones,
        setCustomTones,
        upsertCustomTone,
        removeCustomTone,
        applyRemoteToneConfig,
        speakClientOfferAmount,
        speakDriverBoostAmount,
        isAllowedAudioFile,
        makeCustomToneId,
        getMaxCustomBytes,
        buildToneOptionsHtml,
        isSafariLike
    };

    window.playNotificationSound = () => playGeneralTone();
    window.playStoreOrderTone = () => playStoreOrderTone();
    window.playStoreOrderUpdateTone = () => playStoreOrderUpdateTone();
    window.playChatSound = () => playChatTone();
    window.playDriverTripOfferSound = () => playDriverOfferTone();
    window.playStaffTripAlertSound = () => playStaffTripTone();
    window.playFreightAlertSound = () => playFreightTone();
    window.playDepositAlertSound = () => playDepositTone();
    window.playRideDemandSound = () => playRideDemandTone();
    window.playPassengerWaitingSound = () => playPassengerWaitingTone();
    window.playPassengerAcceptedSound = () => playPassengerAcceptedTone();
    window.playEventNotificationTone = (eventId) => playEventTone(eventId);
    window.speakClientOfferAmount = speakClientOfferAmount;
    window.speakDriverBoostAmount = speakDriverBoostAmount;
    window.startPassengerWaitingLoop = (opts) => startPassengerWaitingLoop(opts);
    window.stopPassengerWaitingLoop = () => stopPassengerWaitingLoop();
    window.stopNotificationToneLoop = () => stopLoopingTone();
    window.unlockNotificationTones = unlockNotificationTones;
    window.isNotificationAudioUnlocked = isNotificationAudioUnlocked;

    const unlock = () => { unlockNotificationTones(); };
    // capture:true + varios eventos: Safari a veces solo suelta el audio en el primero
    ['pointerdown', 'touchstart', 'touchend', 'mousedown', 'keydown', 'click', 'keyup'].forEach((evt) => {
        document.addEventListener(evt, unlock, { passive: true, capture: true });
    });
    // iOS/Safari: al volver a la pestaña reactivar + vaciar cola de tonos pendientes
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            unlockNotificationTones();
            setTimeout(() => flushPendingTones(), 80);
        }
    });
    window.addEventListener('focus', () => {
        unlockNotificationTones();
        setTimeout(() => flushPendingTones(), 80);
    });
    window.addEventListener('pageshow', () => {
        unlockNotificationTones();
    });

    // NO precalentar tonos custom al cargar (sin gesto del usuario suena / falla y satura).
    // Se calientan en silencio en el primer unlockNotificationTones() por gesto.
}
