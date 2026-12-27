/**
 * Monto hablado y respaldo R2 de tonos.
 *   node scripts/test-spoken-amount-tones.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const speech = await loadEsm('../js/spoken-trip-amount.mjs');
const tones = await loadEsm('../js/tone-r2-fallback.mjs');

assert.equal(speech.formatClientOfferSpeech({ name: 'Ana López', amount: 90 }), 'Nueva oferta de Ana por 90 lempiras.');
assert.equal(speech.formatClientOfferSpeech({ amount: 44 }), 'Nueva oferta por 44 lempiras.');
assert.equal(speech.formatDriverBoostSpeech({ amount: 120 }), 'El cliente subió el precio a 120 lempiras.');
assert.equal(speech.formatClientOfferSpeech({ name: 'Luis', amount: 0 }), '');
assert.equal(speech.spokenAmountKey('passenger_offer', 't1', 90), 'passenger_offer|t1|90');
assert.equal(speech.pickSpanishSpeechVoice([
    { lang: 'en-US', name: 'English' },
    { lang: 'es-MX', name: 'Mexico' },
    { lang: 'es-HN', name: 'Honduras' },
]).name, 'Honduras');
assert.equal(speech.speechIsMuted({ notificationSpeechEnabled: false }), true);
assert.equal(speech.speechIsMuted({ notificationSpeechEnabled: true }, { getItem: () => null }), false);

assert.equal(tones.canonicalToneEvent('client_trip_accepted'), 'passenger_accepted');
assert.equal(tones.canonicalToneEvent('client_new_offer'), 'passenger_offer');
assert.equal(tones.R2_TONE_FALLBACKS.chat, undefined);
assert.equal(tones.R2_TONE_FALLBACKS.passenger_waiting, undefined);

const missing = tones.resolveToneWithR2Fallback('passenger_offer', { remoteLoaded: false });
assert.equal(missing.source, 'r2');
assert.match(missing.url, /honduraite-cliente-nueva-oferta\.mp3$/);

const unloadedChosen = tones.resolveToneWithR2Fallback('driver_bid_chosen', { remoteLoaded: false });
assert.equal(unloadedChosen.source, 'r2');
assert.match(unloadedChosen.url, /honduraite-conductor-oferta-elegida\.mp3$/);

const remote = tones.resolveToneWithR2Fallback('passenger_accepted', {
    remoteLoaded: true,
    remoteToneMap: { web: { passenger_accepted: 'custom_admin' } },
    platform: 'web',
});
assert.equal(remote.source, 'remote');
assert.equal(remote.toneId, 'custom_admin');

const remoteMissing = tones.resolveToneWithR2Fallback('deposit', {
    remoteLoaded: true,
    remoteToneMap: { web: { general: 'web_chime' } },
    platform: 'web',
});
assert.equal(remoteMissing.source, 'r2');

const chat = tones.resolveToneWithR2Fallback('chat', { remoteLoaded: false });
assert.equal(chat.source, 'default');

const tonesSrc = fs.readFileSync(new URL('../js/notification-tones.js', import.meta.url), 'utf8');
assert.match(tonesSrc, /driver_bid_chosen/);
assert.match(tonesSrc, /speakClientOfferAmount/);
assert.match(tonesSrc, /r2FallbackToneRecord/);
assert.match(tonesSrc, /resolveToneWithR2Fallback/);

const worker = fs.readFileSync(new URL('../worker/src/trip-http.js', import.meta.url), 'utf8');
assert.match(worker, /toneEventForWinningBid/);
assert.doesNotMatch(
    worker.slice(worker.indexOf("route.action === 'take'"), worker.indexOf("route.action === 'take'") + 1800),
    /toneEvent: 'passenger_accepted'/
);

const version = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url), 'utf8'));
assert.equal(version.version, '2026.10.26.178');
console.log('ok');
