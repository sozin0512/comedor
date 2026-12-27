import { getApp, getApps, initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import { getMessaging, getToken, deleteToken, isSupported, onMessage } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-messaging.js';
import { doc, getDoc, setDoc, updateDoc, deleteField, serverTimestamp, FieldPath } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
import { initTripNotifications, notifyChatMessage, notifyTripEvent, notifyFreightTripAlert, notifyRideDemandAlert, notifyStaffNewTripAlert, setAndroidNotificationPermissionCache, getNotificationPermission, holdAndroidNotificationGrant, androidNotificationGrantHeld } from './trip-notifications.js';
import { isCapacitorNative, isCapacitorAndroid } from './capacitor-native.js';
import { getMessagingSwUrl } from './pwa-update.js';
import { isIOS, isIosStandalonePwa, canReceiveBackgroundWebPush } from './pwa-install.js';
import { registerPlugin } from './vendor/capacitor-core.js';
import { APP_CONFIG } from './config.js';

let messagingInstance = null;
let androidPushInitialized = false;
let androidPushListenersPromise = null;
let androidPushResumeBound = false;
let androidPushInitPromise = null;
let lastAndroidTokenValue = '';
let lastWebTokenValue = '';
let androidPushContext = { db: null, appId: null, uid: null };
let closedSessionPushBooted = false;
let localNotifIdSeq = Math.floor(Date.now() % 100000);
/** Últimos datos de initFcmPush (web), para pedir un token nuevo si el actual murió. */
let lastWebInitArgs = null;

// —— Metadatos del equipo (modelo / Android / app) guardados con cada token ——
// Sin plugin Device en el APK: se leen del navegador (UA + userAgentData).
let pushDeviceHints = null;
function brandFromModel(model, ua) {
    const m = String(model || '');
    if (/^SM-|^SC-|^SCV|galaxy/i.test(m) || /SAMSUNG|Samsung/.test(ua)) return 'samsung';
    if (/redmi|poco|xiaomi|^M2\d{3}|^2\d{3}[A-Z0-9]{3,}/i.test(m) || /Xiaomi|Redmi|POCO/i.test(ua)) return 'xiaomi';
    if (/moto|XT\d{4}/i.test(m)) return 'motorola';
    if (/^T\d{3}|TCL/i.test(m) || /TCL/i.test(ua)) return 'tcl';
    if (/HUAWEI|HONOR|^[A-Z]{3}-L\d/i.test(m) || /HUAWEI|HONOR/i.test(ua)) return 'huawei';
    if (/Pixel/i.test(m)) return 'google';
    if (/iPhone|iPad/.test(ua)) return 'apple';
    return '';
}
function parseUaDevice(ua) {
    const out = { os: '', osVersion: '', model: '' };
    const a = ua.match(/Android\s+([\d.]+)(?:;\s*([^;)]+?))?(?:\s+Build\/[^;)]*)?[;)]/);
    if (a) {
        out.os = 'android';
        out.osVersion = a[1] || '';
        const model = String(a[2] || '').trim();
        // UA reducido de Chrome: el modelo sale como "K" y la versión fija en "10" (no sirve).
        if (model === 'K') out.osVersion = '';
        else if (model && !/^wv$/i.test(model)) out.model = model;
        return out;
    }
    const i = ua.match(/(iPhone|iPad)[^)]*OS (\d+(?:_\d+)*)/);
    if (i) {
        out.os = 'ios';
        out.model = i[1];
        out.osVersion = i[2].replace(/_/g, '.');
        return out;
    }
    if (/Windows/.test(ua)) out.os = 'windows';
    else if (/Mac OS X/.test(ua)) out.os = 'macos';
    else if (/Linux/.test(ua)) out.os = 'linux';
    return out;
}
async function primePushDeviceHints() {
    if (pushDeviceHints) return pushDeviceHints;
    pushDeviceHints = {};
    try {
        const hi = await navigator.userAgentData?.getHighEntropyValues?.(['model', 'platformVersion', 'platform']);
        if (hi) {
            if (hi.model) pushDeviceHints.model = String(hi.model);
            if (hi.platformVersion && /android/i.test(hi.platform || '')) pushDeviceHints.osVersion = String(hi.platformVersion);
        }
    } catch (_) {}
    return pushDeviceHints;
}
try { primePushDeviceHints(); } catch (_) {}

/** { model, osVersion, brand, os, appVersion, ua } — texto corto, sin datos personales. */
export function getPushDeviceMeta() {
    let ua = '';
    try { ua = String(navigator.userAgent || ''); } catch (_) {}
    const parsed = parseUaDevice(ua);
    const hints = pushDeviceHints || {};
    const model = String(hints.model || parsed.model || '').slice(0, 48);
    const meta = {
        os: parsed.os || (isCapacitorAndroid() ? 'android' : ''),
        osVersion: String(hints.osVersion || parsed.osVersion || '').slice(0, 24),
        model,
        brand: brandFromModel(model, ua),
        appVersion: String(APP_CONFIG?.appVersion || '').slice(0, 24),
        ua: ua.slice(0, 180)
    };
    for (const k of Object.keys(meta)) if (!meta[k]) delete meta[k];
    return meta;
}
const LAST_PUSH_UID_KEY = 'honduber_push_uid';

export function lastPushUid() {
    try { return localStorage.getItem(LAST_PUSH_UID_KEY) || ''; } catch (_) { return ''; }
}

export function rememberPushUid(uid) {
    if (!uid) return;
    try { localStorage.setItem(LAST_PUSH_UID_KEY, uid); } catch (_) {}
}

const PushNotifications = registerPlugin('PushNotifications');
const LocalNotifications = registerPlugin('LocalNotifications');

/**
 * Canales Android — estilo WhatsApp (v10): tono icónico hondu_iconic + enciende pantalla.
 * Debe coincidir con HonduMessagingService.WA_CHANNEL_ID y functions/index.js
 * (Android no cambia el sound de un canal ya creado → hay que versionar el id)
 * v9 a menudo nació sin wav / con USAGE_NOTIFICATION (volumen de avisos en 0 = mudo).
 */
export const ANDROID_PUSH_CHANNEL_VERSION = 'v10';
export const HONDU_WA_ALERT_CHANNEL_ID = 'hondu_wa_alert_v10';
export const HONDU_TEMU_ALL_CHANNEL_ID = HONDU_WA_ALERT_CHANNEL_ID;
export const HONDU_RIDE_ALERT_CHANNEL_ID = HONDU_WA_ALERT_CHANNEL_ID;
export const HONDU_DEFAULT_CHANNEL_ID = HONDU_WA_ALERT_CHANNEL_ID;
// Misma importancia para banners locales en primer plano
const HONDU_FG_LOCAL_CHANNEL_ID = HONDU_WA_ALERT_CHANNEL_ID;
/** Archivo en android/app/src/main/res/raw/ (sin extensión en createChannel) */
export const HONDU_ICONIC_PUSH_SOUND = 'hondu_iconic';

/** Modos de sonido nativo (fuera de la app). Guardado en user.pushSoundMode */
export const PUSH_SOUND_MODES = [
    {
        id: 'temu',
        label: 'Tipo Temu / WhatsApp (recomendado)',
        desc: 'Tono icónico HonduRaite + vibra y enciende pantalla (aunque estés en otra app o bloqueado)'
    },
    {
        id: 'normal',
        label: 'Normal',
        desc: 'Mismo tono icónico; un poco menos insistente en la UI'
    },
    {
        id: 'soft',
        label: 'Suave',
        desc: 'Menos agresivo (puede pasar más desapercibido)'
    }
];

const PUSH_SOUND_MODE_KEY = 'honduber_push_sound_mode';

export function getLocalPushSoundMode() {
    try {
        const m = localStorage.getItem(PUSH_SOUND_MODE_KEY)
            || window.userProfile?.pushSoundMode
            || 'temu';
        if (m === 'soft' || m === 'normal' || m === 'temu') return m;
    } catch (_) {}
    return 'temu';
}

export function setLocalPushSoundMode(mode) {
    const m = mode === 'soft' || mode === 'normal' ? mode : 'temu';
    try { localStorage.setItem(PUSH_SOUND_MODE_KEY, m); } catch (_) {}
    return m;
}

export function isAndroidFcmConfigured() {
    return APP_CONFIG.androidFcmEnabled === true;
}

/** Todas las notificaciones se tratan como urgentes / heads-up Temu. */
function isRideAlertData(_data = {}) {
    return true;
}

/**
 * Canales nativos (app en otra app / cerrada).
 * Android 8+ solo usa el sound del canal; no el Web Audio de Personalización.
 */
let androidChannelsPromise = null;
export function ensureAndroidPushChannels() {
    if (!isCapacitorAndroid()) return Promise.resolve();
    if (!androidChannelsPromise) {
        androidChannelsPromise = ensureAndroidPushChannelsOnce().catch((e) => {
            androidChannelsPromise = null;
            console.warn('[push] channels', e);
        });
    }
    return androidChannelsPromise;
}

async function ensureAndroidPushChannelsOnce() {
    const legacyIds = [
        'hondu_wa_alert_v9',
        'hondu_wa_alert_v8',
        'hondu_wa_alert_v7',
        'hondu_wa_alert_v6',
        'hondu_wa_alert_v5',
        'hondu_ride_alert_v4',
        'hondu_temu_all_v4',
        'hondu_default_v4'
    ];
    for (const id of legacyIds) {
        try { await raceTimeout(PushNotifications.deleteChannel({ id }), 1500, null); } catch (_) {}
        try { await raceTimeout(LocalNotifications?.deleteChannel?.({ id }), 1500, null); } catch (_) {}
    }

    // Canal estilo WhatsApp: HIGH/MAX + tono icónico + luz + vibración
    const waChannel = {
        id: HONDU_WA_ALERT_CHANNEL_ID,
        name: 'HonduRaite viajes (enciende pantalla)',
        description: 'Avisos de viaje: tono icónico HonduRaite + vibración. Encienden pantalla aunque estés en otra app.',
        importance: 5, // IMPORTANCE_MAX → heads-up
        visibility: 1, // public / lockscreen
        sound: HONDU_ICONIC_PUSH_SOUND,
        vibration: true,
        lights: true,
        lightColor: '#25D366'
    };

    // Primero el canal nativo (HonduMessagingService: tono + USAGE_ALARM).
    // Si Capacitor lo crea primero queda con USAGE_NOTIFICATION; el nativo lo veía
    // "mal", lo borraba en CADA push (eso cancela el aviso ya pintado) y Android lo
    // restauraba igual. Capacitor solo si el plugin nativo no existe (APK viejo).
    let nativeChannelOk = false;
    try {
        const SK = registerPlugin('SessionKeepalive');
        if (SK.ensureTripAlertChannel) {
            const r = await raceTimeout(SK.ensureTripAlertChannel().then(() => true), 2500, false);
            nativeChannelOk = r === true;
        }
    } catch (_) {}
    if (nativeChannelOk) return;

    for (const ch of [waChannel]) {
        try {
            await raceTimeout(PushNotifications.createChannel(ch), 2500, null);
        } catch (e) {
            console.warn('[push] canal', ch.id, e);
        }
    }

    try {
        if (LocalNotifications?.createChannel) {
            await raceTimeout(LocalNotifications.createChannel(waChannel), 2500, null);
        }
    } catch (e) {
        console.warn('[push] local channels:', e);
    }
}

/**
 * Prueba el sonido nativo de canal (como cuando estás en otra app).
 * mode: 'temu' | 'normal' | 'soft'
 */
export async function previewAndroidSystemPushSound(mode = 'temu') {
    if (!isCapacitorAndroid() || !LocalNotifications?.schedule) {
        return { ok: false, reason: 'android_only' };
    }
    await ensureAndroidPushChannels();
    const m = mode === 'soft' ? 'soft' : (mode === 'normal' ? 'normal' : 'temu');
    const channelId = HONDU_WA_ALERT_CHANNEL_ID;
    const sound = HONDU_ICONIC_PUSH_SOUND;
    localNotifIdSeq = (localNotifIdSeq + 1) % 900000;
    const id = 200000 + localNotifIdSeq;
    try {
        await LocalNotifications.schedule({
            notifications: [{
                id,
                title: m === 'temu' ? '🔊 Prueba tono icónico' : (m === 'soft' ? 'Prueba suave' : 'Prueba normal'),
                body: 'Así suena el aviso tipo WhatsApp (tono HonduRaite) si estás en otra app o bloqueado.',
                channelId,
                sound,
                smallIcon: 'ic_launcher',
                largeIcon: 'ic_launcher',
                extra: { type: 'sound_preview', tag: 'sound-preview' }
            }]
        });
        try {
            const pattern = m === 'soft'
                ? [0, 250, 100, 250]
                : [0, 450, 100, 450, 100, 550, 120, 750];
            navigator.vibrate?.(pattern);
        } catch (_) {}
        return { ok: true, channelId, sound };
    } catch (e) {
        console.warn('[push] preview sound:', e);
        return { ok: false, reason: e?.message || 'schedule_failed' };
    }
}

