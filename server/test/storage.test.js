'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { authorize, MB } = require('../src/permissions');
const { resolveAccess, ADMIN_EMAIL, STORAGE_RULES_ADMIN_UID } = require('../src/staff');
const { createHandler } = require('../src/server');
const { loadConfig } = require('../src/config');
const { createR2 } = require('../src/r2');
const { DEFAULT_ORIGINS } = require('../src/origins');

const APP = 'comayagua-vip-pro-v4';
const owner = { signedIn: true, uid: 'owner', staff: false, admin: false };
const other = { signedIn: true, uid: 'other', staff: false, admin: false };
const staff = { signedIn: true, uid: 'sup', staff: true, admin: false };
const admin = { signedIn: true, uid: 'adm', staff: true, admin: true };
const anon = { signedIn: false, uid: null, staff: false, admin: false };

function path(suffix) {
    return `artifacts/${APP}/users/owner/${suffix}`;
}

test('matriz de permisos: privado, público, autenticado, anónimo', () => {
    const read = (actor, p) => authorize({ action: 'read', path: p, actor, appId: APP });
    const write = (actor, p, contentType, contentLength) => authorize({
        action: 'write', path: p, actor, contentType, contentLength, appId: APP,
    });

    const verification = path('verification/selfie.jpg');
    assert.equal(read(owner, verification).ok, true);
    assert.equal(read(staff, verification).ok, true);
    assert.equal(read(admin, verification).ok, true);
    assert.equal(read(other, verification).status, 403);
    assert.equal(read(anon, verification).status, 401);

    for (const folder of ['resubmit/x.jpg', 'deposits/1.jpg', 'surveys/a.webm']) {
        const p = path(folder);
        assert.equal(read(other, p).ok, false, folder);
        assert.equal(read(owner, p).ok, true, folder);
        assert.equal(read(staff, p).ok, true, folder);
        assert.equal(read(anon, p).status, 401, folder);
    }

    const logo = path('store_logos/l.jpg');
    const product = path('store_products/p.jpg');
    assert.equal(read(anon, logo).ok, true);
    assert.equal(read(anon, product).ok, true);
    assert.equal(read(anon, logo).bucketKind, 'public');
    assert.equal(read(other, logo).visibility, 'public');

    const vehiclePhoto = path('vehicles/v1/ext-front.jpg');
    const license = path('vehicles/v1/docs/license-front.jpg');
    assert.equal(read(other, vehiclePhoto).ok, true);
    assert.equal(read(anon, vehiclePhoto).status, 401);
    assert.equal(read(other, license).status, 403);
    assert.equal(read(owner, license).ok, true);
    assert.equal(read(staff, license).ok, true);
    assert.equal(read(anon, license).status, 401);

    const profile = path('profile/avatar.jpg');
    assert.equal(read(other, profile).ok, true);
    assert.equal(read(anon, profile).status, 401);

    const settings = `artifacts/${APP}/settings/logo.png`;
    const apk = `artifacts/${APP}/public/apk/honduraite.apk`;
    assert.equal(read(anon, settings).ok, true);
    assert.equal(read(anon, apk).ok, true);
    assert.equal(read(anon, `artifacts/${APP}/public/tones/a.mp3`).ok, true);

    assert.equal(write(owner, verification, 'image/jpeg', 1000).ok, true);
    assert.equal(write(other, verification, 'image/jpeg', 1000).status, 403);
    assert.equal(write(anon, verification, 'image/jpeg', 1000).status, 401);
    assert.equal(write(owner, verification, 'image/jpeg', 10 * MB).status, 400);
    assert.equal(write(owner, verification, 'image/jpeg', 10 * MB - 1).ok, true);
    assert.equal(write(owner, verification, 'audio/webm', 1000).status, 400);
    assert.equal(write(owner, verification, 'application/pdf', 1000).ok, true);
    assert.equal(write(owner, verification, '', 1000).ok, true);

    assert.equal(write(owner, path('surveys/a.webm'), 'audio/webm', 1000).ok, true);
    assert.equal(write(owner, path('surveys/a.webm'), 'audio/webm', 8 * MB).status, 400);
    assert.equal(write(owner, path('surveys/a.jpg'), 'image/jpeg', 9 * MB).ok, true);
    assert.equal(write(other, path('surveys/a.webm'), 'audio/webm', 1000).status, 403);

    assert.equal(write(owner, logo, 'image/png', 11 * MB).ok, true);
    assert.equal(write(owner, logo, 'image/png', 12 * MB).status, 400);
    assert.equal(write(other, product, 'image/jpeg', 1000).status, 403);

    assert.equal(write(admin, settings, 'image/png', 1000).ok, true);
    assert.equal(write(staff, settings, 'image/png', 1000).status, 403);
    assert.equal(write(owner, settings, 'image/png', 1000).status, 403);
    assert.equal(write(admin, apk, 'application/vnd.android.package-archive', 100 * MB).ok, true);
    assert.equal(write(admin, apk, 'application/octet-stream', 200 * MB).status, 400);
    assert.equal(write(staff, apk, 'application/vnd.android.package-archive', 1000).status, 403);
    assert.equal(write(owner, apk, 'application/vnd.android.package-archive', 1000).status, 403);

    assert.equal(write(owner, path('marketplace/1.jpg'), 'image/jpeg', 1000).ok, true);
    assert.equal(read(anon, path('marketplace/1.jpg')).status, 401);
    assert.equal(read(other, path('marketplace/1.jpg')).ok, true);

    assert.equal(authorize({ action: 'read', path: 'nope.jpg', actor: owner, appId: APP }).status, 400);
    assert.equal(authorize({ action: 'read', path: `artifacts/${APP}/users/owner/../../etc/passwd`, actor: owner, appId: APP }).status, 400);
    assert.equal(authorize({ action: 'read', path: 'artifacts/otro-app/users/owner/profile/a.jpg', actor: owner, appId: APP }).status, 400);
    assert.equal(authorize({ action: 'delete', path: verification, actor: owner, appId: APP }).ok, true);
    assert.equal(authorize({ action: 'delete', path: verification, actor: admin, appId: APP }).status, 403);
    assert.equal(authorize({ action: 'delete', path: logo, actor: admin, appId: APP }).ok, true);
    assert.equal(authorize({ action: 'delete', path: apk, actor: admin, appId: APP }).ok, true);
    assert.equal(authorize({ action: 'delete', path: apk, actor: staff, appId: APP }).status, 403);
});

