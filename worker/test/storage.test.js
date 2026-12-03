import test from 'node:test';
import assert from 'node:assert/strict';
import {
    generateKeyPair, exportJWK, exportPKCS8, createLocalJWKSet, SignJWT, decodeJwt, jwtVerify, importJWK,
} from 'jose';

import { authorize, MB } from '../src/permissions.js';
import { resolveAccess, ADMIN_EMAIL, STORAGE_RULES_ADMIN_UID } from '../src/staff.js';
import { createHandler } from '../src/handler.js';
import { verifyFirebaseIdToken, FIREBASE_JWKS_URL, FIREBASE_PROJECT_ID } from '../src/firebase-token.js';
import {
    getGoogleAccessToken, fetchRoleDoc, parseServiceAccount, resetGoogleTokenCache, DATASTORE_SCOPE, TOKEN_URL,
} from '../src/firestore.js';
import { AwsClient } from 'aws4fetch';
import { createR2, presignUrl } from '../src/r2.js';
import { configFromEnv } from '../src/config.js';
import { DEFAULT_ORIGINS } from '../src/origins.js';

const APP = 'comayagua-vip-pro-v4';
const PUBLIC = 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev';
const owner = { signedIn: true, uid: 'owner', staff: false, admin: false };
const other = { signedIn: true, uid: 'other', staff: false, admin: false };
const staff = { signedIn: true, uid: 'sup', staff: true, admin: false };
const admin = { signedIn: true, uid: 'adm', staff: true, admin: true };
const anon = { signedIn: false, uid: null, staff: false, admin: false };

const path = (suffix) => `artifacts/${APP}/users/owner/${suffix}`;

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
    }
    assert.equal(read(anon, path('store_logos/l.jpg')).bucketKind, 'public');
    assert.equal(read(anon, path('store_products/p.jpg')).ok, true);
    assert.equal(read(other, path('vehicles/v1/ext-front.jpg')).ok, true);
    assert.equal(read(anon, path('vehicles/v1/ext-front.jpg')).status, 401);
    assert.equal(read(other, path('vehicles/v1/docs/license-front.jpg')).status, 403);
    assert.equal(read(owner, path('vehicles/v1/docs/license-front.jpg')).ok, true);
    assert.equal(read(staff, path('vehicles/v1/docs/license-front.jpg')).ok, true);
    assert.equal(read(anon, `artifacts/${APP}/settings/logo.png`).ok, true);
    assert.equal(read(anon, `artifacts/${APP}/public/apk/honduraite.apk`).ok, true);
    assert.equal(write(owner, verification, 'image/jpeg', 10 * MB - 1).ok, true);
    assert.equal(write(owner, verification, 'image/jpeg', 10 * MB).status, 400);
    assert.equal(write(other, verification, 'image/jpeg', 1000).status, 403);
    assert.equal(write(owner, path('surveys/a.webm'), 'audio/webm', 7 * MB).ok, true);
    assert.equal(write(owner, path('surveys/a.webm'), 'audio/webm', 8 * MB).status, 400);
    assert.equal(write(owner, path('store_logos/l.jpg'), 'image/png', 11 * MB).ok, true);
    assert.equal(write(owner, path('store_logos/l.jpg'), 'image/png', 12 * MB).status, 400);
    assert.equal(write(admin, `artifacts/${APP}/public/apk/honduraite.apk`, 'application/vnd.android.package-archive', 100 * MB).ok, true);
    assert.equal(write(staff, `artifacts/${APP}/settings/logo.png`, 'image/png', 1000).status, 403);
    assert.equal(authorize({ action: 'read', path: `artifacts/${APP}/users/owner/../../etc/passwd`, actor: owner, appId: APP }).status, 400);
    assert.equal(authorize({ action: 'delete', path: verification, actor: admin, appId: APP }).status, 403);
    assert.equal(authorize({ action: 'delete', path: path('store_logos/l.jpg'), actor: admin, appId: APP }).ok, true);
});

