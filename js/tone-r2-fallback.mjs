/**
 * Audios públicos de R2 para cuando appSettings/main no cargó o no tiene el evento.
 * chat y passenger_waiting se quedan con el tono corto de siempre.
 */

export const TONE_EVENT_ALIASES = {
    client_trip_accepted: 'passenger_accepted',
    client_new_offer: 'passenger_offer',
};

export const R2_TONE_FALLBACKS = {
    passenger_accepted: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my646733_413jk_honduraite-cliente-servicio-tomado.mp3',
    passenger_offer: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my6467ft_q38qa_honduraite-cliente-nueva-oferta.mp3',
    passenger_arrived: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my64m3na_imh0a_honduraite-cliente-conductor-llego.mp3',
    passenger_counter: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my64m3yj_gp3ul_honduraite-conductor-contraoferta.mp3',
    ride_demand: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my64m48o_8hwjc_honduraite-conductor-demanda.mp3',
    store_order_update: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my64m4il_q3da3_honduraite-pedido-actualizacion.mp3',
    deposit: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my64m4qj_ezp5a_honduraite-general-deposito.mp3',
    general: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my64m4yz_lgkmm_honduraite-general-aviso-nuevo.mp3',
    driver_bid_chosen: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/comayagua-vip-pro-v4/public/tones/custom_my64m59i_w8qao_honduraite-conductor-oferta-elegida.mp3',
};

export function canonicalToneEvent(eventId) {
    const id = String(eventId || '');
    return TONE_EVENT_ALIASES[id] || id;
}

export function r2FallbackToneId(eventId) {
    const id = canonicalToneEvent(eventId);
    return R2_TONE_FALLBACKS[id] ? `r2fallback_${id}` : '';
}

export function r2FallbackToneRecord(eventId) {
    const id = canonicalToneEvent(eventId);
    const url = R2_TONE_FALLBACKS[id];
    if (!url) return null;
    return {
        id: r2FallbackToneId(id),
        name: `R2 · ${id}`,
        flavor: 'custom',
        kind: 'file',
        blurb: 'Audio de respaldo',
        url,
        notes: null,
        fileName: url.split('/').pop() || null,
        createdAt: 0,
    };
}

export function remoteToneEntry(toneMap, eventId, platform = 'web') {
    if (!toneMap || typeof toneMap !== 'object') return '';
    const id = canonicalToneEvent(eventId);
    const alias = Object.keys(TONE_EVENT_ALIASES).find((key) => TONE_EVENT_ALIASES[key] === id);
    return String(
        toneMap?.[platform]?.[id]
        || toneMap?.[platform]?.[eventId]
        || toneMap?.[id]
        || toneMap?.[eventId]
        || (alias ? (toneMap?.[platform]?.[alias] || toneMap?.[alias]) : '')
        || ''
    );
}

/** Si la config remota no trajo el evento, usa el MP3 de R2. */
export function resolveToneWithR2Fallback(eventId, { remoteLoaded = false, remoteToneMap = null, assignedId = '', platform = 'web' } = {}) {
    const canonical = canonicalToneEvent(eventId);
    const remoteId = remoteLoaded ? remoteToneEntry(remoteToneMap, canonical, platform) : '';
    if (remoteId) return { eventId: canonical, toneId: remoteId, source: 'remote' };
    const fallback = r2FallbackToneRecord(canonical);
    if (fallback) return { eventId: canonical, toneId: fallback.id, url: fallback.url, source: 'r2' };
    return { eventId: canonical, toneId: assignedId || '', source: 'default' };
}