test('staff: mismo orden que roles.js, reglas y storage.rules', async () => {
    const none = async () => null;
    const adminEmail = await resolveAccess({ uid: 'u1', email: ADMIN_EMAIL }, none);
    assert.equal(adminEmail.admin, true);
    assert.equal(adminEmail.source, 'admin-email');

    const byUid = await resolveAccess({ uid: STORAGE_RULES_ADMIN_UID, email: 'otro@x.com' }, none);
    assert.equal(byUid.admin, true);
    assert.equal(byUid.source, 'storage-rules-uid');

    const demoted = await resolveAccess(
        { uid: 'u2', email: 'sozajob146@gmail.com', role: 'supervisor' },
        async () => ({ role: 'client' })
    );
    assert.equal(demoted.staff, false);
    assert.equal(demoted.source, 'roles-doc');

    const supremeNotDemoted = await resolveAccess(
        { uid: 'u3', email: ADMIN_EMAIL, role: 'client' },
        async () => ({ role: 'client' })
    );
    assert.equal(supremeNotDemoted.admin, true);
    assert.equal(supremeNotDemoted.source, 'admin-email');

    const fromDoc = await resolveAccess({ uid: 'u4', email: 'a@b.c' }, async () => ({ role: 'supervisor' }));
    assert.equal(fromDoc.staff, true);
    assert.equal(fromDoc.admin, false);
    assert.equal(fromDoc.source, 'roles-doc');

    const fromClaim = await resolveAccess({ uid: 'u5', email: 'a@b.c', role: 'supervisor' }, none);
    assert.equal(fromClaim.source, 'token-claim');
    assert.equal(fromClaim.staff, true);

    const known = await resolveAccess({ uid: 'u6', email: 'SoporteHonduRaite01@gmail.com' }, none);
    assert.equal(known.role, 'supervisor');
    assert.equal(known.admin, false);
    assert.equal(known.source, 'known-email');

    const soza = await resolveAccess({ uid: 'u7', email: 'sozajob146@gmail.com' }, none);
    assert.equal(soza.staff, true);
    assert.equal(soza.source, 'known-email');

    const profileIgnored = await resolveAccess({ uid: 'u8', email: 'fake@x.com', profileRole: 'admin', role: 'driver' }, none);
    assert.equal(profileIgnored.staff, false);

    const lookupFailed = await resolveAccess(
        { uid: 'u9', email: 'a@b.c', role: 'admin' },
        async () => { throw new Error('firestore down'); }
    );
    assert.equal(lookupFailed.source, 'token-claim');
    assert.equal(lookupFailed.admin, true);

    const anon = await resolveAccess(null, none);
    assert.equal(anon.staff, false);
});

