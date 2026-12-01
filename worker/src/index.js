import { createHandler } from './handler.js';
import { verifyFirebaseIdToken } from './firebase-token.js';
import { createRoleLookup } from './firestore.js';
import { createR2 } from './r2.js';
import { DEFAULT_ORIGINS } from './origins.js';
import { DEFAULT_APP_ID } from './permissions.js';

export function configFromEnv(env) {
    return {
        appId: String(env.APP_ID || DEFAULT_APP_ID).trim() || DEFAULT_APP_ID,
        projectId: String(env.FIREBASE_PROJECT_ID || 'comedor-86278').trim(),
        bucket: String(env.R2_BUCKET || '').trim(),
        publicBucket: String(env.R2_PUBLIC_BUCKET || '').trim(),
        publicUrl: String(env.R2_PUBLIC_URL || '').trim().replace(/\/$/, ''),
        uploadExpires: 900,
        readExpires: 900,
        origins: DEFAULT_ORIGINS,
        accountId: String(env.R2_ACCOUNT_ID || '').trim(),
        accessKeyId: String(env.R2_ACCESS_KEY_ID || '').trim(),
        secretAccessKey: String(env.R2_SECRET_ACCESS_KEY || '').trim(),
        serviceAccountJson: env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
    };
}

function missingConfig(config) {
    if (!config.accountId || !config.accessKeyId || !config.secretAccessKey) return true;
    if (!config.bucket || !config.publicBucket || !config.publicUrl) return true;
    if (!config.serviceAccountJson) return true;
    return false;
}

export function createRuntime(env) {
    const config = configFromEnv(env);
    if (missingConfig(config)) {
        return async () => new Response(JSON.stringify({
            error: 'config',
            message: 'Falta configuración del servicio.',
        }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
    }
    const r2 = createR2({
        accountId: config.accountId,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
    });
    const roles = createRoleLookup({
        projectId: config.projectId,
        appId: config.appId,
        serviceAccountJson: config.serviceAccountJson,
    });
    return createHandler({
        config,
        verifyIdToken: (token) => verifyFirebaseIdToken(token, { projectId: config.projectId }),
        getRoleDoc: (uid) => roles.getRoleDoc(uid),
        presignUpload: (opts) => r2.presignUpload(opts),
        presignRead: (opts) => r2.presignRead(opts),
        deleteObject: (opts) => r2.deleteObject(opts),
    });
}

export default {
    async fetch(request, env) {
        try {
            const handler = createRuntime(env);
            return await handler(request);
        } catch (_) {
            return new Response(JSON.stringify({
                error: 'internal',
                message: 'No se pudo preparar el archivo.',
            }), {
                status: 500,
                headers: { 'Content-Type': 'application/json; charset=utf-8' },
            });
        }
    },
};
