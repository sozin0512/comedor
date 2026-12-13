/**
 * Copia fotos de menú de Firebase Storage a R2. No borra objetos de Firebase.
 *
 * Alcance: solo photoUrl de
 *   artifacts/comayagua-vip-pro-v4/public/data/stores
 *   artifacts/comayagua-vip-pro-v4/public/data/store_products
 * y solo si la URL es de Firebase y el objeto es
 *   artifacts/comayagua-vip-pro-v4/users/{uid}/store_logos/… o …/store_products/…
 * Las URL de r2.dev se saltan.
 *
 * Por defecto es dry-run: lista y prueba la descarga (admin SDK; si falla, la URL).
 * Así se ve cuándo la facturación de Firebase ya deja bajar los bytes.
 * --apply sube a honduraite-public, comprueba que la URL pública responda 200
 * con una imagen, y solo entonces cambia photoUrl en una transacción si el
 * campo sigue siendo la URL vieja.
 *
 * Credenciales por entorno. No van en el repo.
 *   FIREBASE_SERVICE_ACCOUNT_JSON        JSON de la cuenta de servicio
 *   o FIREBASE_SERVICE_ACCOUNT_FILE      ruta a ese JSON
 *   R2_ACCOUNT_ID                        solo hace falta con --apply
 *   R2_ACCESS_KEY_ID
 *   R2_SECRET_ACCESS_KEY
 *   R2_PUBLIC_BUCKET                     opcional, default honduraite-public
 *   R2_PUBLIC_URL                        opcional, default el host público del bucket
 *
 *   node scripts/migrate-menu-photos-to-r2.mjs
 *   node scripts/migrate-menu-photos-to-r2.mjs --apply
 *
 * Salida: 0 si todas las descargas salieron; 3 si alguna falló; 1 si falta configuración.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const APP_ID = 'comayagua-vip-pro-v4';
export const DEFAULT_PUBLIC_BUCKET = 'honduraite-public';
export const DEFAULT_PUBLIC_URL = 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev';
const MENU_PATH = new RegExp(`^artifacts/${APP_ID}/users/[^/]+/store_(logos|products)/[^/]+$`);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function classifyPhotoUrl(raw) {
    const url = String(raw || '').trim();
    if (!url) return { kind: 'empty' };
    if (/^r2:/i.test(url) || /\.r2\.dev\b/i.test(url) || /r2\.cloudflarestorage\.com/i.test(url)) {
        return { kind: 'r2' };
    }
    if (url.startsWith('gs://')) {
        const rest = url.slice('gs://'.length);
        const slash = rest.indexOf('/');
        if (slash < 1) return { kind: 'other' };
        return finishFirebase(rest.slice(0, slash), safeDecode(rest.slice(slash + 1)));
    }
    let parsed;
    try { parsed = new URL(url); } catch { return { kind: 'other' }; }
    const host = parsed.hostname.toLowerCase();
    const firebaseHost = host === 'firebasestorage.googleapis.com'
        || host.endsWith('.firebasestorage.app')
        || host === 'storage.googleapis.com';
    if (!firebaseHost) return { kind: 'other' };
    if (host === 'storage.googleapis.com') {
        const parts = parsed.pathname.replace(/^\/+/, '').split('/');
        const bucket = safeDecode(parts.shift() || '');
        return finishFirebase(bucket, safeDecode(parts.join('/')));
    }
    const match = parsed.pathname.match(/\/v0\/b\/([^/]+)\/o\/(.+)$/);
    if (!match) return { kind: 'firebase-unparsed' };
    return finishFirebase(safeDecode(match[1]), safeDecode(match[2]));
}

function finishFirebase(bucket, objectPath) {
    const key = String(objectPath || '').replace(/^\/+/, '');
    if (!bucket || !key || key.includes('..') || key.includes('\\') || !MENU_PATH.test(key)) {
        return { kind: 'out-of-scope', bucket, objectPath: key };
    }
    return { kind: 'firebase', bucket, objectPath: key };
}

function safeDecode(value) {
    try { return decodeURIComponent(String(value || '').replace(/\+/g, '%20')); } catch { return String(value || ''); }
}

export function publicObjectUrl(base, key) {
    const root = String(base || '').replace(/\/$/, '');
    const encoded = String(key || '').split('/').map((seg) => encodeURIComponent(seg)).join('/');
    return `${root}/${encoded}`;
}

export function sniffImage(buf) {
    if (!buf || buf.length < 3) return '';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
    const head = buf.toString('ascii', 0, 6);
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
        return 'image/webp';
    }
    return '';
}

export function isImageResponse(status, contentType, buf) {
    if (status !== 200) return false;
    const type = String(contentType || '').toLowerCase();
    if (type.startsWith('image/')) return true;
    return Boolean(sniffImage(buf));
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function hmac(key, data) {
    return crypto.createHmac('sha256', key).update(data).digest();
}

function rfc3986(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export async function putR2Object({ accountId, accessKeyId, secretAccessKey, bucket, key, body, contentType, fetchImpl = fetch }) {
    const now = new Date();
    const datetime = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const date = datetime.slice(0, 8);
    const host = `${accountId}.r2.cloudflarestorage.com`;
    const uri = `/${bucket}/${String(key).split('/').map(rfc3986).join('/')}`;
    const payloadHash = sha256(body);
    const headerMap = {
        host,
        'content-type': contentType,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': datetime,
    };
    const names = Object.keys(headerMap).sort();
    const canonicalHeaders = `${names.map((name) => `${name}:${headerMap[name]}`).join('\n')}\n`;
    const signedHeaders = names.join(';');
    const canonical = ['PUT', uri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${date}/auto/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', datetime, scope, sha256(canonical)].join('\n');
    let signing = hmac(`AWS4${secretAccessKey}`, date);
    signing = hmac(signing, 'auto');
    signing = hmac(signing, 's3');
    signing = hmac(signing, 'aws4_request');
    const signature = crypto.createHmac('sha256', signing).update(stringToSign).digest('hex');
    const res = await fetchImpl(`https://${host}${uri}`, {
        method: 'PUT',
        headers: {
            'content-type': contentType,
            'x-amz-content-sha256': payloadHash,
            'x-amz-date': datetime,
            authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
        },
        body,
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`R2 PUT ${res.status} ${text.slice(0, 160)}`);
    }
}

function loadServiceAccount() {
    const inline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (inline && inline.trim().startsWith('{')) return JSON.parse(inline);
    const file = process.env.FIREBASE_SERVICE_ACCOUNT_FILE || process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    return null;
}

function r2Config() {
    return {
        accountId: String(process.env.R2_ACCOUNT_ID || '').trim(),
        accessKeyId: String(process.env.R2_ACCESS_KEY_ID || '').trim(),
        secretAccessKey: String(process.env.R2_SECRET_ACCESS_KEY || '').trim(),
        bucket: String(process.env.R2_PUBLIC_BUCKET || DEFAULT_PUBLIC_BUCKET).trim(),
        publicUrl: String(process.env.R2_PUBLIC_URL || DEFAULT_PUBLIC_URL).trim(),
    };
}

function shortPath(objectPath) {
    const parts = String(objectPath || '').split('/');
    return parts.slice(-3).join('/');
}

async function downloadBytes(storage, item) {
    let adminError = '';
    try {
        const [buf] = await storage.bucket(item.bucket).file(item.objectPath).download();
        return { buf: Buffer.from(buf), via: 'admin' };
    } catch (e) {
        adminError = String(e?.code || e?.message || 'admin').replace(/https?:\/\/\S+/g, '[url]').slice(0, 140);
    }
    try {
        const res = await fetch(item.url);
        if (!res.ok) {
            return { error: `url ${res.status}`, via: 'url', adminError };
        }
        return { buf: Buffer.from(await res.arrayBuffer()), via: 'url' };
    } catch (e) {
        const detail = String(e?.message || e).replace(/https?:\/\/\S+/g, '[url]').slice(0, 140);
        return { error: detail || 'url', via: 'none', adminError };
    }
}

async function verifyPublic(url) {
    const res = await fetch(url);
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: isImageResponse(res.status, res.headers.get('content-type'), buf), status: res.status };
}

function emptyCounts() {
    return {
        scanned: 0,
        firebase: 0,
        skippedR2: 0,
        skippedEmpty: 0,
        skippedOther: 0,
        skippedOutOfScope: 0,
        downloadOk: 0,
        downloadFail: 0,
        downloadFail402: 0,
        uploaded: 0,
        verified: 0,
        verifyFail: 0,
        updated: 0,
        race: 0,
        uploadFail: 0,
    };
}

async function rewriteIfUnchanged(db, ref, oldUrl, nextUrl) {
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return 'missing';
        if (String(snap.get('photoUrl') || '') !== oldUrl) return 'race';
        tx.update(ref, { photoUrl: nextUrl });
        return 'updated';
    });
}

export async function migrateMenuPhotos({
    db,
    storage,
    apply = false,
    r2 = null,
    log = console.log,
    putObject = putR2Object,
    verify = verifyPublic,
}) {
    const counts = emptyCounts();
    const cols = ['stores', 'store_products'];
    const jobs = [];
    for (const col of cols) {
        const snap = await db.collection(`artifacts/${APP_ID}/public/data/${col}`).get();
        for (const doc of snap.docs) {
            counts.scanned += 1;
            const url = doc.get('photoUrl');
            const classified = classifyPhotoUrl(url);
            if (classified.kind === 'empty') { counts.skippedEmpty += 1; continue; }
            if (classified.kind === 'r2') { counts.skippedR2 += 1; continue; }
            if (classified.kind === 'out-of-scope' || classified.kind === 'firebase-unparsed') {
                counts.skippedOutOfScope += 1;
                log(`fuera de alcance ${col}/${doc.id}`);
                continue;
            }
            if (classified.kind !== 'firebase') { counts.skippedOther += 1; continue; }
            counts.firebase += 1;
            jobs.push({ col, id: doc.id, ref: doc.ref, url: String(url), ...classified });
        }
    }

    for (const job of jobs) {
        const label = `${job.col} ${shortPath(job.objectPath)}`;
        const got = await downloadBytes(storage, job);
        if (!got.buf || !got.buf.length) {
            counts.downloadFail += 1;
            if (String(got.error || '').includes('402')) counts.downloadFail402 += 1;
            log(`descarga FALLÓ ${label} via=${got.via} ${got.error || ''} ${got.adminError || ''}`.trim());
            continue;
        }
        counts.downloadOk += 1;
        const contentType = sniffImage(got.buf) || 'image/jpeg';
        log(`descarga ok ${label} ${got.buf.length}B ${contentType} via=${got.via}`);
        if (!apply) continue;

        const nextUrl = publicObjectUrl(r2.publicUrl, job.objectPath);
        try {
            await putObject({
                accountId: r2.accountId,
                accessKeyId: r2.accessKeyId,
                secretAccessKey: r2.secretAccessKey,
                bucket: r2.bucket,
                key: job.objectPath,
                body: got.buf,
                contentType,
            });
            counts.uploaded += 1;
        } catch (e) {
            counts.uploadFail += 1;
            log(`subida FALLÓ ${label} ${String(e?.message || e).slice(0, 180)}`);
            continue;
        }
        const check = await verify(nextUrl);
        if (!check.ok) {
            counts.verifyFail += 1;
            log(`verificación FALLÓ ${label} HTTP ${check.status} (photoUrl no se tocó)`);
            continue;
        }
        counts.verified += 1;
        const result = await rewriteIfUnchanged(db, job.ref, job.url, nextUrl);
        if (result === 'updated') counts.updated += 1;
        else counts.race += 1;
        log(result === 'updated' ? `actualizado ${label}` : `sin cambio ${label} (${result})`);
    }
    return counts;
}

async function main() {
    const apply = process.argv.includes('--apply') && !process.argv.includes('--dry-run');
    const account = loadServiceAccount();
    if (!account?.client_email || !account?.private_key) {
        console.error('Falta la cuenta de servicio. Exporta FIREBASE_SERVICE_ACCOUNT_JSON o FIREBASE_SERVICE_ACCOUNT_FILE. No se escribió nada.');
        process.exit(1);
    }
    const r2 = r2Config();
    if (apply && (!r2.accountId || !r2.accessKeyId || !r2.secretAccessKey)) {
        console.error('Para --apply hacen falta R2_ACCOUNT_ID, R2_ACCESS_KEY_ID y R2_SECRET_ACCESS_KEY. No se escribió nada.');
        process.exit(1);
    }
    const req = createRequire(path.join(ROOT, 'functions', 'package.json'));
    const admin = req('firebase-admin');
    if (!admin.apps.length) {
        admin.initializeApp({
            credential: admin.credential.cert(account),
            projectId: account.project_id || 'comedor-86278',
            storageBucket: `${account.project_id || 'comedor-86278'}.firebasestorage.app`,
        });
    }
    console.log(apply ? 'MODO apply: copia a R2 y reescribe photoUrl si no cambió' : 'MODO dry-run: solo prueba descargas. Nada se sube ni se reescribe.');
    const counts = await migrateMenuPhotos({
        db: admin.firestore(),
        storage: admin.storage(),
        apply,
        r2,
    });
    console.log(`RESUMEN ${JSON.stringify(counts)}`);
    if (counts.downloadFail > 0) process.exit(3);
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
    main().catch((e) => {
        console.error(String(e?.message || e).replace(/https?:\/\/\S+/g, '[url]'));
        process.exit(1);
    });
}