function testConfig(over = {}) {
    return {
        appId: APP,
        publicUrl: 'https://pub-test.r2.dev',
        bucket: 'honduraite-private',
        publicBucket: 'honduraite-public',
        uploadExpires: 900,
        readExpires: 900,
        origins: ['https://honduraite.com', 'capacitor://localhost', 'https://comedor-86278.web.app'],
        ...over,
    };
}

function listen(handler) {
    const server = http.createServer((req, res) => {
        handler(req, res).catch((err) => {
            res.statusCode = 500;
            res.end(err.message);
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

async function call(server, { method = 'POST', path = '/', token, origin, body }) {
    const { port } = server.address();
    const payload = body == null ? '' : JSON.stringify(body);
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
            ...(payload ? { 'Content-Type': 'application/json' } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(origin ? { Origin: origin } : {}),
        },
        body: method === 'GET' || method === 'OPTIONS' ? undefined : payload,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}
    return { status: res.status, json, headers: res.headers, text };
}

test('presign: subida, lectura y borrado sin red externa', async () => {
    const users = {
        owner: { uid: 'owner', email: 'owner@x.com' },
        other: { uid: 'other', email: 'other@x.com' },
        sup: { uid: 'sup', email: 'sup@x.com', role: 'supervisor' },
        adm: { uid: 'adm', email: 'adm@x.com', role: 'admin' },
        demoted: { uid: 'demoted', email: 'sozajob146@gmail.com', role: 'supervisor' },
    };
    const roles = { demoted: { role: 'client' } };
    const uploads = [];
    const reads = [];
    const deletes = [];
    const handler = createHandler({
        config: testConfig(),
        verifyIdToken: async (token) => (token === 'bad' ? null : users[token] || null),
        getRoleDoc: async (uid) => roles[uid] || null,
        presignUpload: async (opts) => {
            uploads.push(opts);
            return {
                uploadUrl: `https://signed.example/${opts.bucket}/${opts.key}?X-Amz-Signature=up`,
                headers: opts.contentType ? { 'Content-Type': opts.contentType } : {},
            };
        },
        presignRead: async (opts) => {
            reads.push(opts);
            return { url: `https://signed.example/get/${opts.bucket}/${opts.key}?X-Amz-Signature=rd` };
        },
        deleteObject: async (opts) => { deletes.push(opts); },
    });
    const server = await listen(handler);
    try {
        const health = await call(server, { method: 'GET', path: '/health' });
        assert.equal(health.status, 200);
        assert.equal(health.json.ok, true);

        const pre = await call(server, {
            method: 'OPTIONS',
            path: '/v1/presign/upload',
            origin: 'https://honduraite.com',
        });
        assert.equal(pre.status, 204);
        assert.equal(pre.headers.get('access-control-allow-origin'), 'https://honduraite.com');
        assert.match(pre.headers.get('access-control-allow-methods'), /POST/);

        const cap = await call(server, {
            method: 'OPTIONS',
            path: '/v1/presign/read',
            origin: 'capacitor://localhost',
        });
        assert.equal(cap.headers.get('access-control-allow-origin'), 'capacitor://localhost');

        const evil = await call(server, {
            method: 'OPTIONS',
            path: '/v1/presign/upload',
            origin: 'https://evil.example',
        });
        assert.equal(evil.headers.get('access-control-allow-origin'), null);

        const noToken = await call(server, {
            path: '/v1/presign/upload',
            body: { path: path('verification/selfie.jpg'), contentType: 'image/jpeg', contentLength: 10 },
        });
        assert.equal(noToken.status, 401);

        const bad = await call(server, {
            path: '/v1/presign/upload',
            token: 'bad',
            body: { path: path('verification/selfie.jpg'), contentType: 'image/jpeg', contentLength: 10 },
        });
        assert.equal(bad.status, 401);

        const up = await call(server, {
            path: '/v1/presign/upload',
            token: 'owner',
            origin: 'https://comedor-86278.web.app',
            body: { path: path('verification/selfie.jpg'), contentType: 'image/jpeg', contentLength: 1200 },
        });
        assert.equal(up.status, 200);
        assert.equal(up.headers.get('access-control-allow-origin'), 'https://comedor-86278.web.app');
        assert.match(up.json.uploadUrl, /X-Amz-Signature=up/);
        assert.equal(up.json.headers['Content-Type'], 'image/jpeg');
        assert.equal(up.json.stored, `r2://${path('verification/selfie.jpg')}`);
        assert.equal(up.json.bucket, 'honduraite-private');
        assert.equal(uploads[0].contentLength, 1200);
        assert.equal(JSON.stringify(up.json).includes('secret'), false);

        const stranger = await call(server, {
            path: '/v1/presign/upload',
            token: 'other',
            body: { path: path('deposits/1.jpg'), contentType: 'image/jpeg', contentLength: 10 },
        });
        assert.equal(stranger.status, 403);

        const logo = await call(server, {
            path: '/v1/presign/upload',
            token: 'owner',
            body: { path: path('store_logos/l.jpg'), contentType: 'image/webp', contentLength: 50 },
        });
        assert.equal(logo.status, 200);
        assert.equal(logo.json.stored, `https://pub-test.r2.dev/${encodeURI(path('store_logos/l.jpg')).replace(/%2F/g, '/')}`);
        assert.equal(logo.json.bucket, 'honduraite-public');

        const pubRead = await call(server, {
            path: '/v1/presign/read',
            body: { ref: path('store_products/p.jpg') },
        });
        assert.equal(pubRead.status, 200);
        assert.equal(pubRead.json.kind, 'public');
        assert.match(pubRead.json.url, /^https:\/\/pub-test\.r2\.dev\//);
        assert.equal(reads.length, 0);

        const privAnon = await call(server, {
            path: '/v1/presign/read',
            body: { ref: `r2://${path('deposits/1.jpg')}` },
        });
        assert.equal(privAnon.status, 401);

        const privOther = await call(server, {
            path: '/v1/presign/read',
            token: 'other',
            body: { ref: `r2://${path('verification/id-front.jpg')}` },
        });
        assert.equal(privOther.status, 403);

        const privOwner = await call(server, {
            path: '/v1/presign/read',
            token: 'owner',
            body: { ref: `r2://${path('verification/id-front.jpg')}` },
        });
        assert.equal(privOwner.status, 200);
        assert.equal(privOwner.json.kind, 'signed');
        assert.match(privOwner.json.url, /X-Amz-Signature=rd/);
        assert.equal(reads.at(-1).bucket, 'honduraite-private');

        const privStaff = await call(server, {
            path: '/v1/presign/read',
            token: 'sup',
            body: { ref: path('deposits/1.jpg') },
        });
        assert.equal(privStaff.status, 200);
        assert.equal(privStaff.json.kind, 'signed');

        const demotedRead = await call(server, {
            path: '/v1/presign/read',
            token: 'demoted',
            body: { ref: path('verification/selfie.jpg') },
        });
        assert.equal(demotedRead.status, 403);

        const firebaseUrl = 'https://firebasestorage.googleapis.com/v0/b/comedor-86278.firebasestorage.app/o/artifacts%2Fx?alt=media&token=abc';
        const old = await call(server, { path: '/v1/presign/read', body: { ref: firebaseUrl } });
        assert.equal(old.status, 200);
        assert.equal(old.json.kind, 'firebase');
        assert.equal(old.json.url, firebaseUrl);

        const tooBig = await call(server, {
            path: '/v1/presign/upload',
            token: 'owner',
            body: { path: path('verification/big.jpg'), contentType: 'image/jpeg', contentLength: 10 * MB },
        });
        assert.equal(tooBig.status, 400);

        const apkUp = await call(server, {
            path: '/v1/presign/upload',
            token: 'adm',
            body: {
                path: `artifacts/${APP}/public/apk/honduraite.apk`,
                contentType: 'application/vnd.android.package-archive',
                contentLength: 1000,
            },
        });
        assert.equal(apkUp.status, 200);
        assert.equal(apkUp.json.bucket, 'honduraite-public');

        const del = await call(server, {
            path: '/v1/objects/delete',
            token: 'adm',
            body: { path: `artifacts/${APP}/public/apk/honduraite.apk` },
        });
        assert.equal(del.status, 200);
        assert.equal(deletes[0].bucket, 'honduraite-public');

        const delDenied = await call(server, {
            path: '/v1/objects/delete',
            token: 'sup',
            body: { path: `artifacts/${APP}/public/apk/honduraite.apk` },
        });
        assert.equal(delDenied.status, 403);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('URL firmada de R2 se arma en local, sin llamar a Cloudflare', async () => {
    const r2 = createR2({
        accountId: 'abc123def',
        accessKeyId: 'test-access-key',
        secretAccessKey: 'test-secret-key',
    });
    const key = `artifacts/${APP}/users/owner/verification/selfie.jpg`;
    const up = await r2.presignUpload({
        bucket: 'honduraite-private',
        key,
        contentType: 'image/jpeg',
        contentLength: 100,
        expiresIn: 900,
    });
    assert.match(up.uploadUrl, /abc123def\.r2\.cloudflarestorage\.com/);
    assert.match(up.uploadUrl, /X-Amz-Signature=/);
    const signedHeaders = new URL(up.uploadUrl).searchParams.get('X-Amz-SignedHeaders') || '';
    assert.match(signedHeaders, /content-type/);
    assert.match(signedHeaders, /content-length/);
    assert.match(up.uploadUrl, /verification%2Fselfie\.jpg|verification\/selfie\.jpg/);
    assert.equal(up.headers['Content-Type'], 'image/jpeg');
    const read = await r2.presignRead({ bucket: 'honduraite-private', key, expiresIn: 900 });
    assert.match(read.url, /X-Amz-Algorithm=AWS4-HMAC-SHA256/);
    assert.doesNotMatch(read.url, /test-secret-key/);
    assert.doesNotMatch(up.uploadUrl, /test-secret-key/);
});

test('config exige las variables y no imprime secretos', () => {
    assert.throws(() => loadConfig({}), /R2_ACCOUNT_ID/);
    const cfg = loadConfig({
        R2_ACCOUNT_ID: 'acc',
        R2_ACCESS_KEY_ID: 'key',
        R2_SECRET_ACCESS_KEY: 'secret',
        R2_BUCKET: 'honduraite-private',
        R2_PUBLIC_URL: 'https://pub-xxx.r2.dev/',
        FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
            project_id: 'comedor-86278',
            client_email: 'svc@comedor-86278.iam.gserviceaccount.com',
            private_key: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n',
        }),
    });
    assert.equal(cfg.publicUrl, 'https://pub-xxx.r2.dev');
    assert.equal(cfg.bucket, 'honduraite-private');
    assert.equal(cfg.publicBucket, 'honduraite-private');
    assert.equal(cfg.separatePublicBucket, false);
    assert.equal(cfg.appId, APP);
    assert.equal(cfg.port, 8080);
    assert.match(cfg.firebasePrivateKey, /BEGIN PRIVATE KEY/);
    assert.ok(cfg.firebasePrivateKey.includes('\n'));
    assert.ok(cfg.origins.includes('https://honduraite.com'));
    assert.ok(cfg.origins.includes('capacitor://localhost'));
    assert.deepEqual(cfg.origins, DEFAULT_ORIGINS);
});
