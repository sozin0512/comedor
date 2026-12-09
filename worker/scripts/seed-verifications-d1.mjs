/**
 * Copia verificaciones (approvalStatus) de Firestore a SQL de D1.
 * Correrlo cuando la cuota responde, cerca de las 02:00 hora de Honduras.
 *
 *   GOOGLE_TOKEN=$(gcloud auth application-default print-access-token) \
 *     node worker/scripts/seed-verifications-d1.mjs > /tmp/verifications-seed.sql
 *   npx wrangler d1 execute honduraite-push --remote --file=/tmp/verifications-seed.sql
 *
 * No borra Firestore. La fila de staff de Josué ya va en 003_verifications.sql.
 */
import { createFirestoreRest } from '../src/firestore-rest.js';

const projectId = 'comedor-86278';
const appId = 'comayagua-vip-pro-v4';
const token = process.env.GOOGLE_TOKEN || '';
if (!token) {
    console.error('Falta GOOGLE_TOKEN. Es un access token de Google con permiso de leer Firestore.');
    process.exit(1);
}

const fs = createFirestoreRest({ projectId, getToken: async () => token });
const pub = `artifacts/${appId}/public/data`;

function q(value) {
    if (value == null) return "''";
    return `'${String(value).replace(/'/g, "''")}'`;
}

function roleQuery(role) {
    return {
        from: [{ collectionId: 'users' }],
        where: { fieldFilter: { field: { fieldPath: 'role' }, op: 'EQUAL', value: { stringValue: role } } },
        limit: 500,
    };
}

const groups = await Promise.all(['driver', 'client', 'merchant', 'business'].map((role) => (
    fs.runQuery(pub, roleQuery(role)).catch(() => [])
)));

const KEEP = ['pending', 'approved', 'rejected', 'suspended'];
const lines = [
    '-- Semilla de verifications. Generada cuando Firestore respondía.',
    'BEGIN TRANSACTION;',
];
let n = 0;
const now = Date.now();
for (const rows of groups) {
    for (const row of rows) {
        const data = row.data || {};
        const status = String(data.approvalStatus || '');
        if (!KEEP.includes(status)) continue;
        const payload = {
            uid: row.id,
            name: data.name || '',
            phone: data.phone || '',
            email: data.email || '',
            role: data.role || '',
            approvalStatus: status,
            identity: data.identity || '',
            photo: data.photo || '',
            verificationPhoto: data.verificationPhoto || '',
            identityFrontPhoto: data.identityFrontPhoto || '',
            identityBackPhoto: data.identityBackPhoto || '',
            birthCertificatePhoto: data.birthCertificatePhoto || '',
            vehicleType: data.vehicleType || '',
            vehicle: data.vehicle || null,
            vehiclePhotos: data.vehiclePhotos || null,
            documentsPhotos: data.documentsPhotos || null,
            cascoPhotos: data.cascoPhotos || null,
            identityVerificationSubmitted: !!data.identityVerificationSubmitted,
            birthDate: data.birthDate || '',
            verified: data.verified === true,
        };
        lines.push(
            `INSERT INTO verifications (uid, name, phone, email, role, approval_status, payload, reviewer_uid, reviewer_note, reviewed_at, created_at, updated_at) VALUES (${q(row.id)}, ${q(payload.name)}, ${q(payload.phone)}, ${q(payload.email)}, ${q(payload.role)}, ${q(status)}, ${q(JSON.stringify(payload))}, '', '', 0, ${now}, ${now}) ON CONFLICT(uid) DO UPDATE SET name=excluded.name, phone=excluded.phone, email=excluded.email, role=excluded.role, approval_status=excluded.approval_status, payload=excluded.payload, updated_at=excluded.updated_at;`
        );
        n += 1;
    }
}
lines.push('COMMIT;');
lines.push(`-- ${n} verificaciones`);
process.stdout.write(`${lines.join('\n')}\n`);