test('staff: mismo orden que roles.js, reglas y storage.rules', async () => {
    const none = async () => null;
    assert.equal((await resolveAccess({ uid: 'u1', email: ADMIN_EMAIL }, none)).source, 'admin-email');
    assert.equal((await resolveAccess({ uid: STORAGE_RULES_ADMIN_UID, email: 'otro@x.com' }, none)).source, 'storage-rules-uid');
    const demoted = await resolveAccess(
        { uid: 'u2', email: 'sozajob146@gmail.com', role: 'supervisor' },
        async () => ({ role: 'client' })
    );
    assert.equal(demoted.staff, false);
    assert.equal(demoted.source, 'roles-doc');
    assert.equal((await resolveAccess({ uid: 'u3', email: ADMIN_EMAIL }, async () => ({ role: 'client' }))).admin, true);
    assert.equal((await resolveAccess({ uid: 'u4', email: 'a@b.c' }, async () => ({ role: 'supervisor' }))).staff, true);
    assert.equal((await resolveAccess({ uid: 'u5', email: 'a@b.c', role: 'supervisor' }, none)).source, 'token-claim');
    const known = await resolveAccess({ uid: 'u6', email: 'SoporteHonduRaite01@gmail.com' }, none);
    assert.equal(known.role, 'supervisor');
    assert.equal(known.admin, false);
    assert.equal((await resolveAccess({ uid: 'u8', email: 'fake@x.com', profileRole: 'admin', role: 'driver' }, none)).staff, false);
    const down = await resolveAccess(
        { uid: 'u9', email: 'a@b.c', role: 'admin' },
        async () => { throw new Error('firestore down'); }
    );
    assert.equal(down.source, 'token-claim');
    assert.equal(down.admin, true);
});

function testConfig() {
    return {
        appId: APP,
        publicUrl: PUBLIC,
        bucket: 'honduraite-fotos',
        publicBucket: 'honduraite-public',
        uploadExpires: 900,
        readExpires: 900,
        origins: DEFAULT_ORIGINS.slice(),
    };
}

function handlerWith(users, roles, sinks = {}) {
    return createHandler({
        config: testConfig(),
        verifyIdToken: async (token) => (token === 'bad' ? null : users[token] || null),
        getRoleDoc: async (uid) => roles[uid] || null,
        presignUpload: async (opts) => {
            (sinks.uploads ||= []).push(opts);
            return {
                uploadUrl: `https://signed.example/${opts.bucket}/${opts.key}?X-Amz-Signature=up`,
                headers: opts.contentType ? { 'Content-Type': opts.contentType } : {},
            };
        },
        presignRead: async (opts) => {
            (sinks.reads ||= []).push(opts);
            return { url: `https://signed.example/get/${opts.bucket}/${opts.key}?X-Amz-Signature=rd` };
        },
        deleteObject: async (opts) => { (sinks.deletes ||= []).push(opts); },
    });
}

async function call(handler, { method = 'POST', path = '/', token, origin, body }) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (origin) headers.origin = origin;
    const res = await handler(new Request(`https://honduraite-storage.test${path}`, {
        method,
        headers,
        body: method === 'GET' || method === 'OPTIONS' ? undefined : JSON.stringify(body ?? {}),
    }));
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}
    return { status: res.status, json, headers: res.headers };
}

