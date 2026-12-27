/**
 * Frases habladas de montos en lempiras. Sin speechSynthesis: solo arma el texto.
 */

export function spokenLempiraAmount(amount) {
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return '';
    const rounded = Math.round(n * 100) / 100;
    const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, '');
    return `${text} lempiras`;
}

export function firstSpokenName(name) {
    const raw = String(name || '').trim();
    if (!raw) return '';
    return raw.split(/\s+/)[0];
}

export function formatClientOfferSpeech({ name = '', amount } = {}) {
    const spoken = spokenLempiraAmount(amount);
    if (!spoken) return '';
    const first = firstSpokenName(name);
    return first
        ? `Nueva oferta de ${first} por ${spoken}.`
        : `Nueva oferta por ${spoken}.`;
}

export function formatDriverBoostSpeech({ amount } = {}) {
    const spoken = spokenLempiraAmount(amount);
    if (!spoken) return '';
    return `El cliente subió el precio a ${spoken}.`;
}

export function spokenAmountKey(eventId, tripId, amount) {
    const n = Number(amount);
    const spoken = Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '';
    return `${eventId || ''}|${tripId || ''}|${spoken}`;
}

export function pickSpanishSpeechVoice(voices = []) {
    const list = Array.isArray(voices) ? voices : [];
    const langOf = (voice) => String(voice?.lang || '').replace('_', '-').toLowerCase();
    return list.find((voice) => langOf(voice) === 'es-hn')
        || list.find((voice) => langOf(voice) === 'es-mx')
        || list.find((voice) => langOf(voice) === 'es' || langOf(voice).startsWith('es-'))
        || null;
}

export function speechIsMuted(win = typeof window !== 'undefined' ? window : null, storage = null) {
    try {
        if (win?.__hrNotificationSpeechMuted === true) return true;
        if (win?.notificationSpeechEnabled === false) return true;
        const store = storage || win?.localStorage;
        if (store?.getItem?.('honduraite_notif_speech') === '0') return true;
        const raw = store?.getItem?.('honduber_passenger_alerts');
        if (raw) {
            const prefs = JSON.parse(raw);
            if (prefs && prefs.voice === false) return true;
        }
    } catch (_) {}
    return false;
}