/**
 * Notificación local Android con canal correcto.
 * - Urgentes (viajes/staff/ofertas): canal WhatsApp + hondu_iconic → SIEMPRE suena
 *   (Web Audio a menudo está muteado hasta un toque del usuario).
 * - Generales: mismo tono icónico en APK.
 * - forceSilent: solo banner (cuando ya sonó Web Audio custom y no queremos doble).
 */
async function showAndroidForegroundLocalNotification(payload = {}, { forceSilent = false } = {}) {
    if (!isCapacitorAndroid() || !LocalNotifications?.schedule) return false;

    const data = payload.data || payload.notification?.data || {};
    const title = payload.notification?.title
        || data.title
        || payload.title
        || 'HonduRaite';
    const body = payload.notification?.body
        || data.body
        || payload.body
        || '';
    if (!title && !body) return false;

    await ensureAndroidPushChannels();

    // Siempre canal WhatsApp + tono icónico (salvo forceSilent)
    let channelId = HONDU_TEMU_ALL_CHANNEL_ID;
    let sound = forceSilent ? null : HONDU_ICONIC_PUSH_SOUND;
    if (forceSilent) {
        channelId = HONDU_TEMU_ALL_CHANNEL_ID;
    }

    localNotifIdSeq = (localNotifIdSeq + 1) % 900000;
    const id = 100000 + localNotifIdSeq;

    try {
        await LocalNotifications.schedule({
            notifications: [{
                id,
                title: String(title).slice(0, 80),
                body: String(body).slice(0, 180),
                channelId,
                sound,
                smallIcon: 'ic_launcher',
                largeIcon: 'ic_launcher',
                extra: {
                    ...Object.fromEntries(
                        Object.entries(data || {}).map(([k, v]) => [k, String(v ?? '')])
                    ),
                    title: String(title),
                    body: String(body)
                }
            }]
        });
        return true;
    } catch (e) {
        console.warn('[push] local schedule:', e);
        return false;
    }
}

/** API pública para alertas in-app (admin staff, etc.) en APK. */
export async function showAndroidAlertNotification({ title, body, data = {}, silent = false } = {}) {
    return showAndroidForegroundLocalNotification({
        notification: { title, body },
        data: { ...data, title, body }
    }, { forceSilent: !!silent });
}

// Exponer para app.js (staff alerts sin import circular)
if (typeof window !== 'undefined') {
    window.showAndroidAlertNotification = showAndroidAlertNotification;
}

function ensureFirebaseApp(firebaseConfig) {
    if (getApps().length) return getApp();
    return initializeApp(firebaseConfig);
}

async function resolveVapidKey(db, appId, configVapid) {
    if (configVapid) return configVapid;
    try {
        const snap = await getDoc(doc(db, 'artifacts', appId, 'public', 'data', 'appSettings', 'main'));
        return snap.exists() ? (snap.data().fcmVapidKey || '') : '';
    } catch (_) {
        return '';
    }
}

const WEB_PUSH_TOKEN_OK_KEY = 'honduber_push_token_ok';
const LAST_FCM_TOKEN_KEY = 'honduber_fcm_token_last';
const LAST_FCM_PLATFORM_KEY = 'honduber_fcm_platform_last';

function detectWebPushPlatform() {
    if (isIosStandalonePwa()) return 'ios-pwa';
    if (isIOS()) return 'ios-safari';
    return 'web';
}

export function hasSavedWebPushToken() {
    try {
        if (localStorage.getItem(WEB_PUSH_TOKEN_OK_KEY) === '1') return true;
        if (localStorage.getItem(LAST_FCM_TOKEN_KEY)) return true;
    } catch (_) {}
    if (lastWebTokenValue || lastAndroidTokenValue) return true;
    return false;
}

function markWebPushTokenOk(ok) {
    try {
        if (ok) localStorage.setItem(WEB_PUSH_TOKEN_OK_KEY, '1');
        else localStorage.removeItem(WEB_PUSH_TOKEN_OK_KEY);
    } catch (_) {}
}

/** El aviso verde depende de esto, no de que Firestore ya haya confirmado el write. */
function claimDevicePushToken(token, platform) {
    if (!token) return;
    rememberDevicePushToken(token, platform);
    markWebPushTokenOk(true);
    try { localStorage.setItem('honduber_push_enabled', '1'); } catch (_) {}
    if (platform === 'android' || isCapacitorAndroid()) {
        lastAndroidTokenValue = token;
        setAndroidNotificationPermissionCache('granted');
    } else {
        lastWebTokenValue = token;
    }
    notifyPushTokenReady(token, platform);
}

function messagingSwScriptUrl(reg) {
    return String(
        reg?.active?.scriptURL
        || reg?.waiting?.scriptURL
        || reg?.installing?.scriptURL
        || ''
    );
}

function isCurrentMessagingSwUrl(url) {
    if (!url) return false;
    const path = url.split('?')[0];
    return /\/firebase-messaging-sw\.js$/i.test(path) && !url.includes('?');
}

async function waitForServiceWorkerReady(reg, timeoutMs) {
    const ready = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(reg), timeoutMs);
        navigator.serviceWorker.ready.then((readyReg) => {
            clearTimeout(timer);
            resolve(readyReg || reg);
        }).catch(() => {
            clearTimeout(timer);
            resolve(reg);
        });
    });
    if (navigator.serviceWorker.controller) return ready;
    await new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(4000, timeoutMs));
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            clearTimeout(timer);
            resolve();
        }, { once: true });
    });
    return ready;
}

export async function bootWebPushServiceWorker() {
    if (isCapacitorNative()) return null;
    if (!(await messagingSupportedHere())) return null;
    try {
        return await registerMessagingServiceWorker();
    } catch (e) {
        console.warn('[push] boot SW', e);
        return null;
    }
}

async function registerMessagingServiceWorker() {
    const swUrl = getMessagingSwUrl(import.meta.url);
    if ('serviceWorker' in navigator) {
        try {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((reg) => {
                const url = messagingSwScriptUrl(reg);
                const path = url.split('?')[0];
                // Nunca desregistrar firebase-messaging-sw.js: en iPhone eso REVOCA el permiso.
                if (/\/firebase-messaging-sw\.js$/i.test(path)) return Promise.resolve(false);
                if (/\/sw\.js$/i.test(path)) return reg.unregister().catch(() => false);
                return Promise.resolve(false);
            }));
        } catch (_) {}
    }
    const reg = await navigator.serviceWorker.register(swUrl, { scope: '/' });
    try { reg.waiting?.postMessage?.({ type: 'SKIP_WAITING' }); } catch (_) {}
    try { reg.installing?.postMessage?.({ type: 'SKIP_WAITING' }); } catch (_) {}
    return waitForServiceWorkerReady(reg, isIOS() ? 15000 : 4000);
}

function browserHasPushApis() {
    return typeof navigator !== 'undefined'
        && 'serviceWorker' in navigator
        && typeof window !== 'undefined'
        && 'PushManager' in window
        && 'Notification' in window;
}

/** true, false, o Promise (compat y modular). */
async function messagingSdkSupported() {
    try {
        const fn = typeof isSupported === 'function' ? isSupported : null;
        if (!fn) return false;
        const result = fn();
        return !!(result && typeof result.then === 'function' ? await result : result);
    } catch (_) {
        return false;
    }
}

async function messagingSupportedHere() {
    if (!browserHasPushApis()) return false;
    if (await messagingSdkSupported()) return true;
    // iOS PWA instalada: isSupported() a veces da false y el push sí existe.
    return isIosStandalonePwa();
}

function isUnsupportedMessagingError(err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || err || '');
    return code === 'messaging/unsupported-browser'
        || /messaging\/unsupported-browser/i.test(msg)
        || /doesn't support the API's required to use the Firebase SDK/i.test(msg);
}

async function getFcmTokenWithRetry(messagingInstance, key, reg) {
    const attempts = 3;
    const timeoutMs = isIOS() ? 20000 : 12000;
    let lastErr = null;
    let readyReg = reg;
    try {
        if (!readyReg?.active && typeof navigator !== 'undefined' && navigator.serviceWorker?.ready) {
            readyReg = await Promise.race([
                navigator.serviceWorker.ready,
                new Promise((resolve) => setTimeout(() => resolve(reg), 4000))
            ]);
        }
    } catch (_) {}
    for (let i = 0; i < attempts; i += 1) {
        try {
            const token = await Promise.race([
                getToken(messagingInstance, {
                    vapidKey: key,
                    serviceWorkerRegistration: readyReg || reg
                }),
                new Promise((_, reject) => {
                    setTimeout(() => reject(new Error('getToken-timeout')), timeoutMs);
                })
            ]);
            if (token) return token;
        } catch (e) {
            lastErr = e;
            await new Promise((r) => setTimeout(r, 700 * (i + 1)));
        }
    }
    if (lastErr) throw lastErr;
    return null;
}

function notifyPushTokenReady(token, platform) {
    try {
        window.dispatchEvent(new CustomEvent('honduber-push-token', {
            detail: { token: token || '', platform: platform || '' }
        }));
    } catch (_) {}
    try { window.updatePushEnableButton?.(); } catch (_) {}
}

function rememberDevicePushToken(token, platform) {
    if (!token) return;
    try {
        localStorage.setItem(LAST_FCM_TOKEN_KEY, String(token));
        if (platform) localStorage.setItem(LAST_FCM_PLATFORM_KEY, String(platform));
    } catch (_) {}
}

export function getThisDevicePushTarget() {
    let token = '';
    let platform = '';
    try {
        token = localStorage.getItem(LAST_FCM_TOKEN_KEY) || '';
        platform = localStorage.getItem(LAST_FCM_PLATFORM_KEY) || '';
    } catch (_) {}
    if (!token) token = lastAndroidTokenValue || lastWebTokenValue || '';
    if (!platform) {
        if (isCapacitorAndroid()) platform = 'android';
        else platform = detectWebPushPlatform();
    }
    return { token, platform };
}

/** Prueba FCM real (Cloud Function). No uses LocalNotifications: eso no demuestra avisos fuera de la app. */
export async function pingMyPushFromClient() {
    try {
        const callable = window.httpsCallable;
        const fns = window.cloudFunctions;
        if (typeof callable !== 'function' || !fns) {
            return { sent: 0, tokens: 0, error: 'no_callable' };
        }
        let { token, platform } = getThisDevicePushTarget();
        if (!token && isCapacitorAndroid()) {
            await waitForAndroidToken(8000);
            ({ token, platform } = getThisDevicePushTarget());
        }
        if (!token) {
            return { sent: 0, tokens: 0, error: 'no_local_token' };
        }
        await primePushDeviceHints().catch(() => {});
        const res = await callable(fns, 'pingMyPush')({ token, platform, meta: getPushDeviceMeta() });
        return res?.data || { sent: 0, tokens: 0 };
    } catch (e) {
        console.warn('[push] pingMyPush', e?.message || e);
        return { sent: 0, tokens: 0, error: e?.message || 'ping_failed' };
    }
}

/**
 * FCM dijo que el token de ESTE equipo ya no existe (registration-token-not-registered).
 * Se borra local y se pide uno nuevo. Máximo 1 vez cada 6 h por equipo (sin bucles).
 * Web: deleteToken + getToken. Android: unregister (borra el token en el equipo) + un register().
 */
