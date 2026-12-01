'use strict';

const { DEFAULT_APP_ID } = require('./permissions');
const { parseOrigins } = require('./origins');

function clampExpires(raw, fallback) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(Math.max(Math.floor(n), 60), 7 * 24 * 60 * 60);
}

function readServiceAccount(env) {
    const raw = env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw || !String(raw).trim()) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (_) {
        throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON no es JSON válido.');
    }
    const privateKey = String(parsed.private_key || '').replace(/\\n/g, '\n');
    if (!parsed.project_id || !parsed.client_email || !privateKey) {
        throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON necesita project_id, client_email y private_key.');
    }
    return {
        projectId: String(parsed.project_id),
        clientEmail: String(parsed.client_email),
        privateKey,
    };
}

function loadConfig(env = process.env) {
    const missing = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_URL']
        .filter((name) => !String(env[name] || '').trim());
    if (missing.length) {
        throw new Error(`Faltan variables: ${missing.join(', ')}`);
    }
    const serviceAccount = readServiceAccount(env);
    const firebaseProjectId = String(env.FIREBASE_PROJECT_ID || serviceAccount?.projectId || '').trim();
    const firebaseClientEmail = String(env.FIREBASE_CLIENT_EMAIL || serviceAccount?.clientEmail || '').trim();
    const firebasePrivateKey = String(env.FIREBASE_PRIVATE_KEY || serviceAccount?.privateKey || '').replace(/\\n/g, '\n').trim();
    const hasCert = !!(firebaseProjectId && firebaseClientEmail && firebasePrivateKey);
    const hasAdc = !!String(env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
    if (!hasCert && !hasAdc) {
        throw new Error('Faltan credenciales de firebase-admin (FIREBASE_SERVICE_ACCOUNT_JSON, o FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY, o GOOGLE_APPLICATION_CREDENTIALS).');
    }
    const bucket = String(env.R2_BUCKET).trim();
    const publicBucket = String(env.R2_PUBLIC_BUCKET || '').trim();
    return {
        port: Number(env.PORT) > 0 ? Number(env.PORT) : 8080,
        appId: String(env.APP_ID || DEFAULT_APP_ID).trim() || DEFAULT_APP_ID,
        accountId: String(env.R2_ACCOUNT_ID).trim(),
        accessKeyId: String(env.R2_ACCESS_KEY_ID).trim(),
        secretAccessKey: String(env.R2_SECRET_ACCESS_KEY).trim(),
        bucket,
        publicBucket: publicBucket || bucket,
        separatePublicBucket: !!(publicBucket && publicBucket !== bucket),
        publicUrl: String(env.R2_PUBLIC_URL).trim().replace(/\/$/, ''),
        uploadExpires: clampExpires(env.PRESIGN_UPLOAD_EXPIRES, 900),
        readExpires: clampExpires(env.PRESIGN_READ_EXPIRES, 900),
        origins: parseOrigins(env.ALLOWED_ORIGINS),
        firebaseProjectId,
        firebaseClientEmail,
        firebasePrivateKey,
        hasCert,
    };
}

module.exports = { loadConfig, clampExpires };
