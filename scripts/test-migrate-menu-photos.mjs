/**
 * Reglas del copiado de fotos de menú. Sin red y sin credenciales.
 *   node scripts/test-migrate-menu-photos.mjs
 */
import assert from 'node:assert/strict';
import { classifyPhotoUrl, publicObjectUrl, sniffImage, isImageResponse } from './migrate-menu-photos-to-r2.mjs';

const path = 'artifacts/comayagua-vip-pro-v4/users/abc/store_products/plato.jpg';
const encoded = encodeURIComponent(path);
const firebase = `https://firebasestorage.googleapis.com/v0/b/comedor-86278.firebasestorage.app/o/${encoded}?alt=media&token=secreto`;

const parsed = classifyPhotoUrl(firebase);
assert.equal(parsed.kind, 'firebase');
assert.equal(parsed.bucket, 'comedor-86278.firebasestorage.app');
assert.equal(parsed.objectPath, path);
assert.equal(firebase.includes('token='), true);
assert.equal(parsed.objectPath.includes('token'), false);

assert.equal(classifyPhotoUrl('https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/artifacts/x.jpg').kind, 'r2');
assert.equal(classifyPhotoUrl('r2://artifacts/comayagua-vip-pro-v4/users/abc/store_products/a.jpg').kind, 'r2');
assert.equal(classifyPhotoUrl('').kind, 'empty');
assert.equal(classifyPhotoUrl('https://example.com/foto.jpg').kind, 'other');

const logo = classifyPhotoUrl(`gs://comedor-86278.appspot.com/artifacts/comayagua-vip-pro-v4/users/abc/store_logos/tienda.jpg`);
assert.equal(logo.kind, 'firebase');
assert.equal(logo.objectPath.endsWith('store_logos/tienda.jpg'), true);

const id = classifyPhotoUrl('https://firebasestorage.googleapis.com/v0/b/b/o/artifacts%2Fotro%2Fusers%2Fa%2Fstore_products%2Fa.jpg');
assert.equal(id.kind, 'out-of-scope');

const deposit = classifyPhotoUrl('https://firebasestorage.googleapis.com/v0/b/b/o/artifacts%2Fcomayagua-vip-pro-v4%2Fusers%2Fa%2Fdeposits%2Fx.jpg');
assert.equal(deposit.kind, 'out-of-scope');

const dot = classifyPhotoUrl('https://firebasestorage.googleapis.com/v0/b/b/o/artifacts%2Fcomayagua-vip-pro-v4%2Fusers%2Fa%2Fstore_products%2F..%2Fdeposits%2Fx.jpg');
assert.equal(dot.kind, 'out-of-scope');

const pub = publicObjectUrl('https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/', path);
assert.equal(pub, `https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev/${path}`);

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
assert.equal(sniffImage(jpeg), 'image/jpeg');
assert.equal(isImageResponse(200, 'application/json', jpeg), true);
assert.equal(isImageResponse(402, 'application/json', jpeg), false);
assert.equal(isImageResponse(200, 'image/png', Buffer.from('nope')), true);

console.log('migrate menu photos: PASS');
