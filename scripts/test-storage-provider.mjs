/**
 * Proveedor de archivos en la app y enrutado de lecturas.
 * No usa credenciales ni red. Carga los módulos del navegador como ESM
 * (el package.json de la raíz es commonjs).
 *
 *   node scripts/test-storage-provider.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const { APP_CONFIG } = await loadEsm('../js/config.js');
const { getStorageProvider, readRoute, planRead } = await loadEsm('../js/storage-routing.js');

const firebaseUrl = 'https://firebasestorage.googleapis.com/v0/b/comedor-86278.firebasestorage.app/o/artifacts%2Fcomayagua-vip-pro-v4%2Fusers%2Fu%2Fverification%2Fselfie.jpg?alt=media&token=abc';
const appHost = 'https://comedor-86278.firebasestorage.app/o/artifacts/x.jpg?alt=media';
const publicR2 = 'https://pub-abc.r2.dev/artifacts/comayagua-vip-pro-v4/users/u/store_logos/l.jpg';
const customPublic = 'https://cdn.honduraite.com/artifacts/comayagua-vip-pro-v4/users/u/store_products/p.jpg';
const signed = 'https://abc.r2.cloudflarestorage.com/honduraite-private/artifacts/a.jpg?X-Amz-Signature=deadbeef';
const key = 'artifacts/comayagua-vip-pro-v4/users/u/verification/selfie.jpg';
const r2ref = `r2://${key}`;

assert.equal(APP_CONFIG.storageProvider, 'firebase', 'el flag de la app tiene que nacer en firebase');
assert.equal(APP_CONFIG.storageServiceUrl, 'https://honduraite-storage.<subdomain>.workers.dev');
assert.equal(APP_CONFIG.r2PublicUrl, 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev');
assert.equal(getStorageProvider(APP_CONFIG), 'firebase');
assert.equal(getStorageProvider({}), 'firebase');
assert.equal(getStorageProvider(undefined), 'firebase');
assert.equal(getStorageProvider({ storageProvider: 'FIREBASE' }), 'firebase');
assert.equal(getStorageProvider({ storageProvider: '' }), 'firebase');
assert.equal(getStorageProvider({ storageProvider: 's3' }), 'firebase');
assert.equal(getStorageProvider({ storageProvider: 'r2' }), 'r2');
assert.equal(getStorageProvider({ storageProvider: 'R2' }), 'r2');

const fb = readRoute(firebaseUrl, APP_CONFIG);
assert.equal(fb.action, 'use');
assert.equal(fb.kind, 'firebase');
assert.equal(fb.url, firebaseUrl);

const host = readRoute(appHost, {});
assert.equal(host.kind, 'firebase');
assert.equal(host.action, 'use');

const gs = planRead('gs://comedor-86278.firebasestorage.app/artifacts/a.jpg');
assert.equal(gs.kind, 'firebase');

const pub = readRoute(publicR2, {});
assert.equal(pub.action, 'use');
assert.equal(pub.kind, 'public');

const custom = readRoute(customPublic, { r2PublicUrl: 'https://cdn.honduraite.com' });
assert.equal(custom.action, 'use');
assert.equal(custom.kind, 'public');

const unknownHost = readRoute(customPublic, {});
assert.equal(unknownHost.action, 'use');
assert.equal(unknownHost.kind, 'passthrough');

const already = readRoute(signed, {});
assert.equal(already.action, 'use');
assert.equal(already.kind, 'signed-url');

const viaRef = readRoute(r2ref, APP_CONFIG);
assert.equal(viaRef.action, 'sign');
assert.equal(viaRef.kind, 'signed');
assert.equal(viaRef.key, key);

const viaKey = readRoute(key, { storageProvider: 'firebase' });
assert.equal(viaKey.action, 'sign');
assert.equal(viaKey.key, key);

assert.equal(readRoute('', {}).action, 'empty');
assert.equal(readRoute('data:image/jpeg;base64,aaa', {}).action, 'use');

const src = fs.readFileSync(new URL('../js/storage.js', import.meta.url), 'utf8');
assert.match(src, /getStorageProvider\(appConfig\(\)\) === "r2"/);
assert.match(src, /uploadBytes\(storageRef, blob/);
assert.match(src, /getDownloadURL\(storageRef\)/);

console.log('storage provider + read routing: PASS');
