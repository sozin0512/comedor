import { fail } from './trip-logic.js';

const STATUSES = new Set(['pending', 'approved', 'rejected', 'suspended']);

function parsePayload(row) {
    if (!row?.payload) return null;
    try {
        const data = JSON.parse(row.payload);
        data.uid = row.uid || data.uid;
        data.approvalStatus = row.approval_status || data.approvalStatus;
        data.reviewerUid = row.reviewer_uid || '';
        data.reviewerNote = row.reviewer_note || '';
        data.reviewedAt = row.reviewed_at || 0;
        return data;
    } catch (_) {
        return null;
    }
}

function clip(value, max) {
    const text = String(value || '');
    return text.length > max ? text.slice(0, max) : text;
}

/** El usuario manda URLs, no la foto en base64. */
export function sanitizeVerificationInput(input, uid) {
    const src = input && typeof input === 'object' ? input : {};
    const dropData = (value) => {
        const text = typeof value === 'string' ? value : '';
        if (!text || text.startsWith('data:')) return '';
        return clip(text, 2000);
    };
    const photos = {};
    for (const key of [
        'photo', 'verificationPhoto', 'identityFrontPhoto', 'identityBackPhoto', 'birthCertificatePhoto',
    ]) {
        photos[key] = dropData(src[key]);
    }
    const record = {
        uid,
        name: clip(src.name, 120),
        phone: clip(src.phone, 32),
        email: clip(src.email, 160),
        role: clip(src.role || 'client', 32),
        approvalStatus: STATUSES.has(src.approvalStatus) ? src.approvalStatus : 'pending',
        identity: clip(src.identity, 64),
        ...photos,
        vehicleType: clip(src.vehicleType, 32),
        vehicle: src.vehicle && typeof src.vehicle === 'object' ? src.vehicle : null,
        vehiclePhotos: src.vehiclePhotos && typeof src.vehiclePhotos === 'object' ? src.vehiclePhotos : null,
        cascoPhotos: src.cascoPhotos && typeof src.cascoPhotos === 'object' ? src.cascoPhotos : null,
        passengerCascoPhotos: src.passengerCascoPhotos && typeof src.passengerCascoPhotos === 'object' ? src.passengerCascoPhotos : null,
        documentsPhotos: src.documentsPhotos && typeof src.documentsPhotos === 'object' ? src.documentsPhotos : null,
        identityVerificationSubmitted: !!src.identityVerificationSubmitted,
        birthDate: clip(src.birthDate, 32),
        verified: src.verified === true,
        allowSwitchToDriver: !!src.allowSwitchToDriver,
    };
    const size = JSON.stringify(record).length;
    if (size > 100_000) throw fail(413, 'payload-too-large', 'La verificación es demasiado grande.');
    return record;
}

export function createVerificationStore(d1, opts = {}) {
    const now = () => (opts.now ? opts.now() : Date.now());

    async function write(record, extra = {}) {
        const ts = now();
        const prev = await d1.prepare('SELECT created_at FROM verifications WHERE uid = ?').bind(record.uid).first();
        const created = prev?.created_at || ts;
        await d1.prepare(
            `INSERT INTO verifications (
                uid, name, phone, email, role, approval_status, payload,
                reviewer_uid, reviewer_note, reviewed_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(uid) DO UPDATE SET
                name = excluded.name,
                phone = excluded.phone,
                email = excluded.email,
                role = excluded.role,
                approval_status = excluded.approval_status,
                payload = excluded.payload,
                reviewer_uid = excluded.reviewer_uid,
                reviewer_note = excluded.reviewer_note,
                reviewed_at = excluded.reviewed_at,
                updated_at = excluded.updated_at`
        ).bind(
            record.uid,
            record.name,
            record.phone,
            record.email,
            record.role,
            record.approvalStatus,
            JSON.stringify(record),
            extra.reviewerUid || '',
            extra.reviewerNote || '',
            extra.reviewedAt || 0,
            created,
            ts
        ).run();
        return { ...record, reviewerUid: extra.reviewerUid || '', reviewerNote: extra.reviewerNote || '', updatedAt: ts };
    }

    return {
        async submit(actor, input) {
            const record = sanitizeVerificationInput(input, actor.uid);
            const prev = await this.get(actor.uid);
            if (!actor.staff && record.approvalStatus !== 'pending') {
                record.approvalStatus = prev?.approvalStatus && prev.approvalStatus !== 'pending'
                    ? 'pending'
                    : 'pending';
            }
            if (!actor.staff) record.approvalStatus = 'pending';
            record.verified = false;
            return write(record);
        },

        async get(uid) {
            const row = await d1.prepare(
                'SELECT uid, approval_status, payload, reviewer_uid, reviewer_note, reviewed_at FROM verifications WHERE uid = ?'
            ).bind(String(uid || '')).first();
            return parsePayload(row);
        },

        async list(bucket) {
            const sql = bucket === 'all'
                ? 'SELECT uid, approval_status, payload, reviewer_uid, reviewer_note, reviewed_at FROM verifications ORDER BY updated_at DESC LIMIT 200'
                : bucket === 'open'
                    ? `SELECT uid, approval_status, payload, reviewer_uid, reviewer_note, reviewed_at
                       FROM verifications WHERE approval_status IN ('pending', 'rejected')
                       ORDER BY updated_at DESC LIMIT 200`
                    : `SELECT uid, approval_status, payload, reviewer_uid, reviewer_note, reviewed_at
                       FROM verifications WHERE approval_status = 'pending'
                       ORDER BY updated_at DESC LIMIT 200`;
            const res = await d1.prepare(sql).bind().all();
            return (res?.results || []).map(parsePayload).filter(Boolean);
        },

        async decide(actor, uid, status, note) {
            if (!actor.staff) throw fail(403, 'permission-denied', 'Solo supervisión puede aprobar o rechazar.');
            if (status !== 'approved' && status !== 'rejected') {
                throw fail(400, 'invalid-argument', 'El estado tiene que ser approved o rejected.');
            }
            const prev = await this.get(uid);
            if (!prev) throw fail(404, 'not-found', 'Esa verificación no está en D1.');
            const ts = now();
            const next = {
                ...prev,
                approvalStatus: status,
                verified: status === 'approved',
            };
            return write(next, {
                reviewerUid: actor.uid,
                reviewerNote: clip(note, 500),
                reviewedAt: ts,
            });
        },
    };
}
