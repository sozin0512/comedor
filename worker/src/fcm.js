/**
 * Envío FCM v1 desde el Worker, con el mismo mensaje que sendPushToUser
 * (functions/index.js) para avisos de viaje: data-only en Android (el APK pinta
 * full-screen con su tono), webpush.notification para web/iPhone.
 */
import {
    resolveAndroidPushAudio,
    absolutePushClickUrl,
    isHonduRideAlertType,
    TRIP_OFFER_PUSH_TTL_S,
    HONDU_ICONIC_PUSH_SOUND,
    PUSH_ICON,
} from './trip-alert-rules.js';

export const FCM_INVALID_CODES = new Set(['UNREGISTERED', 'INVALID_ARGUMENT', 'NOT_FOUND', 'SENDER_ID_MISMATCH']);

/** Código si este token hay que borrarlo. INVALID_ARGUMENT solo cuando el texto habla del token. */
export function invalidFcmTokenCode(code, message = '') {
    const c = String(code || '');
    if (c === 'UNREGISTERED' || c === 'NOT_FOUND' || c === 'SENDER_ID_MISMATCH') return c;
    if (c === 'INVALID_ARGUMENT' && /token/i.test(String(message || ''))) return c;
    return '';
}
const RETRYABLE = new Set(['UNAVAILABLE', 'INTERNAL', 'QUOTA_EXCEEDED', 'RESOURCE_EXHAUSTED']);

function clickLinkFor(type, data, openNotifications) {
    if (type === 'trip_offer' || type === 'ride_demand_alert' || data.openDriver === 'true') return '/#driver';
    if (type === 'passenger_counter') return '/#driver';
    if (type === 'driver_bid' || type === 'trip_accepted' || type === 'trip_arrived'
        || data.openPassenger === 'true' || data.openClient === 'true') return '/#client';
    return openNotifications ? '/#notifications' : '/';
}

/** Mensaje base (sin token) igual al del servidor viejo. */
export function buildPushMessage({ title, body, data = {} }) {
    const type = String(data.type || '');
    const audio = resolveAndroidPushAudio();
    const openNotifications = data.openNotifications === 'true'
        || (data.openChat !== 'true' && data.openDriver !== 'true' && data.openPassenger !== 'true'
            && data.openClient !== 'true' && !isHonduRideAlertType(type) && type !== 'chat');
    const safeTitle = String(title || 'HonduRaite').slice(0, 80) || 'HonduRaite';
    const safeBody = String(body || 'Tienes un aviso nuevo.').slice(0, 180) || 'Tienes un aviso nuevo.';
    const clickUrl = absolutePushClickUrl(clickLinkFor(type, data, openNotifications));
    const isTripOffer = type === 'trip_offer' || type === 'ride_demand_alert'
        || type === 'freight_trip_alert' || type === 'trip_price_boost';
    const ttlS = isTripOffer ? TRIP_OFFER_PUSH_TTL_S : 3600;

    const dataFields = Object.fromEntries(Object.entries({
        ...data,
        title: safeTitle,
        body: safeBody,
        style: 'whatsapp',
        temu: '1',
        wake: '1',
        channelId: audio.channelId,
        sound: audio.sound || HONDU_ICONIC_PUSH_SOUND,
        openNotifications: openNotifications ? 'true' : String(data.openNotifications || 'false'),
    }).map(([k, v]) => [k, String(v ?? '')]));

    const collapseKey = tripPushCollapseKey(data);
    const webNotification = { title: safeTitle, body: safeBody, icon: PUSH_ICON, badge: PUSH_ICON };
    if (data.tag) webNotification.tag = String(data.tag);

    const android = { priority: 'HIGH', ttl: `${ttlS}s`, direct_boot_ok: true };
    // Viaje nuevo y subida de precio no se pisan: cada tipo tiene su clave.
    // Chat, aceptado, llegó… no deben borrar al anterior si el teléfono estaba sin red.
    if (collapseKey) android.collapse_key = collapseKey;

    const webpushHeaders = { Urgency: 'high', TTL: String(ttlS) };
    if (collapseKey) webpushHeaders.Topic = collapseKey.slice(0, 32);

    const message = {
        data: dataFields,
        android,
        webpush: {
            headers: webpushHeaders,
            notification: webNotification,
            fcm_options: { link: clickUrl },
        },
    };
    if (isTripOffer) {
        const apnsHeaders = { 'apns-expiration': String(Math.floor(Date.now() / 1000) + ttlS) };
        if (collapseKey) apnsHeaders['apns-collapse-id'] = collapseKey.slice(0, 64);
        message.apns = { headers: apnsHeaders };
    }
    return message;
}

/** Clave de reemplazo: viaje nuevo y subida de tarifa no comparten aviso. */
export function tripPushCollapseKey(data = {}) {
    const tripId = String(data.tripId || '').trim();
    if (!tripId) return '';
    const id = tripId.slice(0, 40);
    const type = String(data.type || '');
    if (type === 'trip_price_boost') return `trip-${id}-boost`;
    if (type === 'trip_offer' || type === 'ride_demand_alert' || type === 'freight_trip_alert') {
        return `trip-${id}-new`;
    }
    if (data.openDriver === 'true') return `trip-${id}`;
    return '';
}

/**
 * Manda `message` a cada token. Devuelve { sent, failed, invalid: [tokens] }.
 * Reintenta una vez los errores pasajeros.
 */
export async function sendToTokens({ projectId, getToken, fetchImpl = fetch, validateOnly = false }, message, tokens) {
    const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
    const accessToken = await getToken();
    let sent = 0;
    let failed = 0;
    const invalid = [];
    const sendOne = async (token, attempt = 0) => {
        let res;
        try {
            res = await fetchImpl(url, {
                method: 'POST',
                headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...(validateOnly ? { validate_only: true } : {}), message: { ...message, token } }),
            });
        } catch (_) {
            if (attempt === 0) return sendOne(token, 1);
            failed += 1;
            return;
        }
        if (res.ok) { sent += 1; return; }
        const err = await res.json().catch(() => ({}));
        const details = err?.error?.details || [];
        const code = details.map((d) => d.errorCode).find(Boolean) || err?.error?.status || String(res.status);
        if (attempt === 0 && (RETRYABLE.has(code) || res.status >= 500)) return sendOne(token, 1);
        failed += 1;
        if (invalidFcmTokenCode(code, err?.error?.message)) invalid.push(token);
    };
    await Promise.all([...new Set(tokens)].map((t) => sendOne(t)));
    return { sent, failed, invalid };
}

/** Manda una tanda de trabajos [{ driverId, title, body, data, tokens }]. */
export async function sendJobs(opts, jobs) {
    return Promise.all(jobs.map(async (j) => {
        if (!j.tokens.length) return { driverId: j.driverId, sent: 0, tokens: 0, invalid: [] };
        const r = await sendToTokens(opts, buildPushMessage(j), j.tokens);
        return { driverId: j.driverId, sent: r.sent, tokens: j.tokens.length, invalid: r.invalid };
    }));
}