const PUSH_HEAL_KEY = 'hr_push_heal_at';
export async function healThisDevicePushToken({ force = false } = {}) {
    try {
        const last = Number(localStorage.getItem(PUSH_HEAL_KEY) || 0);
        // force (conductor cuyo token ya no está en el servidor): máx. 1 vez cada 20 min.
        const minGap = force ? 20 * 60 * 1000 : 6 * 60 * 60 * 1000;
        if (last && Date.now() - last < minGap) return { healed: false, reason: 'recent' };
        localStorage.setItem(PUSH_HEAL_KEY, String(Date.now()));
    } catch (_) {}
    const old = getThisDevicePushTarget().token || '';
    const forgetLocal = () => {
        try {
            localStorage.removeItem(LAST_FCM_TOKEN_KEY);
            localStorage.removeItem(FCM_CLAIM_KEY);
        } catch (_) {}
        markWebPushTokenOk(false);
        lastWebTokenValue = '';
        lastAndroidTokenValue = '';
        prefetchedAndroidToken = '';
        unsavedAndroidToken = '';
    };
    try {
        if (isCapacitorAndroid()) {
            forgetLocal();
            androidNativeTokenConfirmed = false;
            try { await raceTimeout(PushNotifications.unregister(), 5000, null); } catch (_) {}
            await new Promise((r) => setTimeout(r, 1500));
            lastAndroidRegisterAt = 0;
            const token = await registerAndroidPushNow({ assumeGranted: true });
            return { healed: !!token && token !== old, token: token || '' };
        }
        if (!lastWebInitArgs) return { healed: false, reason: 'no_web_init' };
        try {
            if (messagingInstance) await raceTimeout(deleteToken(messagingInstance), 6000, null);
        } catch (_) {}
        forgetLocal();
        const token = await initFcmPush(lastWebInitArgs);
        return { healed: !!token && token !== old, token: token || '' };
    } catch (e) {
        console.warn('[push] heal', e?.message || e);
        return { healed: false, reason: 'error' };
    }
}

/**
 * Conductor: ¿el token de ESTE equipo sigue guardado en su perfil del servidor?
 * El servidor borra los tokens que FCM da por muertos; el navegador sigue creyendo
 * que tiene avisos (token en localStorage/IndexedDB) y el conductor no se entera.
 * - token presente → reclamarlo en el servidor (registerFcmToken) 1 vez por sesión.
 * - token ausente → pedir uno NUEVO (deleteToken + getToken / unregister + register).
 * Devuelve { ok, reason, healed }.
 */
let driverPushVerifyFlight = null;
let driverPushClaimedThisSession = '';
export function tokenInFcmMaps(token, ...docs) {
    if (!token) return false;
    const key = String(token).replace(/\./g, '_');
    for (const d of docs) {
        if (!d) continue;
        const map = d.fcmTokens && typeof d.fcmTokens === 'object' ? d.fcmTokens : {};
        if (map[key]) return true;
        if (Object.values(map).some((v) => v && (v === token || v.token === token))) return true;
        if (d.fcmToken === token) return true;
        if (d[`fcmTokens.${key}`]) return true;
    }
    return false;
}
export async function verifyThisDevicePushOnServer({ db, appId, uid } = {}) {
    if (driverPushVerifyFlight) return driverPushVerifyFlight;
    driverPushVerifyFlight = (async () => {
        const dbRef = db || window.db;
        const app = appId || window.appId;
        const me = uid || window.currentUser?.uid;
        if (!dbRef || !app || !me) return { ok: true, reason: 'no_context' };
        const { token, platform } = getThisDevicePushTarget();
        if (!token) return { ok: false, reason: 'no_local_token' };
        const read = async (ref) => {
            try { const s = await getDoc(ref); return s.exists() ? (s.data() || {}) : null; } catch (_) { return null; }
        };
        const [pub, priv] = await Promise.all([
            read(doc(dbRef, 'artifacts', app, 'public', 'data', 'users', me)),
            read(doc(dbRef, 'artifacts', app, 'users', me, 'profile', 'data'))
        ]);
        if (tokenInFcmMaps(token, pub, priv)) {
            const sig = `${me}|${token.slice(-24)}`;
            if (driverPushClaimedThisSession !== sig) {
                driverPushClaimedThisSession = sig;
                try { localStorage.removeItem(FCM_CLAIM_KEY); } catch (_) {}
                claimFcmTokenOnServer(me, token, platform, getPushDeviceMeta());
            }
            return { ok: true, reason: 'in_profile' };
        }
        // El servidor ya no tiene este token: pedir uno nuevo y guardarlo.
        const healed = await healThisDevicePushToken({ force: true }).catch(() => ({ healed: false }));
        const fresh = getThisDevicePushTarget().token || healed?.token || '';
        if (fresh && fresh !== token) {
            return { ok: true, reason: 'renewed', healed: true };
        }
        if (fresh) {
            // Mismo token (el navegador no lo cambió): al menos volver a guardarlo.
            const saved = await saveFcmToken(dbRef, app, me, fresh, platform).catch(() => false);
            return { ok: !!saved, reason: saved ? 'resaved' : 'missing_on_server', healed: false };
        }
        return { ok: false, reason: 'missing_on_server', healed: false };
    })();
    try {
        return await driverPushVerifyFlight;
    } finally {
        driverPushVerifyFlight = null;
    }
}

export async function showWebPushSelfTest(body) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
    const text = body || 'Avisos activos. Si ves esto, el permiso del navegador ya funciona.';
    try {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification('HonduRaite', {
            body: text,
            icon: '/icons/icon-192.png',
            badge: '/icons/icon-192.png',
            tag: 'hr-push-test',
            data: { type: 'push_test' }
        });
        return true;
    } catch (_) {
        try {
            new Notification('HonduRaite', { body: text, icon: '/icons/icon-192.png' });
            return true;
        } catch (e) {
            return false;
        }
    }
}

const FCM_TOKEN_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
const FCM_TOKEN_MAX_KEEP = 24;

/**
 * setDoc(..., { merge: true }) con la clave `fcmTokens.<key>` NO entra al mapa:
 * crea un campo de primer nivel con ese nombre literal (y el servidor no lo leía).
 * Juntamos las dos formas para podar y borrar.
 */
const FCM_LITERAL_PREFIX = 'fcmTokens.';
function fcmTokenEntriesFromDoc(data) {
    const out = fcmTokenMapEntries(data?.fcmTokens);
    for (const [k, v] of Object.entries(data || {})) {
        if (!k.startsWith(FCM_LITERAL_PREFIX) || !v) continue;
        const key = k.slice(FCM_LITERAL_PREFIX.length);
        const token = typeof v === 'string' ? v : (v?.token || '');
        const updatedAt = typeof v === 'object' ? (Number(v.updatedAt) || 0) : 0;
        if (key) out.push({ key, token, updatedAt, literal: true });
    }
    return out;
}

function fcmTokenMapEntries(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    return Object.entries(raw).map(([key, entry]) => {
        const token = typeof entry === 'string'
            ? entry
            : (entry?.token || entry?.value || '');
        const updatedAt = (entry && typeof entry === 'object')
            ? (Number(entry.updatedAt) || 0)
            : 0;
        return { key, token, updatedAt };
    }).filter((e) => e.key);
}

function staleFcmTokenDeleteKeys(entries, { keepToken = null } = {}) {
    if (!entries.length) return null;
    const cutoff = Date.now() - FCM_TOKEN_MAX_AGE_MS;
    const idOf = (e) => `${e.literal ? 'L' : 'M'}:${e.key}`;
    // Campo literal viejo que ya está también dentro del mapa: sobra.
    const mapKeys = new Set(entries.filter((e) => !e.literal).map((e) => e.key));
    const ranked = [...entries].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const keep = new Set();
    for (const e of ranked) {
        if (e.literal && mapKeys.has(e.key)) continue;
        if (keepToken && e.token === keepToken) {
            keep.add(idOf(e));
            continue;
        }
        if (e.updatedAt > 0 && e.updatedAt < cutoff) continue;
        if (keep.size >= FCM_TOKEN_MAX_KEEP) continue;
        if (e.updatedAt > 0 || entries.length <= FCM_TOKEN_MAX_KEEP) keep.add(idOf(e));
    }
    const del = entries.filter((e) => !keep.has(idOf(e)));
    return del.length ? del : null;
}

async function pruneStaleFcmTokens(db, appId, uid, keepToken = null) {
    if (!uid) return;
    const refs = [
        doc(db, 'artifacts', appId, 'public', 'data', 'users', uid),
        doc(db, 'artifacts', appId, 'users', uid, 'profile', 'data')
    ];
    for (const ref of refs) {
        try {
            const snap = await getDoc(ref);
            if (!snap.exists()) continue;
            const del = staleFcmTokenDeleteKeys(fcmTokenEntriesFromDoc(snap.data()), { keepToken });
            if (!del) continue;
            // updateDoc sí interpreta `fcmTokens.x`; el literal viejo va con FieldPath.
            const args = [];
            for (const e of del) {
                if (e.literal) args.push(new FieldPath(`${FCM_LITERAL_PREFIX}${e.key}`), deleteField());
                else args.push(`fcmTokens.${e.key}`, deleteField());
            }
            await updateDoc(ref, ...args);
        } catch (e) {
            console.warn('pruneStaleFcmTokens', e?.code || e?.message || e);
        }
    }
}

export async function saveFcmToken(db, appId, uid, token, platform = 'web') {
    if (!token) return false;
    claimDevicePushToken(token, platform);
    if (!uid || !db || !appId) return false;
    rememberPushUid(uid);
    // Objeto anidado + merge: queda DENTRO del mapa fcmTokens (lo que lee el servidor).
    await primePushDeviceHints().catch(() => {});
    const deviceMeta = getPushDeviceMeta();
    const tokenPatch = {
        fcmTokens: {
            [token.replace(/\./g, '_')]: {
                ...deviceMeta,
                token,
                updatedAt: Date.now(),
                platform
            }
        },
        fcmTokenUpdatedAt: serverTimestamp()
    };
    const pubRef = doc(db, 'artifacts', appId, 'public', 'data', 'users', uid);
    const privRef = doc(db, 'artifacts', appId, 'users', uid, 'profile', 'data');
    // Siempre merge: si el público falla (reglas / doc incompleto) igual queda en privado.
    let saved = false;
    try {
        await setDoc(pubRef, { uid, ...tokenPatch }, { merge: true });
        saved = true;
    } catch (e) {
        console.warn('saveFcmToken public', e?.code || e?.message || e);
    }
    try {
        await setDoc(privRef, tokenPatch, { merge: true });
        saved = true;
    } catch (e) {
        console.warn('saveFcmToken private', e?.code || e?.message || e);
    }
    if (saved) {
        pruneStaleFcmTokens(db, appId, uid, token).catch(() => {});
    }
    claimFcmTokenOnServer(uid, token, platform, deviceMeta);
    publishPushDirectory(token, platform);
    return saved;
}

/** D1, aunque Firestore esté en 429. El uid lo toma el Worker del ID token. */
function publishPushDirectory(token, platform) {
    const profile = (typeof window !== 'undefined' && window.userProfile) || {};
    const loc = (typeof window !== 'undefined' && (window.currentDriverTrackPos || window._lastDriverFirebasePos)) || {};
    let role = String(profile.role || '');
    try {
        if (window.isAdminUser?.(window.currentUser, profile)) role = 'admin';
        else if (window.isSupervisorUser?.(window.currentUser, profile)) role = 'supervisor';
    } catch (_) {}
    const vehicles = Array.isArray(profile.vehicles) ? profile.vehicles.map((v) => v?.type).filter(Boolean) : [];
    const merchant = role === 'merchant' || role === 'business';
    const body = {
        token,
        platform,
        role,
        online: merchant ? true : !!window.isDriverOnlineActive?.(),
        zoneId: profile.serviceZoneId || profile.cityId || '',
        cityId: profile.cityId || profile.serviceZoneId || '',
        vehicleType: profile.vehicleType || '',
        vehicleTypes: vehicles,
        suggestedCategory: profile.suggestedCategory || profile.vehicle?.suggestedCategory || '',
        approvalStatus: profile.approvalStatus || '',
        accountRestricted: !!profile.accountRestricted,
        lat: loc.lat ?? null,
        lng: loc.lng ?? null,
        storeId: profile.storeId || profile.activeStoreId || '',
    };
    import('./storage.js').then((mod) => mod.registerPushDirectory(body)).catch((err) => {
        console.warn('[push] directorio', err?.message || err);
    });
}

/**
 * Servidor: marca esta cuenta como única dueña del token (lo quita de la cuenta
 * anterior si el celular cambió de cuenta). Una vez por cuenta+token cada 12 h.
 */
