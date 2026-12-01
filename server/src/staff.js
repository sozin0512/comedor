'use strict';

/**
 * Quién es staff para LEER documentos privados (cédula, selfie, depósitos, audios).
 *
 * storage.rules hoy define isStaff() como isAdmin(): el correo
 * josuesoza0513@gmail.com o el UID GOsIqh5xgoSsx8lRC0ZXxLYVUEm2. El comentario
 * de esas reglas dice que más adelante el rol debe salir de Firestore.
 *
 * La app y firestore.rules ya no usan el `role` del perfil (el usuario lo puede
 * editar). El servidor de funciones (functions/roles.js) resuelve así, y este
 * servicio usa el mismo orden:
 *   1. Correo de Auth del admin supremo (josuesoza0513@gmail.com) → admin.
 *      No lo baja un doc de roles. Igual que resolveTrustedRole.
 *   2. UID de respaldo de storage.rules (GOsIqh5xgoSsx8lRC0ZXxLYVUEm2) → admin.
 *   3. artifacts/{appId}/roles/{uid} si el documento existe: ese role manda,
 *      aunque el token siga diciendo supervisor (una degradación aplica ya).
 *      staff solo si role es admin o supervisor.
 *   4. Custom claim `role` del ID token (verifyIdToken). admin o supervisor.
 *   5. Correo de Auth conocido, si no hay doc de roles:
 *        sozajob146@gmail.com          (functions/roles.js DEFAULT_KNOWN_STAFF_EMAILS)
 *        soportehonduraite01@gmail.com (firestore.rules isSupervisor)
 *      → supervisor, no admin.
 *
 * No se lee profile.role ni staffGrantedBy.
 *
 * "Admin" (escrituras de settings, public y APK) es solo el paso 1, 2 o un role
 * de confianza exactamente 'admin'. Un supervisor no sube el APK ni logos de la app.
 * Un supervisor sí puede leer documentos privados: el panel de staff ya los ve
 * y firestore.rules isStaff() incluye supervisores. storage.rules, en cambio,
 * solo deja leer esas carpetas al admin supremo; la diferencia está documentada
 * en el README.
 */

const ADMIN_EMAIL = 'josuesoza0513@gmail.com';
const STORAGE_RULES_ADMIN_UID = 'GOsIqh5xgoSsx8lRC0ZXxLYVUEm2';
const KNOWN_STAFF_EMAILS = new Set([
    'josuesoza0513@gmail.com',
    'sozajob146@gmail.com',
    'soportehonduraite01@gmail.com',
]);
const STAFF_ROLES = new Set(['admin', 'supervisor']);

function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
}

/**
 * @param {{ uid?: string, email?: string, role?: string } | null} decoded
 *        claims de verifyIdToken (role es el custom claim, si existe)
 * @param {(uid: string) => Promise<{ role?: string } | null | undefined>} getRoleDoc
 *        null = no hay documento. undefined no se usa. Si lanza, se sigue con el token.
 * @returns {Promise<{ staff: boolean, admin: boolean, role: string | null, source: string }>}
 */
async function resolveAccess(decoded, getRoleDoc) {
    const uid = String(decoded?.uid || '');
    const email = normalizeEmail(decoded?.email);
    if (!uid) return { staff: false, admin: false, role: null, source: 'none' };

    if (email === ADMIN_EMAIL || uid === STORAGE_RULES_ADMIN_UID) {
        return {
            staff: true,
            admin: true,
            role: 'admin',
            source: email === ADMIN_EMAIL ? 'admin-email' : 'storage-rules-uid',
        };
    }

    let doc;
    let docLookupFailed = false;
    try {
        doc = typeof getRoleDoc === 'function' ? await getRoleDoc(uid) : null;
    } catch (_) {
        docLookupFailed = true;
        doc = null;
    }
    if (doc && !docLookupFailed) {
        const role = String(doc.role || '');
        const staff = STAFF_ROLES.has(role);
        return {
            staff,
            admin: role === 'admin',
            role: role || null,
            source: 'roles-doc',
        };
    }

    const tokenRole = String(decoded?.role || '');
    if (STAFF_ROLES.has(tokenRole)) {
        return {
            staff: true,
            admin: tokenRole === 'admin',
            role: tokenRole,
            source: 'token-claim',
        };
    }

    if (email && KNOWN_STAFF_EMAILS.has(email)) {
        return { staff: true, admin: false, role: 'supervisor', source: 'known-email' };
    }

    return { staff: false, admin: false, role: tokenRole || null, source: 'none' };
}

function actorFrom(decoded, access) {
    if (!decoded?.uid) {
        return { signedIn: false, uid: null, email: '', staff: false, admin: false };
    }
    return {
        signedIn: true,
        uid: String(decoded.uid),
        email: normalizeEmail(decoded.email),
        staff: access?.staff === true,
        admin: access?.admin === true,
    };
}

module.exports = {
    ADMIN_EMAIL,
    STORAGE_RULES_ADMIN_UID,
    KNOWN_STAFF_EMAILS,
    resolveAccess,
    actorFrom,
};