test('presign: mismas respuestas, sin red', async () => {
    const users = {
        owner: { uid: 'owner', email: 'owner@x.com' },
        other: { uid: 'other', email: 'other@x.com' },
        sup: { uid: 'sup', email: 'sup@x.com', role: 'supervisor' },
        adm: { uid: 'adm', email: 'adm@x.com', role: 'admin' },
        demoted: { uid: 'demoted', email: 'sozajob146@gmail.com', role: 'supervisor' },
    };
    const sinks = {};
    const handler = handlerWith(users, { demoted: { role: 'client' } }, sinks);

    assert.equal((await call(handler, { method: 'GET', path: '/health' })).json.ok, true);

    const pre = await call(handler, { method: 'OPTIONS', path: '/v1/presign/upload', origin: 'https://honduraite.com' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://honduraite.com');
    const cap = await call(handler, { method: 'OPTIONS', path: '/v1/presign/read', origin: 'capacitor://localhost' });
    assert.equal(cap.headers.get('access-control-allow-origin'), 'capacitor://localhost');
    const web = await call(handler, { method: 'OPTIONS', path: '/v1/presign/upload', origin: 'https://comedor-86278.web.app' });
    assert.equal(web.headers.get('access-control-allow-origin'), 'https://comedor-86278.web.app');
    const evil = await call(handler, { method: 'OPTIONS', path: '/v1/presign/upload', origin: 'https://evil.example' });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);

    assert.equal((await call(handler, { path: '/v1/presign/upload', body: { path: path('verification/selfie.jpg'), contentType: 'image/jpeg', contentLength: 10 } })).status, 401);
    assert.equal((await call(handler, { path: '/v1/presign/upload', token: 'bad', body: { path: path('verification/selfie.jpg'), contentType: 'image/jpeg', contentLength: 10 } })).status, 401);

    const up = await call(handler, {
        path: '/v1/presign/upload',
        token: 'owner',
        origin: 'https://www.honduraite.com',
        body: { path: path('verification/selfie.jpg'), contentType: 'image/jpeg', contentLength: 1200 },
    });
    assert.equal(up.status, 200);
    assert.equal(up.json.method, 'PUT');
    assert.equal(up.json.stored, `r2://${path('verification/selfie.jpg')}`);
    assert.equal(up.json.bucket, 'honduraite-fotos');
    assert.equal(up.json.headers['Content-Type'], 'image/jpeg');
    assert.equal(up.json.expiresIn, 900);
    assert.equal(JSON.stringify(up.json).includes('secret'), false);

    assert.equal((await call(handler, {
        path: '/v1/presign/upload', token: 'other',
        body: { path: path('deposits/1.jpg'), contentType: 'image/jpeg', contentLength: 10 },
    })).status, 403);

    const logo = await call(handler, {
        path: '/v1/presign/upload', token: 'owner',
        body: { path: path('store_logos/l.jpg'), contentType: 'image/webp', contentLength: 50 },
    });
    assert.equal(logo.json.bucket, 'honduraite-public');
    assert.equal(logo.json.stored, `${PUBLIC}/${path('store_logos/l.jpg')}`);

    const pubRead = await call(handler, { path: '/v1/presign/read', body: { ref: path('store_products/p.jpg') } });
    assert.equal(pubRead.json.kind, 'public');
    assert.match(pubRead.json.url, new RegExp(`^${PUBLIC.replace(/[.]/g, '\\.')}/`));
    assert.equal((sinks.reads || []).length, 0);

    assert.equal((await call(handler, { path: '/v1/presign/read', body: { ref: `r2://${path('deposits/1.jpg')}` } })).status, 401);
    assert.equal((await call(handler, { path: '/v1/presign/read', token: 'other', body: { ref: `r2://${path('verification/id-front.jpg')}` } })).status, 403);
    const priv = await call(handler, { path: '/v1/presign/read', token: 'owner', body: { ref: `r2://${path('verification/id-front.jpg')}` } });
    assert.equal(priv.json.kind, 'signed');
    assert.equal(sinks.reads.at(-1).bucket, 'honduraite-fotos');
    assert.equal((await call(handler, { path: '/v1/presign/read', token: 'sup', body: { ref: path('deposits/1.jpg') } })).json.kind, 'signed');
    assert.equal((await call(handler, { path: '/v1/presign/read', token: 'demoted', body: { ref: path('verification/selfie.jpg') } })).status, 403);

    const firebaseUrl = 'https://firebasestorage.googleapis.com/v0/b/comedor-86278.firebasestorage.app/o/a?alt=media&token=abc';
    const old = await call(handler, { path: '/v1/presign/read', body: { ref: firebaseUrl } });
    assert.equal(old.json.kind, 'firebase');
    assert.equal(old.json.url, firebaseUrl);

    assert.equal((await call(handler, {
        path: '/v1/presign/upload', token: 'owner',
        body: { path: path('verification/big.jpg'), contentType: 'image/jpeg', contentLength: 10 * MB },
    })).status, 400);

    const apk = `artifacts/${APP}/public/apk/honduraite.apk`;
    const apkUp = await call(handler, {
        path: '/v1/presign/upload', token: 'adm',
        body: { path: apk, contentType: 'application/vnd.android.package-archive', contentLength: 1000 },
    });
    assert.equal(apkUp.json.bucket, 'honduraite-public');
    assert.equal((await call(handler, { path: '/v1/objects/delete', token: 'adm', body: { path: apk } })).status, 200);
    assert.equal(sinks.deletes[0].bucket, 'honduraite-public');
    assert.equal((await call(handler, { path: '/v1/objects/delete', token: 'sup', body: { path: apk } })).status, 403);
});

test('ID token de Firebase: iss, aud, exp, sub (JWKS local, sin Google)', async () => {
    assert.equal(FIREBASE_PROJECT_ID, 'comedor-86278');
    assert.match(FIREBASE_JWKS_URL, /securetoken@system\.gserviceaccount\.com$/);
    const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'k1';
    jwk.alg = 'RS256';
    jwk.use = 'sig';
    const jwks = createLocalJWKSet({ keys: [jwk] });
    const now = Math.floor(Date.now() / 1000);
    const sign = (extra = {}, opts = {}) => new SignJWT({
        email: 'a@b.c',
        role: 'supervisor',
        auth_time: now - 10,
        user_id: 'user1',
        ...extra,
    })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setSubject(opts.sub === undefined ? 'user1' : opts.sub)
        .setIssuer(opts.iss || `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`)
        .setAudience(opts.aud || FIREBASE_PROJECT_ID)
        .setIssuedAt(opts.iat ?? now)
        .setExpirationTime(opts.exp ?? now + 3600)
        .sign(privateKey);

    const ok = await verifyFirebaseIdToken(await sign(), { jwks });
    assert.equal(ok.uid, 'user1');
    assert.equal(ok.role, 'supervisor');
    await assert.rejects(verifyFirebaseIdToken(await sign({}, { aud: 'otro' }), { jwks }));
    await assert.rejects(verifyFirebaseIdToken(await sign({}, { iss: 'https://securetoken.google.com/otro' }), { jwks }));
    await assert.rejects(verifyFirebaseIdToken(await sign({}, { exp: now - 10, iat: now - 20 }), { jwks }));
    await assert.rejects(verifyFirebaseIdToken(await sign({ auth_time: now + 600 }), { jwks }));
    await assert.rejects(verifyFirebaseIdToken(await sign({ user_id: 'otro' }), { jwks }));
    const noSub = await new SignJWT({ auth_time: now - 5 })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(`https://securetoken.google.com/${FIREBASE_PROJECT_ID}`)
        .setAudience(FIREBASE_PROJECT_ID)
        .setIssuedAt(now)
        .setExpirationTime(now + 60)
        .sign(privateKey);
    await assert.rejects(verifyFirebaseIdToken(noSub, { jwks }));
});

test('token de Firestore se firma con la cuenta de servicio y se cachea', async () => {
    resetGoogleTokenCache();
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const pem = await exportPKCS8(privateKey);
    const account = parseServiceAccount(JSON.stringify({
        client_email: 'svc@comedor-86278.iam.gserviceaccount.com',
        private_key: pem.replace(/\n/g, '\\n'),
        project_id: 'comedor-86278',
    }));
    assert.match(account.private_key, /BEGIN PRIVATE KEY/);
    let calls = 0;
    let assertion = '';
    const fetchImpl = async (url, init) => {
        calls += 1;
        assertion = new URLSearchParams(init.body).get('assertion');
        return new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }), { status: 200 });
    };
    assert.equal(await getGoogleAccessToken(account, fetchImpl), 'ya29.test');
    assert.equal(await getGoogleAccessToken(account, fetchImpl), 'ya29.test');
    assert.equal(calls, 1);
    const claims = decodeJwt(assertion);
    assert.equal(claims.iss, account.client_email);
    assert.equal(claims.aud, TOKEN_URL);
    assert.equal(claims.scope, DATASTORE_SCOPE);
    assert.ok(claims.exp > claims.iat);
    const jwk = await exportJWK(publicKey);
    jwk.alg = 'RS256';
    const { payload } = await jwtVerify(assertion, await importJWK(jwk, 'RS256'), {
        issuer: account.client_email,
        audience: TOKEN_URL,
    });
    assert.equal(payload.scope, DATASTORE_SCOPE);

    const seen = [];
    const fsFetch = async (url, init) => {
        seen.push({ url: String(url), auth: init.headers.Authorization || init.headers.authorization });
        if (String(url).includes('/roles/missing')) return new Response('no', { status: 404 });
        if (String(url).includes('/roles/down')) return new Response('no', { status: 503 });
        return new Response(JSON.stringify({ fields: { role: { stringValue: 'supervisor' } } }), { status: 200 });
    };
    assert.equal(await fetchRoleDoc('missing', { projectId: 'comedor-86278', appId: APP, accessToken: 'ya29.test', fetchImpl: fsFetch }), null);
    assert.deepEqual(await fetchRoleDoc('sup', { projectId: 'comedor-86278', appId: APP, accessToken: 'ya29.test', fetchImpl: fsFetch }), { role: 'supervisor' });
    assert.match(seen[1].url, /documents\/artifacts\/comayagua-vip-pro-v4\/roles\/sup$/);
    assert.equal(seen[1].auth, 'Bearer ya29.test');
    await assert.rejects(fetchRoleDoc('down', { projectId: 'comedor-86278', appId: APP, accessToken: 'ya29.test', fetchImpl: fsFetch }));
});