const FCM_CLAIM_KEY = 'hr_fcm_claim_v1';
function claimFcmTokenOnServer(uid, token, platform, meta) {
    try {
        const callable = window.httpsCallable;
        const fns = window.cloudFunctions;
        if (typeof callable !== 'function' || !fns || !uid || !token) return;
        const sig = `${uid}|${token.slice(-24)}`;
        let prev = {};
        try { prev = JSON.parse(localStorage.getItem(FCM_CLAIM_KEY) || '{}') || {}; } catch (_) {}
        if (prev.sig === sig && Date.now() - (Number(prev.at) || 0) < 12 * 60 * 60 * 1000) return;
        try { localStorage.setItem(FCM_CLAIM_KEY, JSON.stringify({ sig, at: Date.now() })); } catch (_) {}
        callable(fns, 'registerFcmToken')({ token, platform, meta }).catch((e) => {
            console.warn('[push] registerFcmToken', e?.code || e?.message || e);
            try { localStorage.removeItem(FCM_CLAIM_KEY); } catch (_) {}
        });
    } catch (_) {}
}

function playTripHtmlAlert() {
    try {
        const audio = new Audio('icons/hondu_iconic.wav');
        audio.playsInline = true;
        audio.setAttribute('playsinline', 'true');
        audio.muted = false;
        audio.volume = 1;
        const p = audio.play();
        if (p?.catch) p.catch(() => {});
        return true;
    } catch (_) {
        return false;
    }
}

function playConfiguredToneFromPush(data = {}) {
    try {
        try { window.unlockNotificationTones?.(); } catch (_) {}
        const type = String(data.type || '');
        const tripLike = type === 'trip_offer'
            || type === 'push_test'
            || type === 'new_trip_staff'
            || type === 'ride_demand_alert'
            || type === 'freight_trip_alert'
            || type === 'trip_price_boost'
            || data.openDriver === 'true';
        // Preferir tonos configurados por admin (Personalización).
        // v.111 · Antes sonaba SIEMPRE el tono fijo (hondu_iconic) y encima el configurado: dos a la vez.
        // Ahora el fijo es solo respaldo si el configurado no pudo sonar.
        if (typeof window.playEventNotificationTone === 'function') {
            const eventId = typeof window.resolveToneEventFromPush === 'function'
                ? window.resolveToneEventFromPush(data)
                : (window.HonduTones?.resolveToneEventFromPush?.(data) || 'general');
            const ok = !!window.playEventNotificationTone(eventId);
            if (!ok && tripLike) playTripHtmlAlert();
            return ok || tripLike;
        }
        if (tripLike) playTripHtmlAlert();
        if (window.HonduTones?.playEventTone) {
            const eventId = window.HonduTones.resolveToneEventFromPush?.(data) || 'general';
            return !!window.HonduTones.playEventTone(eventId);
        }
        if (type === 'chat') return !!window.playChatSound?.();
        if (type === 'trip_offer' || type === 'ride_demand_alert' || type === 'trip_price_boost') {
            return !!window.playDriverTripOfferSound?.();
        }
        if (type === 'new_trip_staff') return !!window.playStaffTripAlertSound?.();
        if (type === 'store_order') return !!window.playStoreOrderTone?.();
        if (type === 'store_order_update') return !!window.playStoreOrderUpdateTone?.();
        if (type.includes('deposit')) return !!window.playDepositAlertSound?.();
        return !!window.playNotificationSound?.();
    } catch (_) {
        return false;
    }
}

// —— Panel Viajes: el celular confirma que el aviso LLEGÓ (no solo que FCM lo aceptó) ——
const HR_ACK_TYPES = new Set(['trip_offer', 'ride_demand_alert', 'freight_trip_alert', 'trip_price_boost', 'push_test']);
const hrAckedPush = new Set();
let hrAckCallable = null;
export async function ackPushToServer(data = {}, via = 'foreground') {
    try {
        const type = String(data?.type || '');
        if (!HR_ACK_TYPES.has(type)) return;
        const tripId = data.tripId ? String(data.tripId) : '';
        const testId = data.testId ? String(data.testId) : '';
        if (!tripId && !testId) return;
        const key = `${type}|${tripId}|${testId}`;
        if (hrAckedPush.has(key)) return;
        const fns = typeof window !== 'undefined' ? window.cloudFunctions : null;
        if (!fns || !window.auth?.currentUser) return;
        hrAckedPush.add(key);
        if (!hrAckCallable) {
            const { httpsCallable } = await import('https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js');
            hrAckCallable = httpsCallable(fns, 'ackPushReceived');
        }
        await hrAckCallable({ type, tripId, testId, via, atMs: Number(data._receivedAtMs) || Date.now() });
    } catch (e) {
        // sin red / función aún no publicada: no romper el aviso
    }
}
/** Avisos que el service worker recibió con la app cerrada (se guardan en Cache Storage). */
async function flushQueuedPushAcks() {
    try {
        if (typeof caches === 'undefined') return;
        const cache = await caches.open('hr-push-acks');
        const req = new Request('/__hr_push_acks');
        const res = await cache.match(req);
        if (!res) return;
        let list = [];
        try { list = await res.json(); } catch (_) {}
        await cache.delete(req);
        for (const d of (Array.isArray(list) ? list : []).slice(-30)) {
            await ackPushToServer(d, 'queued');
        }
    } catch (_) {}
}
let hrSwAckBound = false;
function bindSwPushAckListener() {
    if (hrSwAckBound || typeof navigator === 'undefined' || !navigator.serviceWorker) return;
    hrSwAckBound = true;
    try {
        navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data?.type === 'HR_PUSH_RECEIVED') ackPushToServer(event.data.data || {}, 'sw');
        });
    } catch (_) {}
    setTimeout(flushQueuedPushAcks, 4000);
}
try {
    if (typeof window !== 'undefined') {
        window.hrAckPushToServer = ackPushToServer;
        bindSwPushAckListener();
    }
} catch (_) {}

const type0 = (data) => String(data?.type || '');
/** v.38: nunca mostrar un aviso vacío («HonduRaite · Notificación»): texto según el tipo. */
function hrPushFallbackBody(type) {
    const map = {
        trip_offer: 'Tienes una nueva solicitud de viaje.',
        new_trip_staff: 'Hay un viaje nuevo en tu ciudad.',
        ride_demand_alert: 'Hay clientes pidiendo viaje cerca.',
        freight_trip_alert: 'Hay un flete nuevo disponible.',
        trip_price_boost: 'Subió la tarifa de un viaje pendiente.',
        trip_accepted: 'Un conductor aceptó tu viaje.',
        trip_arrived: 'Tu conductor llegó.',
        driver_bid: 'Recibiste una oferta de un conductor.',
        chat: 'Tienes un mensaje nuevo.',
        app_update: 'Hay una versión nueva de HonduRaite.',
        broadcast: 'Tienes un aviso nuevo de HonduRaite.',
    };
    return map[type] || 'Tienes un aviso nuevo de HonduRaite.';
}

function routeForegroundPush(payload) {
    const data = payload.data || payload.notification?.data || {};
    ackPushToServer(data, isCapacitorAndroid() ? 'android' : 'foreground');
    const title = payload.notification?.title || data.title || payload.title || 'HonduRaite';
    const body = String(payload.notification?.body || data.body || payload.body || data.message || data.text || '').trim()
        || hrPushFallbackBody(type0(data));
    const tripId = data.tripId || null;
    const type = data.type || '';

    // Tono JS (Web Audio). En iPhone/Android a menudo está bloqueado: el canal nativo
    // / la notificación de sistema deben sonar igual.
    try { window.unlockNotificationTones?.(); } catch (_) {}
    const playedJsTone = playConfiguredToneFromPush(data);
    try {
        const appVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
        if (appVisible && type === 'driver_bid') {
            window.speakClientOfferAmount?.({
                name: data.driverName || '',
                amount: data.price,
                tripId: `${tripId || ''}:${data.driverId || ''}`,
            });
        } else if (appVisible && type === 'trip_price_boost') {
            const rawPrice = String(data.price || '').replace(/[^\d.]/g, '');
            window.speakDriverBoostAmount?.({
                amount: rawPrice,
                tripId: tripId || data.tripId || '',
            });
        }
    } catch (_) {}
    const typeForSound = String(type || data.type || '');
    const tripLike = typeForSound === 'trip_offer'
        || typeForSound === 'push_test'
        || typeForSound === 'new_trip_staff'
        || typeForSound === 'ride_demand_alert'
        || typeForSound === 'freight_trip_alert'
        || typeForSound === 'trip_price_boost'
        || data.openDriver === 'true'
        || data.wake === '1';

    // Android en PRIMER PLANO: banner local. Viajes NUNCA silent (Web Audio miente “ok”).
    if (isCapacitorAndroid()) {
        const appVisible = typeof document === 'undefined'
            || document.visibilityState === 'visible';
        if (appVisible) {
            showAndroidForegroundLocalNotification(
                { notification: { title, body }, data },
                { forceSilent: !!playedJsTone && !tripLike }
            ).catch(() => {});
            try {
                navigator.vibrate?.([0, 500, 80, 500, 80, 600, 100, 800, 80, 1000]);
            } catch (_) {}
        }
    }

    // Helpers de UI: sound 'none' para no volver a sonar (ya se reprodujo arriba)
    if (type === 'chat' || data.openChat === 'true') {
        notifyChatMessage({ senderName: title, text: body, tripId, force: true, playSound: false });
    } else if (type === 'freight_trip_alert') {
        notifyFreightTripAlert({
            title,
            body,
            tag: data.tag || `freight-alert-${tripId || 'x'}`,
            tripId,
            force: true,
            sound: 'none'
        });
    } else if (type === 'ride_demand_alert') {
        notifyRideDemandAlert({
            title,
            body,
            tag: data.tag || `ride-demand-${tripId || 'x'}`,
            tripId,
            force: true,
            sound: 'none'
        });
    } else if (type === 'new_trip_staff') {
        notifyStaffNewTripAlert({
            title,
            body,
            tag: data.tag || `staff-trip-${tripId || 'x'}`,
            tripId,
            force: true,
            sound: 'none'
        });
    } else {
        const superVibrate = data.superVibrate === 'true' || isRideAlertData(data);
        const tag = data.tag || `fcm-${type || 'trip'}-${tripId || 'x'}`;
        const dedupKey = `foreground-push:${tripId || 'global'}:${tag}`;
        const now = Date.now();
        const cache = window.__tripNotificationDedup || (window.__tripNotificationDedup = new Map());
        const last = cache.get(dedupKey);
        if (!last || now - last >= 2000) {
            cache.set(dedupKey, now);
            notifyTripEvent({
                title,
                body,
                tag,
                tripId,
                openChat: data.openChat === 'true',
                force: true,
                sound: 'none',
                superVibrate
            });
        }
    }

    // Admin envió “nueva versión” / broadcast de update
    if (
        type === 'app_update'
        || type === 'broadcast'
        || data.forceUpdate === 'true'
        || String(data.tag || '').startsWith('app-update-')
        || String(data.tag || '').startsWith('broadcast-')
    ) {
        try {
            // Si el push trae version, guardarla como pendiente
            const remoteV = String(data.version || data.appVersion || '').trim();
            if (remoteV) {
                try { localStorage.setItem('hr_pending_version', remoteV); } catch (_) {}
            }
            // PWA (version.json)
            setTimeout(() => {
                window.checkForAppUpdate?.({ force: true });
            }, 400);
            setTimeout(() => {
                window.checkForAppUpdate?.({ force: true });
            }, 2500);
            // APK nativo: forzar modal de actualización (no solo version.json de la web)
            const forceApk = () => {
                try {
                    window.__apkForceUpdateCheck?.();
                } catch (_) {}
                try {
                    window.maybeShowApkUpdateModal?.({ force: true });
                } catch (_) {}
                try {
                    window.showApkUpdateModal?.();
                } catch (_) {}
                try {
                    window.syncAppDownloadBadge?.();
                } catch (_) {}
            };
            setTimeout(forceApk, 500);
            setTimeout(forceApk, 2000);
            setTimeout(forceApk, 5000);
        } catch (_) {}
    }
}

