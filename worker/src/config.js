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
