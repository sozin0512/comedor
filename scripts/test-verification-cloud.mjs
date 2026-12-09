/**
 *   node scripts/test-verification-cloud.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}
const { verificationSnapshot, createVerificationCloud } = await loadEsm('../js/verification-cloud.js');

const snap = verificationSnapshot({
    name: 'Ana',
    role: 'driver',
    photo: 'data:image/jpeg;base64,AAAA',
    verificationPhoto: 'https://r2.example/selfie.jpg',
    approvalStatus: 'pending',
});
assert.equal(snap.photo, '');
assert.equal(snap.verificationPhoto, 'https://r2.example/selfie.jpg');

const calls = [];
const cloud = createVerificationCloud({
    config: () => ({ storageServiceUrl: 'https://worker.test' }),
    getToken: async () => 'tok',
    fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method });
        return { ok: true, json: async () => ({ record: { approvalStatus: 'approved' }, records: [] }) };
    },
});
assert.equal(cloud.enabled(), true);
const mine = await cloud.mine();
assert.equal(mine.approvalStatus, 'approved');
assert.match(calls[0].url, /\/v1\/verifications\/me$/);

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
assert.match(app, /hrVerificationCloud\.list\('open'\)/);
assert.match(app, /hrVerificationCloud\.review/);
assert.match(app, /mirrorVerification/);

console.log('ok');