function shouldOpenNotificationsCenter(data = {}) {
    const type = String(data.type || '');
    const tag = String(data.tag || '');
    if (data.openDeposit === 'true' || data.openDeposit === true || type === 'deposit_reminder'
        || tag.startsWith('deposit-reminder-')) return false;
    if (data.openNotifications === 'true' || data.openNotifications === true) return true;
    if (data.openChat === 'true' || data.openChat === true) return false;
    if (data.openDriver === 'true' || data.openDriver === true) return false;
    if (data.openPassenger === 'true' || data.openPassenger === true) return false;
    if (data.openClient === 'true' || data.openClient === true) return false;
    if (data.openAdmin === 'true' || data.openAdmin === true) return false;
    if (type === 'driver_bid' || type === 'trip_accepted' || type === 'trip_arrived'
        || type === 'passenger_counter' || type === 'trip_offer'
        || type === 'staff_created_trip') return false;
    // Avisos admin / versión / campañas / promos → campana de notificaciones
    return type === 'admin_notify'
        || type === 'app_update'
        || type === 'recurring_notify'
        || type === 'promo_new'
        || type === 'broadcast'
        || tag.startsWith('broadcast-')
        || tag.startsWith('app-update-')
        || tag.startsWith('campaign-')
        || tag.startsWith('fcm-admin')
        || tag.startsWith('notif-');
}

function openDepositFromPush(data = {}) {
    const amt = Number(data.amount) || 0;
    try { location.hash = 'deposit'; } catch (_) {}
    const open = () => {
        try {
            if (typeof window.openDriverDepositFromReminder === 'function') {
                window.openDriverDepositFromReminder(amt);
            } else {
                window.showDailyDepositInfo?.({ amount: amt || undefined, fromReminder: true, forceForm: true });
            }
        } catch (_) {}
    };
    if (typeof window.openDriverDepositFromReminder === 'function' || typeof window.showDailyDepositInfo === 'function') {
        open();
        setTimeout(open, 400);
    } else {
        setTimeout(open, 900);
        setTimeout(open, 2000);
    }
}

export function openNotificationsCenterFromPush() {
    try { location.hash = 'notifications'; } catch (_) {}
    const open = () => {
        try { window.showNotificationsModal?.(); } catch (_) {}
    };
    // Esperar un poco si la app aún bootea (click con app cerrada)
    if (typeof window.showNotificationsModal === 'function') {
        open();
        setTimeout(open, 400);
    } else {
        setTimeout(open, 900);
        setTimeout(open, 2000);
    }
}

/**
 * Aviso de viaje tocado tarde (TTL 1 h): si el viaje ya no está pendiente
 * (lo tomó otro, se canceló o terminó) se avisa en vez de abrir una oferta muerta.
 * Devuelve true si el viaje sigue disponible (o no se pudo saber).
 */
const STALE_PUSH_TRIP_TYPES = new Set(['trip_offer', 'ride_demand_alert', 'freight_trip_alert', 'trip_price_boost']);
const staleTripChecked = new Map();
export function isStalePushTripType(data = {}) {
    const type = String(data.type || data.notifType || '');
    if (STALE_PUSH_TRIP_TYPES.has(type)) return true;
    const tag = String(data.tag || '');
    return tag.startsWith('trip-offer-') || tag.startsWith('ride-demand-')
        || tag.startsWith('freight-alert-') || tag.startsWith('trip-price-boost-')
        || tag.startsWith('trip-boost-');
}
export function pushTripAvailability(trip, uid = '') {
    if (!trip) return { available: false, reason: 'missing' };
    const status = String(trip.status || '');
    if (status === 'pending' && !trip.driverId) return { available: true, reason: 'pending' };
    // Ya es mío (lo acepté): no es "no disponible"
    if (uid && trip.driverId === uid && ['accepted', 'in_progress'].includes(status)) {
        return { available: true, reason: 'mine' };
    }
    if (status === 'scheduled') return { available: true, reason: 'scheduled' };
    return { available: false, reason: status || 'unknown' };
}
export async function checkPushTripStillAvailable(tripId, { db, appId, uid, toast = true } = {}) {
    const id = String(tripId || '').trim();
    if (!id) return true;
    const dbRef = db || window.db || null;
    const app = appId || window.appId || '';
    const me = uid || window.currentUser?.uid || '';
    if (!dbRef || !app) return true;
    const prev = staleTripChecked.get(id);
    if (prev && Date.now() - prev.at < 5000) return prev.available;
    let result = { available: true, reason: 'unknown' };
    try {
        const snap = await getDoc(doc(dbRef, 'artifacts', app, 'public', 'data', 'trips', id));
        result = pushTripAvailability(snap.exists() ? snap.data() : null, me);
    } catch (e) {
        // permission-denied = ya no es pendiente ni mío; red caída = no molestar
        if (String(e?.code || '').includes('permission-denied')) result = { available: false, reason: 'denied' };
    }
    staleTripChecked.set(id, { at: Date.now(), available: result.available });
    if (!result.available && toast) {
        try { window.showToast?.('Este viaje ya no está disponible', 'warning'); } catch (_) {}
    }
    return result.available;
}

// Service worker abrió la app en frío desde un aviso de viaje: ?hrPushTrip=<id>
(function bootStalePushTripFromUrl() {
    try {
        if (typeof location === 'undefined') return;
        const url = new URL(location.href);
        const tripId = url.searchParams.get('hrPushTrip');
        if (!tripId) return;
        url.searchParams.delete('hrPushTrip');
        try { history.replaceState(history.state, '', url.pathname + (url.search || '') + url.hash); } catch (_) {}
        let tries = 0;
        const timer = setInterval(() => {
            tries += 1;
            if (window.db && window.appId && window.currentUser?.uid) {
                clearInterval(timer);
                checkPushTripStillAvailable(tripId).catch(() => {});
            } else if (tries > 60) {
                clearInterval(timer);
            }
        }, 500);
    } catch (_) {}
})();

function checkTappedPushTrip(data = {}) {
    try {
        if (!isStalePushTripType(data)) return;
        const tripId = data.tripId || '';
        if (!tripId) return;
        checkPushTripStillAvailable(tripId).catch(() => {});
    } catch (_) {}
}

function handleNotificationNavigation(data = {}) {
    ackPushToServer(data, 'tap');
    const type = String(data.type || '');
    const tag = String(data.tag || '');
    const isTripOffer = type === 'trip_offer'
        || type === 'freight_trip_alert'
        || type === 'ride_demand_alert'
        || type === 'new_trip_staff'
        || type === 'passenger_counter'
        || type === 'trip_price_boost'
        || type === 'push_test'
        || tag.startsWith('trip-offer-')
        || tag.startsWith('freight-alert-')
        || tag.startsWith('ride-demand-')
        || tag.startsWith('staff-trip-')
        || tag.startsWith('passenger-counter-')
        || tag.startsWith('trip-price-boost-')
        || tag.startsWith('trip-boost-')
        || tag.startsWith('trip-boost-')
        || tag.startsWith('push-test-');
    const isPassengerTrip = type === 'driver_bid'
        || type === 'trip_accepted'
        || type === 'trip_arrived'
        || type === 'staff_created_trip'
        || data.openPassenger === 'true'
        || data.openPassenger === true
        || data.openClient === 'true'
        || data.openClient === true
        || tag.startsWith('driver-bid-')
        || tag.startsWith('trip-accepted-')
        || tag.startsWith('trip-arrived-')
        || tag.startsWith('staff-created-');

    if (data.openChat === 'true' || data.openChat === true) {
        location.hash = 'chat';
        const chat = document.getElementById('chat-section');
        if (chat?.classList.contains('collapsed')) window.toggleChat?.();
        return;
    }
    if (
        data.openDeposit === 'true'
        || data.openDeposit === true
        || type === 'deposit_reminder'
        || tag.startsWith('deposit-reminder-')
    ) {
        openDepositFromPush(data);
        return;
    }
    if (isTripOffer || data.openDriver === 'true' || data.openDriver === true) {
        try { location.hash = 'driver'; } catch (_) {}
        const wakeDriverOffer = (playSound = false) => {
            try {
                const driverSession = typeof window.isDriverAppSession === 'function'
                    ? window.isDriverAppSession()
                    : (
                        document.body.classList.contains('driver-mode')
                        || String(window.userProfile?.role || '').toLowerCase() === 'driver'
                        || String(localStorage.getItem('lastUserRole') || '').toLowerCase() === 'driver'
                    );
                if (!driverSession) return;
                document.body.classList.add('driver-mode');
                document.getElementById('driver-view')?.classList.remove('hidden');
                document.getElementById('client-view')?.classList.add('hidden');
                if (playSound) {
                    window.playDriverTripOfferSound?.();
                    window.triggerSuperTripVibration?.();
                }
                const offers = window._lastDriverMyOffers;
                if (Array.isArray(offers) && offers.length) {
                    window.syncDriverTripOfferPopup?.(offers, { forceShow: true });
                }
            } catch (_) {}
        };
        wakeDriverOffer(true);
        setTimeout(() => wakeDriverOffer(false), 500);
        setTimeout(() => wakeDriverOffer(false), 1500);
        // App abierta desde el aviso (puede ser hasta 1 h después): ¿sigue pendiente?
        setTimeout(() => checkTappedPushTrip(data), 1200);
        return;
    }
    if (isPassengerTrip) {
        location.hash = 'client';
        try {
            document.getElementById('client-view')?.classList.remove('hidden');
            document.getElementById('driver-view')?.classList.add('hidden');
            window.showControlPanel?.();
        } catch (_) {}
        return;
    }
    // Pedido de tienda virtual → panel del emprendedor
    if (
        type === 'store_order'
        || data.openMerchant === 'true'
        || data.openMerchant === true
        || tag.startsWith('store-order-')
    ) {
        try { location.hash = 'merchant-store'; } catch (_) {}
        const open = () => {
            try { window.openMerchantPanel?.({ createNew: false }); } catch (_) {}
        };
        open();
        setTimeout(open, 400);
        setTimeout(open, 1200);
        return;
    }
    if (
        type === 'store_order_update'
        || data.openStores === 'true'
        || data.openStores === true
        || tag.startsWith('store-order-upd-')
    ) {
        try { location.hash = 'tiendas'; } catch (_) {}
        try { window.openStoresMarketplace?.(); } catch (_) {}
        return;
    }
    if (type === 'new_trip_staff' || data.openAdmin === 'true' || data.openAdmin === true) {
        location.hash = 'admin';
        return;
    }
    // Notificaciones generales (admin, versión, campañas): abrir centro de notificaciones
    if (shouldOpenNotificationsCenter(data)) {
        openNotificationsCenterFromPush();
        return;
    }
    // Por defecto (avisos de viaje al pasajero, etc.) también ir a la campana
    if (!isTripOffer) {
        openNotificationsCenterFromPush();
    }
}

let onMessageBound = false;
let tokenRefreshBound = false;
let lastWebTokenSaveAt = 0;
let webPushInitPromise = null;
try {
    if (!isCapacitorAndroid()) {
        lastWebTokenValue = localStorage.getItem(LAST_FCM_TOKEN_KEY) || '';
        if (lastWebTokenValue) markWebPushTokenOk(true);
    }
} catch (_) {}

/** Web/PWA: FCM con service worker y VAPID. No se ejecuta en APK Android. */
export async function initFcmPush({ firebaseConfig, vapidKey, db, appId, uid }) {
    if (isCapacitorNative()) return null;
    lastWebInitArgs = { firebaseConfig, vapidKey, db, appId, uid };
    const tokenUid = uid || lastPushUid() || null;
    if (!(await messagingSupportedHere())) return null;

    // iPhone: en pestaña Safari el token NO entrega viajes con la app cerrada.
    if (isIOS() && !canReceiveBackgroundWebPush()) {
        console.warn('initFcmPush: iOS requiere PWA en pantalla de inicio (iOS 16.4+) para push fuera de Safari');
        return null;
    }

    const key = await resolveVapidKey(db, appId, vapidKey);
    if (!key) {
        console.warn('FCM: agrega messaging.vapidKey en config.js o fcmVapidKey en appSettings/main');
        return null;
    }

    if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
        return null;
    }

    await recoverSavedPushTokenFromProfile(db, appId, tokenUid).catch(() => '');
    if (webPushInitPromise) return lastWebTokenValue || webPushInitPromise;

    webPushInitPromise = (async () => {
    try {
        const app = ensureFirebaseApp(firebaseConfig);
        const reg = await registerMessagingServiceWorker();
        try {
            messagingInstance = getMessaging(app);
        } catch (err) {
            if (isUnsupportedMessagingError(err)) return null;
            throw err;
        }
        const token = await getFcmTokenWithRetry(messagingInstance, key, reg);

        if (token) {
            const platform = detectWebPushPlatform();
            const prev = lastWebTokenValue;
            lastWebTokenValue = token;
            claimDevicePushToken(token, platform);
            const now = Date.now();
            const shouldSave = !!tokenUid && (token !== prev || now - lastWebTokenSaveAt > 60 * 1000);
            if (shouldSave) {
                const saved = await saveFcmToken(db, appId, tokenUid, token, platform);
                if (saved) lastWebTokenSaveAt = now;
            }
        }

        if (!onMessageBound) {
            onMessageBound = true;
            onMessage(messagingInstance, (payload) => routeForegroundPush(payload));
        }

        if (tokenUid) {
            bindWebPushTokenRefresh({ firebaseConfig, vapidKey, db, appId, uid: tokenUid });
        }

        return token || lastWebTokenValue || null;
    } catch (e) {
        if (isUnsupportedMessagingError(e)) return null;
        console.warn('initFcmPush:', e);
        if (tokenUid) {
            bindWebPushTokenRefresh({ firebaseConfig, vapidKey, db, appId, uid: tokenUid });
        }
        return lastWebTokenValue || null;
    } finally {
        webPushInitPromise = null;
    }
    })();

    return lastWebTokenValue || webPushInitPromise;
}

