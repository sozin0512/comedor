/**
 * Staff sin Firestore.
 * 1. Josué por uid o correo (aunque la fila de D1 aún no esté).
 * 2. Fila staff_allow.
 * 3. Claim role del ID token (lo pone Cloud Functions, no el perfil).
 */

export const JOSUE_UID = 'GOsIqh5xgoSsx8lRC0ZXxLYVUEm2';
export const JOSUE_EMAIL = 'josuesoza0513@gmail.com';

const STAFF_ROLES = new Set(['admin', 'supervisor']);

function emailOf(value) {
    return String(value || '').trim().toLowerCase();
}

export async function resolveVerificationStaff(db, actor) {
    const uid = String(actor?.uid || '');
    const email = emailOf(actor?.email);
    if (!uid) return { staff: false, role: null, source: 'none' };
    if (uid === JOSUE_UID || email === JOSUE_EMAIL) {
        return { staff: true, role: 'admin', source: uid === JOSUE_UID ? 'josue-uid' : 'josue-email' };
    }
    if (db) {
        const row = await db.prepare(
            'SELECT role FROM staff_allow WHERE uid = ? OR lower(email) = ? LIMIT 1'
        ).bind(uid, email).first();
        const role = String(row?.role || '');
        if (STAFF_ROLES.has(role)) return { staff: true, role, source: 'staff-allow' };
    }
    const claim = String(actor?.role || '');
    if (STAFF_ROLES.has(claim)) return { staff: true, role: claim, source: 'token-claim' };
    return { staff: false, role: null, source: 'none' };
}
