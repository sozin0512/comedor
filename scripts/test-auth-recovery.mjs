/**
 * Recuperación de contraseña: typos, mensajes y lookup del Worker.
 *   node scripts/test-auth-recovery.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const recovery = await loadEsm('../js/auth-recovery.mjs');
const phoneUtilsSrc = fs.readFileSync(new URL('../js/phone-utils.js', import.meta.url), 'utf8')
    .replace("import { isUsMarket } from './market.js';", 'function isUsMarket() { return false; }');
const phones = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(phoneUtilsSrc)}`);

assert.equal(phones.normalizeHondurasPhone('9999-8888'), '50499998888');
assert.equal(phones.normalizeHondurasPhone('50499998888'), '50499998888');
assert.equal(phones.normalizeHondurasPhone('+504 9999-8888'), '50499998888');

assert.equal(recovery.suggestEmailCorrection('ana@gamil.com'), 'ana@gmail.com');
assert.equal(recovery.suggestEmailCorrection('ana@gmial.com'), 'ana@gmail.com');
assert.equal(recovery.suggestEmailCorrection('ana@gmail.con'), 'ana@gmail.com');
assert.equal(recovery.suggestEmailCorrection('ana@gmail.co'), 'ana@gmail.com');
assert.equal(recovery.suggestEmailCorrection('ana@hotmial.com'), 'ana@hotmail.com');
assert.equal(recovery.suggestEmailCorrection('ana@hotmal.com'), 'ana@hotmail.com');
assert.equal(recovery.suggestEmailCorrection('ana@outlok.com'), 'ana@outlook.com');
assert.equal(recovery.suggestEmailCorrection('ana@yaho.com'), 'ana@yahoo.com');
assert.equal(recovery.suggestEmailCorrection('ana@iclud.com'), 'ana@icloud.com');
assert.equal(recovery.suggestEmailCorrection('ana@gmail.com'), null);
assert.equal(recovery.suggestEmailCorrection('ana@mail.com'), null);
assert.equal(recovery.suggestEmailCorrection('99998888'), null);

assert.match(recovery.passwordResetSuccessMessage('an***@gmail.com'), /Spam \/ Correo no deseado/);
assert.match(recovery.phoneLookupUnavailableMessage(), /no se pudo verificar el teléfono/i);
assert.match(recovery.phoneLookupUnavailableMessage(), /correo electrónico/);
assert.doesNotMatch(recovery.phoneLookupUnavailableMessage(), /No hay cuenta con ese teléfono/);
assert.match(recovery.resetRateLimitedMessage(), /límite de envíos/);

assert.equal(recovery.classifyPasswordResetError({ message: 'PHONE_NOT_FOUND' }).kind, 'phone-not-found');
assert.equal(recovery.classifyPasswordResetError({ message: 'PHONE_LOOKUP_UNAVAILABLE' }).kind, 'phone-unavailable');
assert.equal(recovery.classifyPasswordResetError({ code: 'auth/too-many-requests' }).kind, 'reset-limit');
assert.equal(recovery.classifyPasswordResetError({ message: 'RESET_PASSWORD_EXCEED_LIMIT' }).kind, 'reset-limit');

const found = await recovery.resolvePhoneEmailViaWorker('50499998888', {
    workerUrl: 'https://worker.test',
    fetchImpl: async () => new Response(JSON.stringify({ ok: true, found: true, email: 'Ana@Gmail.com' }), { status: 200 }),
});
assert.deepEqual(found, { status: 'found', email: 'ana@gmail.com' });

const missing = await recovery.resolvePhoneEmailViaWorker('50491111111', {
    workerUrl: 'https://worker.test',
    fetchImpl: async () => new Response(JSON.stringify({ ok: true, found: false }), { status: 200 }),
});
assert.equal(missing.status, 'not_found');

const unavailable = await recovery.resolvePhoneEmailViaWorker('50491111111', {
    workerUrl: 'https://worker.test',
    fetchImpl: async () => new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }),
});
assert.equal(unavailable.status, 'unavailable');

const limited = await recovery.resolvePhoneEmailViaWorker('50491111111', {
    workerUrl: 'https://worker.test',
    fetchImpl: async () => new Response(JSON.stringify({ error: 'rate-limited' }), { status: 429 }),
});
assert.equal(limited.status, 'rate_limited');

const timeout = await recovery.resolvePhoneEmailViaWorker('50491111111', {
    workerUrl: 'https://worker.test',
    fetchImpl: async () => { throw new Error('network'); },
});
assert.equal(timeout.status, 'unavailable');

const creds = fs.readFileSync(new URL('../js/auth-credentials.js', import.meta.url), 'utf8');
assert.match(creds, /resolvePhoneEmailViaWorker/);
assert.match(creds, /phoneLookupError\('unavailable'\)/);
assert.match(creds, /syncPhoneIndexToWorker/);
assert.match(creds, /RESET_PASSWORD_EXCEED_LIMIT|classifyPasswordResetError/);

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /passwordResetSuccessMessage/);
assert.match(app, /forgot-typo-box/);
assert.match(app, /Spam \/ Correo no deseado|passwordResetSuccessMessage/);
assert.match(app, /No se pudo verificar el teléfono|classifyPasswordResetError/);

const version = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url), 'utf8'));
assert.equal(version.version, '2026.10.26.180');

console.log('ok auth-recovery');