function bindWebPushTokenRefresh({ firebaseConfig, vapidKey, db, appId, uid }) {
    if (tokenRefreshBound || !uid || isCapacitorNative()) return;
    tokenRefreshBound = true;
    let lastAttempt = 0;
    const refresh = () => {
        if (document.visibilityState === 'hidden') return;
        const now = Date.now();
        if (now - lastAttempt < 45 * 1000) return;
        lastAttempt = now;
        initFcmPush({ firebaseConfig, vapidKey, db, appId, uid }).catch(() => {});
    };
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refresh();
    });
    window.addEventListener('pageshow', refresh);
    window.addEventListener('focus', () => refresh());
}

export function hasAndroidFcmToken() {
    if (lastAndroidTokenValue) return true;
    try {
        const stored = localStorage.getItem(LAST_FCM_TOKEN_KEY) || '';
        if (stored) {
            lastAndroidTokenValue = stored;
            return true;
        }
    } catch (_) {}
    return false;
}

function normalizeAndroidReceiveState(receive) {
    if (receive === 'granted') return 'granted';
    if (receive === 'denied') return 'denied';
    return 'default';
}

async function readAndroidPermissionParts() {
    let asked = 'default';
    try {
        const perm = await PushNotifications.checkPermissions();
        asked = perm?.receive || 'default';
    } catch (e) {
        console.warn('[push] checkPermissions', e);
    }
    let sys = null;
    try {
        const SK = registerPlugin('SessionKeepalive');
        const res = await SK.areNotificationsEnabled?.();
        if (res && typeof res.enabled === 'boolean') sys = res.enabled;
    } catch (_) {}
    return { asked, sys };
}

function decideAndroidPermission(asked, sys) {
    if (androidNotificationGrantHeld() || asked === 'granted' || sys === true) return 'granted';
    if (asked === 'prompt' || asked === 'prompt-with-rationale') return 'default';
    if (asked === 'denied') return 'denied';
    return 'default';
}

/** Permiso nativo POST_NOTIFICATIONS + interruptor del sistema. No uses Notification.permission del WebView. */
export async function refreshAndroidNativePermission() {
    if (!isCapacitorAndroid()) return getNotificationPermission();
    // S24 (Android 14) y TCL Paper UI: antes de preguntar, areNotificationsEnabled()
    // da false. Eso no es un bloqueo. Después de Permitir sigue en false un momento
    // y, si lo pasamos a denied, el recuadro verde nunca llega.
    if (androidNotificationGrantHeld()) {
        setAndroidNotificationPermissionCache('granted');
        return 'granted';
    }
    const { asked, sys } = await readAndroidPermissionParts();
    const state = decideAndroidPermission(asked, sys);
    if (state === 'granted') holdAndroidNotificationGrant();
    else setAndroidNotificationPermissionCache(state);
    return state;
}

export async function openAndroidNotificationSettings() {
    if (!isCapacitorAndroid()) return false;
    try {
        const SK = registerPlugin('SessionKeepalive');
        if (SK.openNotificationSettings) {
            await SK.openNotificationSettings();
            return true;
        }
        if (SK.openAppSettings) {
            await SK.openAppSettings();
            return true;
        }
    } catch (e) {
        console.warn('[push] openNotificationSettings', e);
    }
    return false;
}

/**
 * Pide permisos para notificaciones emergentes tipo Temu:
 * 1) Notificaciones (Android 13+)
 * 2) Local notifications
 * 3) Full-screen intent / heads-up (Android 14+)
 * 4) Crea canal MAX
 * 5) (opcional) batería sin optimizar
 */
let androidRegisterFlight = null;
let prefetchedAndroidToken = '';
let androidPermissionDialogOpen = false;
let lastAndroidRegisterAt = 0;
/** true cuando el evento `registration` del plugin entregó el token REAL de este equipo. */
let androidNativeTokenConfirmed = false;
/** Cuándo empezó a esperar el token (permiso dado, sin token). 0 = no espera. */
let androidRegisterWaitingSince = 0;
let androidRegisterGaveUpAt = 0;
let androidRegisterError = '';
/** Diagnóstico visible para el conductor (captura de pantalla → soporte). */
const androidPushDiag = {
    pushPlugin: null, keepalivePlugin: null, listeners: null,
    registerCalls: 0, registerError: '', registrationError: '',
    nativeGetToken: '', nativeGetTokenError: '', startedAt: 0
};
function diagSet(k, v) { try { androidPushDiag[k] = typeof v === 'string' ? v.slice(0, 160) : v; } catch (_) {} }

/** Texto corto y copiable con lo que pasó al pedir el token de Google en este equipo. */
export function getAndroidPushDiagnostic() {
    let cap = {};
    try {
        const C = window.Capacitor || {};
        androidPushDiag.pushPlugin = typeof C.isPluginAvailable === 'function' ? C.isPluginAvailable('PushNotifications') : null;
        androidPushDiag.keepalivePlugin = typeof C.isPluginAvailable === 'function' ? C.isPluginAvailable('SessionKeepalive') : null;
        cap = { platform: C.getPlatform?.() || '' };
    } catch (_) {}
    let ua = '';
    try { ua = (navigator.userAgent.match(/Android [\d.]+; [^)]*/) || [''])[0]; } catch (_) {}
    let perm = '';
    try { perm = getNotificationPermission(); } catch (_) {}
    const d = androidPushDiag;
    const error = d.registrationError || d.nativeGetTokenError || d.registerError || androidRegisterError || '';
    const lines = [
        `v=${APP_CONFIG.appVersion || APP_CONFIG.version || ''} plat=${cap.platform || ''} perm=${perm}`,
        `plugins push=${d.pushPlugin} sk=${d.keepalivePlugin} listeners=${d.listeners}`,
        `register x${d.registerCalls} err=${d.registerError || '-'}`,
        `registrationError=${d.registrationError || '-'}`,
        `getFcmToken=${d.nativeGetToken || '-'} err=${d.nativeGetTokenError || '-'}`,
        `fcmEnabled=${isAndroidFcmConfigured()} ${ua}`
    ];
    return { error, text: `HR-PUSH ${new Date().toISOString().slice(0, 16)}Z\n${lines.join('\n')}` };
}
/** Tope de la pastilla "Registrando avisos…": después se muestra "Activar avisos" para reintentar. */
const ANDROID_REGISTER_MAX_WAIT_MS = 75000;

function notifyAndroidRegisterState(type) {
    try { window.dispatchEvent(new CustomEvent(type, { detail: { error: androidRegisterError || '' } })); } catch (_) {}
    try { window.updatePushEnableButton?.(); } catch (_) {}
}

function markAndroidRegisterGaveUp(reason) {
    if (lastAndroidTokenValue || hasAndroidFcmToken()) return;
    if (androidRegisterGaveUpAt) return;
    androidRegisterGaveUpAt = Date.now();
    if (reason && !androidRegisterError) androidRegisterError = reason;
    console.warn('[push] Android sin token; se deja de esperar:', androidRegisterError || reason);
    notifyAndroidRegisterState('honduber-push-register-failed');
}

/** Hay un diálogo de permiso o un register() en curso (no abrir otros diálogos/ajustes encima). */
export function isAndroidPushRegistrationBusy() {
    if (!isCapacitorAndroid()) return false;
    if (lastAndroidTokenValue || hasAndroidFcmToken()) return false;
    return !!(androidPermissionDialogOpen || androidRegisterFlight || androidTokenWatchdog);
}

/** Estado para la pastilla: `gaveUp` = ya no mostrar el spinner. */
export function getAndroidPushRegisterState() {
    const hasToken = !!(lastAndroidTokenValue || hasAndroidFcmToken());
    const timedOut = !hasToken && androidRegisterWaitingSince > 0
        && Date.now() - androidRegisterWaitingSince > ANDROID_REGISTER_MAX_WAIT_MS;
    if (timedOut && !androidRegisterGaveUpAt) {
        // Marca diferida para que el evento salga una sola vez.
        setTimeout(() => markAndroidRegisterGaveUp('timeout'), 0);
    }
    return {
        hasToken,
        busy: isAndroidPushRegistrationBusy(),
        gaveUp: !hasToken && (!!androidRegisterGaveUpAt || timedOut),
        error: androidRegisterError || ''
    };
}

/** El conductor toca Activar avisos otra vez: se permite un intento nuevo. */
export function resetAndroidPushRegisterFailure() {
    androidRegisterGaveUpAt = 0;
    androidRegisterError = '';
    androidRegisterWaitingSince = 0;
}

function readPushTokenValue(token) {
    if (!token) return '';
    if (typeof token === 'string') return token.trim();
    return String(token.value || token.token || '').trim();
}

async function rememberAndroidToken(token) {
    const value = String(token || '').trim();
    if (!value) return null;
    prefetchedAndroidToken = value;
    if (androidNotificationGrantHeld() || getNotificationPermission() === 'granted') {
        await persistAndroidToken(value);
        ensureAndroidPushChannels().catch(() => {});
    }
    return value;
}

/**
 * Antes de Permitir solo engancha listeners.
 * En el S24 Ultra, getToken en ese momento traba el puente y el aviso no se activa nunca.
 */
export function prefetchAndroidFcmToken() {
    if (!isCapacitorAndroid() || !isAndroidFcmConfigured()) return Promise.resolve(null);
    if (lastAndroidTokenValue || prefetchedAndroidToken) {
        return Promise.resolve(lastAndroidTokenValue || prefetchedAndroidToken);
    }
    return bindAndroidPushListeners()
        .then(() => lastAndroidTokenValue || prefetchedAndroidToken || null)
        .catch(() => null);
}

/**
 * Un solo getToken a la vez. En el S24, pedir el token y a la vez borrar canales
 * deja el puente de Capacitor colgado y la pastilla no sale de Registrando.
 */
export async function registerAndroidPushNow({ assumeGranted = false } = {}) {
    if (!isCapacitorAndroid()) return lastAndroidTokenValue || null;
    if (androidPermissionDialogOpen && !assumeGranted) {
        return prefetchedAndroidToken || lastAndroidTokenValue || null;
    }
    const granted = assumeGranted || androidNotificationGrantHeld() || getNotificationPermission() === 'granted';
    if (granted) holdAndroidNotificationGrant();
    const ready = prefetchedAndroidToken || lastAndroidTokenValue;
    if (ready) {
        if (granted) {
            await persistAndroidToken(ready);
            // En el S24, register() mientras se tocan canales traba el puente:
            // primero los canales, después el único register() de confirmación.
            ensureAndroidPushChannels().catch(() => {}).finally(() => confirmAndroidTokenOnce());
        }
        return ready;
    }
    // Sin Permitir no se pide el token: en el S24 eso deja el puente colgado.
    if (!granted) return null;
    if (!androidRegisterWaitingSince) androidRegisterWaitingSince = Date.now();
    if (!androidRegisterFlight) {
        androidRegisterFlight = requestAndroidFcmTokenOnce().finally(() => {
            androidRegisterFlight = null;
        });
    }
    const token = await androidRegisterFlight;
    const got = prefetchedAndroidToken || token || lastAndroidTokenValue;
    if (got && (androidNotificationGrantHeld() || getNotificationPermission() === 'granted')) {
        await persistAndroidToken(got);
        ensureAndroidPushChannels().catch(() => {});
    }
    return got || null;
}