test('URL firmada de R2 coincide con aws4fetch y ata tipo y tamaño', async () => {
    const creds = {
        accountId: 'abc123def',
        accessKeyId: 'test-access-key',
        secretAccessKey: 'test-secret-key',
    };
    const key = path('verification/selfie.jpg');
    const now = new Date('2026-12-01T01:30:00.000Z');
    const ours = await presignUrl({
        ...creds,
        method: 'PUT',
        bucket: 'honduraite-fotos',
        key,
        contentType: 'image/jpeg',
        contentLength: 100,
        expiresIn: 900,
        now,
    });
    const aws = new AwsClient({
        accessKeyId: creds.accessKeyId,
        secretAccessKey: creds.secretAccessKey,
        service: 's3',
        region: 'auto',
    });
    const raw = `https://${creds.accountId}.r2.cloudflarestorage.com/honduraite-fotos/${key}?X-Amz-Expires=900`;
    const theirs = await aws.sign(raw, {
        method: 'PUT',
        headers: {
            'content-type': 'image/jpeg',
            'content-length': '100',
        },
        aws: { signQuery: true, allHeaders: true, datetime: '20261201T013000Z' },
    });
    const a = new URL(ours.url);
    const b = new URL(theirs.url);
    assert.equal(a.searchParams.get('X-Amz-Signature'), b.searchParams.get('X-Amz-Signature'));
    assert.match(a.searchParams.get('X-Amz-SignedHeaders'), /content-length/);
    assert.match(a.searchParams.get('X-Amz-SignedHeaders'), /content-type/);
    assert.doesNotMatch(ours.url, /test-secret-key/);

    const r2 = createR2(creds);
    const up = await r2.presignUpload({
        bucket: 'honduraite-fotos', key, contentType: 'image/jpeg', contentLength: 100, expiresIn: 900,
    });
    assert.equal(up.headers['Content-Type'], 'image/jpeg');
    assert.equal(new URL(up.uploadUrl).host, 'abc123def.r2.cloudflarestorage.com');
    const read = await r2.presignRead({ bucket: 'honduraite-fotos', key, expiresIn: 900 });
    assert.match(read.url, /X-Amz-Algorithm=AWS4-HMAC-SHA256/);
    assert.doesNotMatch(read.url, /content-length/);
});

test('vars públicas del wrangler y secretos fuera del toml', () => {
    const cfg = configFromEnv({
        APP_ID: APP,
        FIREBASE_PROJECT_ID: 'comedor-86278',
        R2_BUCKET: 'honduraite-fotos',
        R2_PUBLIC_BUCKET: 'honduraite-public',
        R2_PUBLIC_URL: `${PUBLIC}/`,
        R2_ACCOUNT_ID: 'acc',
        R2_ACCESS_KEY_ID: 'key',
        R2_SECRET_ACCESS_KEY: 'secret',
        FIREBASE_SERVICE_ACCOUNT_JSON: '{"client_email":"a@b.c","private_key":"x"}',
    });
    assert.equal(cfg.bucket, 'honduraite-fotos');
    assert.equal(cfg.publicBucket, 'honduraite-public');
    assert.equal(cfg.publicUrl, PUBLIC);
    assert.ok(cfg.origins.includes('https://honduraite.com'));
    assert.ok(cfg.origins.includes('https://localhost'));
});
