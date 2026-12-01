'use strict';

const http = require('node:http');
const { loadConfig } = require('./config');
const { createHandler } = require('./server');
const { createR2 } = require('./r2');

function initAdmin(config) {
    const admin = require('firebase-admin');
    if (admin.apps && admin.apps.length) return admin;
    if (config.hasCert) {
        admin.initializeApp({
            credential: admin.credential.cert({
                projectId: config.firebaseProjectId,
                clientEmail: config.firebaseClientEmail,
                privateKey: config.firebasePrivateKey,
            }),
        });
    } else {
        admin.initializeApp({
            credential: admin.credential.applicationDefault(),
            projectId: config.firebaseProjectId || undefined,
        });
    }
    return admin;
}

function main() {
    const config = loadConfig();
    if (!config.separatePublicBucket) {
        console.warn('AVISO: R2_PUBLIC_BUCKET no está definido o es el mismo que R2_BUCKET. No actives acceso público en un bucket que también guarda cédulas, selfies o depósitos. Usa dos buckets.');
    }
    const admin = initAdmin(config);
    const r2 = createR2({
        accountId: config.accountId,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
    });
    const handler = createHandler({
        config,
        verifyIdToken: (token) => admin.auth().verifyIdToken(token),
        getRoleDoc: async (uid) => {
            const snap = await admin.firestore().doc(`artifacts/${config.appId}/roles/${uid}`).get();
            if (!snap.exists) return null;
            return snap.data() || {};
        },
        presignUpload: (opts) => r2.presignUpload(opts),
        presignRead: (opts) => r2.presignRead(opts),
        deleteObject: (opts) => r2.deleteObject(opts),
    });
    const server = http.createServer((req, res) => {
        handler(req, res).catch(() => {
            if (!res.headersSent) {
                res.statusCode = 500;
                res.end('{"error":"internal","message":"No se pudo preparar el archivo."}');
            }
        });
    });
    server.listen(config.port, '0.0.0.0', () => {
        console.log(`honduraite-storage escuchando en :${config.port}`);
    });
    const shutdown = () => server.close(() => process.exit(0));
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

if (require.main === module) main();

module.exports = { main };