/**
 * Con permiso ya dado y un token cacheado (que puede ser viejo o de otro equipo),
 * un solo register() en segundo plano por sesión. El evento `registration`
 * reemplaza el token si no coincide. Respeta el "un solo register" del S24.
 */
function confirmAndroidTokenOnce() {
    if (!isCapacitorAndroid() || androidNativeTokenConfirmed) return;
    if (androidPermissionDialogOpen || androidRegisterFlight) return;
    if (lastAndroidRegisterAt && Date.now() - lastAndroidRegisterAt < 30000) return;
    androidRegisterFlight = requestAndroidFcmTokenOnce({ force: true }).catch(() => null).finally(() => {
        androidRegisterFlight = null;
    });
}

async function requestAndroidFcmTokenOnce({ force = false } = {}) {
    await raceTimeout(bindAndroidPushListeners(), 2000, false);
    if (!force && (prefetchedAndroidToken || lastAndroidTokenValue)) {
        return rememberAndroidToken(prefetchedAndroidToken || lastAndroidTokenValue);
    }
    if (androidPermissionDialogOpen) return null;
    // Un solo register(). Otro getToken encima (SessionKeepalive o un reintento
    // a los 4s) es lo que deja al S24 Ultra en Registrando para siempre.
    const since = Date.now() - lastAndroidRegisterAt;
    if (lastAndroidRegisterAt && since < 30000) {
        const waited = await waitForAndroidToken(Math.min(12000, 30000 - since));
        if (waited) return rememberAndroidToken(waited);
        return prefetchedAndroidToken || lastAndroidTokenValue || null;
    }
    lastAndroidRegisterAt = Date.now();
    androidPushDiag.registerCalls += 1;
    try {
        const r = await raceTimeout(Promise.resolve(PushNotifications.register()).then(() => 'ok', (e) => { throw e; }), 8000, 'timeout');
        if (r === 'timeout') diagSet('registerError', 'register_timeout_8s');
    } catch (e) {
        diagSet('registerError', String(e?.message || e || 'register_error'));
        console.warn('[push] register now', e);
    }
    if (force) {
        // El listener `registration` ya guarda el token real; aquí solo esperamos.
        const t0 = Date.now();
        while (!androidNativeTokenConfirmed && Date.now() - t0 < 12000) {
            await new Promise((r) => setTimeout(r, 120));
        }
        return prefetchedAndroidToken || lastAndroidTokenValue || null;
    }
    const fromEvent = await waitForAndroidToken(12000);
    if (fromEvent) return rememberAndroidToken(fromEvent);
    // El evento `registration` no llegó (S24 de conductor: el diálogo de batería /
    // pantalla completa / ubicación pausa la app encima del register()).
    // Un getToken directo del APK (SessionKeepalive.getFcmToken), ya sin otro en curso.
    const fromNative = await fetchNativeFcmToken(6000);
    if (fromNative) return rememberAndroidToken(fromNative);
    if (!prefetchedAndroidToken && !lastAndroidTokenValue) startAndroidTokenWatchdog();
    return prefetchedAndroidToken || lastAndroidTokenValue || null;
}

/**
 * ¿El sistema negó sin mostrar diálogo? (respuesta «denied» casi inmediata y los avisos
 * del sistema apagados). Pura, para pruebas.
 */
export function isPermanentAndroidDenial({ elapsedMs = 0, asked = 'default', sys = null } = {}) {
    return asked === 'denied' && sys !== true && Number(elapsedMs) < 1500;
}

/** Arranca el diálogo nativo en el mismo toque, antes de cualquier await. */
export function beginAndroidNotificationPermissionRequest() {
    if (!isCapacitorAndroid()) return null;
    androidPermissionDialogOpen = true;
    // Si Android pausa la app (diálogo de batería/ubicación del conductor) la promesa
    // puede no volver nunca; sin este tope ningún register() vuelve a correr.
    const safety = setTimeout(() => { androidPermissionDialogOpen = false; }, 30000);
    try {
        const pending = PushNotifications.requestPermissions();
        Promise.resolve(pending).finally(() => {
            clearTimeout(safety);
            androidPermissionDialogOpen = false;
        });
        return pending;
    } catch (_) {
        androidPermissionDialogOpen = false;
        return null;
    }
}

/** Espera la respuesta real. En S24 y TCL el plugin dice denied un momento después de Permitir. */
export async function finishAndroidPermissionRequest(started) {
    if (!isCapacitorAndroid()) return 'default';
    let receive = 'default';
    const askedAt = Date.now();
    try {
        // Con tope: si la respuesta del diálogo se pierde, seguimos leyendo el permiso real.
        const perm = await raceTimeout(started || PushNotifications.requestPermissions(), 30000, null);
        if (!perm) androidPermissionDialogOpen = false;
        receive = perm?.receive || 'default';
    } catch (e) {
        console.warn('[push] requestPermissions', e);
    }
    const acceptGranted = () => {
        holdAndroidNotificationGrant();
        registerAndroidPushNow().catch(() => {});
        return 'granted';
    };
    if (receive === 'granted') return acceptGranted();
    // Bloqueado de antes (Android 13+ tras 2 «No permitir», o apagado en Ajustes):
    // requestPermissions responde «denied» al instante sin mostrar ningún diálogo.
    // No esperar 12-26 s en silencio (el botón parecía no hacer nada): ir directo a Ajustes.
    if (receive === 'denied' && isPermanentAndroidDenial({ elapsedMs: Date.now() - askedAt, ...(await readAndroidPermissionParts()) })) {
        androidPermissionDialogOpen = false;
        setAndroidNotificationPermissionCache('denied');
        return 'denied';
    }

    const deadline = Date.now() + 26000;
    let deniedSince = 0;
    while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 400));
        const { asked, sys } = await readAndroidPermissionParts();
        if (asked === 'granted' || sys === true || androidNotificationGrantHeld()) return acceptGranted();
        if (asked === 'prompt' || asked === 'prompt-with-rationale') {
            deniedSince = 0;
            continue;
        }
        if (asked === 'denied') {
            if (!deniedSince) deniedSince = Date.now();
            // El S24 dice denied unos segundos después de Permitir. No cerrar el aviso.
            if (Date.now() - deniedSince > 12000) {
                setAndroidNotificationPermissionCache('denied');
                return 'denied';
            }
            continue;
        }
    }
    const finalState = await refreshAndroidNativePermission();
    if (finalState === 'granted') return acceptGranted();
    return finalState;
}

export async function requestAndroidTemuNotificationPermissions({
    requestFullScreen = true,
    requestBattery = false,
    requestLocal = false
} = {}) {
    if (!isCapacitorAndroid()) return { ok: false, reason: 'not_android' };

    const result = {
        ok: false,
        push: 'default',
        local: 'default',
        fullScreen: null,
        battery: null
    };

    try {
        // No volver a abrir el diálogo del sistema. En el S24 un segundo
        // requestPermissions cierra Permitir y el aviso no queda.
        const perm = await PushNotifications.checkPermissions();
        result.push = perm.receive || 'default';
    } catch (e) {
        console.warn('[push] request push perm:', e);
    }

    try {
        const SK = registerPlugin('SessionKeepalive');
        const sys = await SK.areNotificationsEnabled?.();
        // No pises un diálogo que el usuario todavía no contestó.
        if (result.push === 'granted' || sys?.enabled === true) {
            result.push = 'granted';
            holdAndroidNotificationGrant();
        }
    } catch (_) {}

    // Un segundo diálogo (local / pantalla completa) en el mismo instante
    // cierra el de notificaciones antes de que el conductor toque Permitir.
    if (result.push !== 'granted') {
        result.ok = false;
        return result;
    }

    // Borrar canales mientras FirebaseMessaging.getToken sigue en curso
    // deja el puente del S24 Ultra colgado y la pastilla no pasa a Avisos activos.
    if (lastAndroidTokenValue || prefetchedAndroidToken) {
        await ensureAndroidPushChannels();
    }

    if (requestLocal) {
        await new Promise((r) => setTimeout(r, 700));
        try {
            if (LocalNotifications?.checkPermissions) {
                let lp = await LocalNotifications.checkPermissions();
                if (lp.display === 'prompt' || lp.display === 'prompt-with-rationale') {
                    lp = await LocalNotifications.requestPermissions();
                }
                result.local = lp.display || 'default';
            }
        } catch (e) {
            console.warn('[push] request local perm:', e);
        }
    }

    // Full-screen intent (banner emergente agresivo en Android 14+)
    if (requestFullScreen) {
        try {
            const SK = registerPlugin('SessionKeepalive');
            const fs = await SK.hasFullScreenIntentPermission?.();
            result.fullScreen = !!fs?.granted;
            if (!fs?.granted) {
                // Abre ajustes del sistema para activar “mostrar a pantalla completa / emergente”
                await SK.requestFullScreenIntentPermission?.();
                // Marcar para re-chequear al volver a la app
                try { sessionStorage.setItem('honduber_await_fullscreen_perm', '1'); } catch (_) {}
            }
        } catch (e) {
            console.warn('[push] fullScreen intent:', e);
        }
    }

    if (requestBattery) {
        try {
            const SK = registerPlugin('SessionKeepalive');
            const bat = await SK.hasBatteryExemption?.();
            result.battery = !!bat?.granted;
            if (!bat?.granted) {
                await SK.requestBatteryExemption?.();
            }
        } catch (e) {
            console.warn('[push] battery:', e);
        }
    }

    const state = normalizeAndroidReceiveState(result.push);
    setAndroidNotificationPermissionCache(state);
    result.ok = result.push === 'granted';
    return result;
}

/**
 * Conductores / quien recibe ofertas de viaje: asegura canal + full-screen intent +
 * (opcional) batería sin optimizar para que el push suene y encienda pantalla fuera de la app.
 * Idempotente: no spamea si ya está concedido.
 */
export async function ensureAndroidTripWakePermissions({
    requestBattery = true,
    requestFullScreen = true
} = {}) {
    if (!isCapacitorAndroid()) return { ok: false, reason: 'not_android' };
    try {
        const res = await requestAndroidTemuNotificationPermissions({
            requestFullScreen,
            requestBattery
        });
        return res;
    } catch (e) {
        console.warn('[push] ensureAndroidTripWakePermissions:', e);
        return { ok: false, reason: e?.message || 'error' };
    }
}

// Exponer para app.js (al ir en línea el conductor)
if (typeof window !== 'undefined') {
    window.ensureAndroidTripWakePermissions = ensureAndroidTripWakePermissions;
    window.initAndroidFcmPush = initAndroidFcmPush;
    window.initFcmPush = initFcmPush;
    window.refreshAndroidNativePermission = refreshAndroidNativePermission;
    window.openAndroidNotificationSettings = openAndroidNotificationSettings;
    window.pingMyPushFromClient = pingMyPushFromClient;
    window.hasSavedWebPushToken = hasSavedWebPushToken;
    window.hasAndroidFcmToken = hasAndroidFcmToken;
    window.isAndroidPushRegistrationBusy = isAndroidPushRegistrationBusy;
    window.getThisDevicePushTarget = getThisDevicePushTarget;
    window.bootWebPushServiceWorker = bootWebPushServiceWorker;
}

function bindAndroidPushResume() {
    if (androidPushResumeBound || typeof document === 'undefined') return;
    androidPushResumeBound = true;
    const onVisible = () => {
        if (document.visibilityState !== 'visible') return;
        refreshAndroidNativePermission().then((state) => {
            if (state === 'granted') {
                try { document.getElementById('notif-prompt-modal')?.remove(); } catch (_) {}
            }
            try { window.updatePushEnableButton?.(); } catch (_) {}
            if (state !== 'granted') return;
            const { db, appId } = androidPushContext;
            initAndroidFcmPush({
                db,
                appId,
                uid: lastPushUid() || null,
                skipPermissionRequest: true
            }).catch(() => {});
        }).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
}

let unsavedAndroidToken = '';

async function persistAndroidToken(tokenValue) {
    if (!tokenValue) return;
    lastAndroidTokenValue = tokenValue;
    androidRegisterWaitingSince = 0;
    androidRegisterGaveUpAt = 0;
    androidRegisterError = '';
    claimDevicePushToken(tokenValue, 'android');
    stopAndroidTokenWatchdog();
    const saveUid = lastPushUid() || androidPushContext.uid || null;
    const { db, appId } = androidPushContext;
    // Si el token llega antes del login, se guarda en cuanto haya uid.
    if (!(saveUid && db && appId)) {
        unsavedAndroidToken = tokenValue;
        return;
    }
    unsavedAndroidToken = '';
    await saveFcmToken(db, appId, saveUid, tokenValue, 'android').catch(() => {});
}

function bindAndroidPushListeners() {
    if (!isCapacitorAndroid()) return Promise.resolve(false);
    if (androidPushListenersPromise) return androidPushListenersPromise;
    androidPushListenersPromise = (async () => {
        await PushNotifications.addListener('registration', async (token) => {
            const tokenValue = readPushTokenValue(token);
            if (!tokenValue) return;
            androidNativeTokenConfirmed = true;
            if (lastAndroidTokenValue && lastAndroidTokenValue !== tokenValue) {
                // El cacheado era viejo o de otro equipo: manda el real.
                console.warn('[push] token Android cambió; guardo el real de este equipo');
                lastAndroidTokenValue = '';
            }
            await rememberAndroidToken(tokenValue);
        });
        await PushNotifications.addListener('registrationError', (err) => {
            console.warn('[push] registrationError', err);
            androidRegisterError = String(err?.error || err?.message || err || 'registration_error').slice(0, 120);
            diagSet('registrationError', androidRegisterError);
            notifyAndroidRegisterState('honduber-push-register-error');
        });
        await PushNotifications.addListener('pushNotificationReceived', (notification) => {
            routeForegroundPush({
                notification: notification.notification || {
                    title: notification.title,
                    body: notification.body
                },
                data: notification.data || notification.notification?.data || {},
                title: notification.title,
                body: notification.body
            });
        });
        await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
            handleNotificationNavigation(action.notification?.data || {});
        });
        try {
            if (LocalNotifications?.addListener) {
                await LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
                    const extra = action.notification?.extra || {};
                    handleNotificationNavigation(extra);
                });
            }
        } catch (_) {}
        bindAndroidPushResume();
        diagSet('listeners', 'ok');
        return true;
    })().catch((e) => {
        diagSet('listeners', `error: ${String(e?.message || e)}`);
        androidPushListenersPromise = null;
        console.warn('[push] listeners', e);
        return false;
    });
    return androidPushListenersPromise;
}

async function waitForAndroidToken(timeoutMs = 10000) {
    if (lastAndroidTokenValue || prefetchedAndroidToken) {
        return lastAndroidTokenValue || prefetchedAndroidToken;
    }
    try {
        const stored = localStorage.getItem(LAST_FCM_TOKEN_KEY) || '';
        if (stored) {
            lastAndroidTokenValue = stored;
            return stored;
        }
    } catch (_) {}
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (lastAndroidTokenValue || prefetchedAndroidToken) {
            return lastAndroidTokenValue || prefetchedAndroidToken;
        }
        await new Promise((r) => setTimeout(r, 80));
    }
    return lastAndroidTokenValue || prefetchedAndroidToken || null;
}

let nativeGetFcmTokenState = 'unknown';

function raceTimeout(promise, ms, fallback) {
    let timer = null;
    return Promise.race([
        Promise.resolve(promise).then(
            (v) => { if (timer) clearTimeout(timer); return v; },
            () => { if (timer) clearTimeout(timer); return fallback; }
        ),
        new Promise((resolve) => {
            timer = setTimeout(() => resolve(fallback), ms);
        })
    ]);
}

function latestStoredFcmToken(map, preferPlatform = '') {
    if (!map || typeof map !== 'object') return null;
    let best = null;
    for (const v of Object.values(map)) {
        const token = typeof v === 'string' ? v : String(v?.token || '');
        if (!token) continue;
        const platform = typeof v === 'object' ? String(v.platform || '') : '';
        const at = typeof v === 'object' ? Number(v.updatedAt) || 0 : 0;
        const pref = preferPlatform && platform === preferPlatform ? 1 : 0;
        const score = pref * 1e15 + at;
        if (!best || score > best.score) best = { token, platform, at, score };
    }
    return best;
}

/**
 * Solo el token guardado EN ESTE equipo (localStorage).
 * Antes también tomaba "el más nuevo" del perfil en Firestore: ese puede ser de OTRO
 * celular de la misma cuenta (p. ej. el TCL). El S24 lo adoptaba como propio, ya no
 * llamaba register() y los viajes le llegaban al otro teléfono.
 */
async function recoverSavedPushTokenFromProfile(_db, _appId, _uid) {
    if (lastAndroidTokenValue || lastWebTokenValue) {
        return lastAndroidTokenValue || lastWebTokenValue;
    }
    try {
        const stored = localStorage.getItem(LAST_FCM_TOKEN_KEY) || '';
        const storedPlat = localStorage.getItem(LAST_FCM_PLATFORM_KEY) || '';
        if (stored) {
            if (isCapacitorAndroid() && storedPlat && storedPlat !== 'android') return '';
            const platform = isCapacitorAndroid()
                ? 'android'
                : (storedPlat || detectWebPushPlatform());
            claimDevicePushToken(stored, platform);
            return stored;
        }
    } catch (_) {}
    return '';
}

async function fetchNativeFcmToken(timeoutMs = 4000) {
    if (!isCapacitorAndroid()) return '';
    if (nativeGetFcmTokenState === 'missing') return '';
    try {
        const SK = registerPlugin('SessionKeepalive');
        const res = await raceTimeout(SK.getFcmToken(), timeoutMs, null);
        if (!res) { diagSet('nativeGetToken', 'timeout'); return ''; }
        nativeGetFcmTokenState = 'ok';
        const tok = String(res?.token || '').trim();
        diagSet('nativeGetToken', tok ? `ok …${tok.slice(-6)}` : 'vacío');
        if (!tok && res?.error) {
            diagSet('nativeGetTokenError', String(res.error));
            if (!androidRegisterError) androidRegisterError = String(res.error).slice(0, 120);
        }
        return tok;
    } catch (e) {
        const msg = String(e?.message || e || '');
        diagSet('nativeGetTokenError', msg || 'getFcmToken_error');
        if (/unimplemented|not implemented|unavailable/i.test(msg)) {
            nativeGetFcmTokenState = 'missing';
        }
        return '';
    }
}

let androidTokenWatchdog = null;
let androidTokenWatchdogBusy = false;

function stopAndroidTokenWatchdog() {
    if (androidTokenWatchdog) {
        clearInterval(androidTokenWatchdog);
        androidTokenWatchdog = null;
    }
    androidTokenWatchdogBusy = false;
}

function startAndroidTokenWatchdog() {
    if (!isCapacitorAndroid() || androidTokenWatchdog) return;
    let attempt = 0;
    androidTokenWatchdog = setInterval(() => {
        if (lastAndroidTokenValue || hasAndroidFcmToken()) {
            stopAndroidTokenWatchdog();
            persistAndroidToken(lastAndroidTokenValue).catch(() => {});
            return;
        }
        if (androidPermissionDialogOpen || androidRegisterFlight || androidTokenWatchdogBusy) return;
        if (Date.now() - lastAndroidRegisterAt < 30000) return;
        androidTokenWatchdogBusy = true;
        attempt += 1;
        registerAndroidPushNow().then((native) => {
            if (native) stopAndroidTokenWatchdog();
        }).catch((e) => {
            console.warn('[push] token watchdog', e);
        }).finally(() => {
            androidTokenWatchdogBusy = false;
            if (attempt >= 2 && !lastAndroidTokenValue && !hasAndroidFcmToken()) {
                markAndroidRegisterGaveUp(androidRegisterError || 'no_token');
            }
        });
        if (attempt >= 2) stopAndroidTokenWatchdog();
    }, 8000);
}

/** Si el permiso ya está, no pide nada: registra FCM hasta que quede el token. */
export async function ensureAndroidPushToken({ db, appId, uid } = {}) {
    if (!isCapacitorAndroid()) return lastAndroidTokenValue || null;
    if (!isAndroidFcmConfigured()) return lastAndroidTokenValue || null;
    if (db && appId) androidPushContext = { db, appId, uid: uid || androidPushContext.uid || lastPushUid() || null };
    if (uid) rememberPushUid(uid);
    bindAndroidPushListeners();

    if (unsavedAndroidToken) {
        await persistAndroidToken(unsavedAndroidToken);
    }

    if (lastAndroidTokenValue || hasAndroidFcmToken()) {
        await persistAndroidToken(lastAndroidTokenValue);
        return lastAndroidTokenValue;
    }

    const recovered = await recoverSavedPushTokenFromProfile(
        androidPushContext.db,
        androidPushContext.appId,
        lastPushUid() || uid || null
    ).catch(() => '');
    if (recovered) {
        await persistAndroidToken(recovered);
        return recovered;
    }

    return registerAndroidPushNow();
}

if (typeof window !== 'undefined') {
    window.ensureAndroidPushToken = ensureAndroidPushToken;
    if (isCapacitorAndroid()) {
        try {
            const stored = localStorage.getItem(LAST_FCM_TOKEN_KEY) || '';
            if (stored) lastAndroidTokenValue = stored;
        } catch (_) {}
        try { bindAndroidPushListeners(); } catch (_) {}
    }
}

/** APK Android: push nativo vía Capacitor. No registra SW ni toca tokens web. */
export async function initAndroidFcmPush({ db, appId, uid, skipPermissionRequest = false } = {}) {
    if (!isCapacitorAndroid()) return null;
    if (!isAndroidFcmConfigured()) {
        console.warn('initAndroidFcmPush: falta google-services.json para honduraite.com');
        return null;
    }
    if (db && appId) {
        androidPushContext = { db, appId, uid: uid || androidPushContext.uid || lastPushUid() || null };
    }
    const tokenUid = uid || lastPushUid() || androidPushContext.uid || null;
    if (tokenUid) rememberPushUid(tokenUid);

    bindAndroidPushListeners();

    await recoverSavedPushTokenFromProfile(
        androidPushContext.db,
        androidPushContext.appId,
        tokenUid
    ).catch(() => '');
    if (lastAndroidTokenValue) {
        persistAndroidToken(lastAndroidTokenValue).catch(() => {});
    }
    if (androidPushInitPromise) {
        return lastAndroidTokenValue || androidPushInitPromise;
    }

    androidPushInitPromise = (async () => {
        try {
            let nativePerm = await refreshAndroidNativePermission();
            if (nativePerm !== 'granted' && !skipPermissionRequest) {
                const temu = await requestAndroidTemuNotificationPermissions({
                    requestFullScreen: false,
                    requestBattery: false
                });
                nativePerm = await refreshAndroidNativePermission();
                if (nativePerm !== 'granted' && temu.push !== 'granted') {
                    startAndroidTokenWatchdog();
                    return lastAndroidTokenValue || null;
                }
            }
            const token = await registerAndroidPushNow({
                assumeGranted: nativePerm === 'granted'
            });
            androidPushInitialized = !!token;
            return token || lastAndroidTokenValue || null;
        } catch (e) {
            console.warn('initAndroidFcmPush:', e);
            return lastAndroidTokenValue || null;
        } finally {
            androidPushInitPromise = null;
        }
    })();

    return lastAndroidTokenValue || androidPushInitPromise;
}

/**
 * Pantalla de login / sesión cerrada: hay que seguir recibiendo el aviso de viaje.
 * El token ya quedó en el conductor; aquí solo se escucha y se pinta el banner.
 * No pide permiso (eso es al entrar a la cuenta) y NO bloquea un registro posterior.
 */
export async function initClosedSessionPushReceiver({ db, appId, firebaseConfig, vapidKey } = {}) {
    const uid = lastPushUid();
    closedSessionPushBooted = true;
    if (isCapacitorAndroid()) {
        return initAndroidFcmPush({
            db,
            appId,
            uid: uid || null,
            skipPermissionRequest: true
        }).catch(() => null);
    }
    if (isCapacitorNative()) return null;
    if (onMessageBound) return lastWebTokenValue || 'ready';
    try {
        await initTripNotifications();
    } catch (_) {}
    if (!uid || !firebaseConfig) return uid ? null : 'sw';
    if (isIOS() && !canReceiveBackgroundWebPush()) return null;
    return initFcmPush({
        firebaseConfig,
        vapidKey: vapidKey || '',
        db,
        appId,
        uid
    }).catch(() => null);
}
