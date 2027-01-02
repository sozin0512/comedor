/**
 * Login con correo o teléfono y recuperación de contraseña.
 * El teléfono se resuelve primero en el Worker (D1). Firestore y la Cloud Function
 * quedan de respaldo: sin sesión las reglas no dejan leer el índice, y en Spark
 * las Functions responden 503.
 */
import { doc, getDoc, setDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
import { sendPasswordResetEmail, getAuth } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import { normalizeHondurasPhone } from './phone-utils.js';
import {
    isEmailLike,
    resolvePhoneEmailViaWorker,
    syncPhoneIndexToWorker,
    phoneLookupError,
    classifyPasswordResetError,
    resetRateLimitedMessage,
    suggestEmailCorrection,
} from './auth-recovery.mjs?v=2026.10.26.181';

export { isEmailLike, suggestEmailCorrection };

export function maskEmail(email) {
    const mail = String(email || '').trim();
    const [user, domain] = mail.split('@');
    if (!user || !domain) return mail;
    const visible = user.length <= 2 ? user[0] || '*' : `${user.slice(0, 2)}***`;
    return `${visible}@${domain}`;
}

async function currentIdToken() {
    try {
        const user = getAuth()?.currentUser;
        if (!user?.getIdToken) return '';
        return await user.getIdToken();
    } catch (_) {
        return '';
    }
}

export async function syncAuthPhoneIndex(db, appId, phone, email, uid) {
    const phoneKey = normalizeHondurasPhone(phone);
    const mail = String(email || '').trim().toLowerCase();
    if (!phoneKey || !mail || !uid) return;

    syncPhoneIndexToWorker(phoneKey, { getIdToken: currentIdToken }).catch(() => {});

    if (!db || !appId) return;
    await setDoc(
        doc(db, 'artifacts', appId, 'public', 'data', 'auth_phone_index', phoneKey),
        { email: mail, uid, updatedAt: serverTimestamp() },
        { merge: true }
    );
}

async function resolvePhoneEmail(db, appId, identifier, serverResolve) {
    const phoneKey = normalizeHondurasPhone(identifier);
    if (!phoneKey) return { email: null, status: 'invalid' };

    const worker = await resolvePhoneEmailViaWorker(phoneKey);
    if (worker.status === 'found') return { email: worker.email, status: 'found' };
    if (worker.status === 'rate_limited') return { email: null, status: 'rate_limited' };

    if (worker.status === 'not_found') {
        return { email: null, status: 'not_found' };
    }

    try {
        const snap = await getDoc(
            doc(db, 'artifacts', appId, 'public', 'data', 'auth_phone_index', phoneKey)
        );
        if (snap.exists() && snap.data()?.email) {
            return { email: String(snap.data().email).trim().toLowerCase(), status: 'found' };
        }
    } catch (e) {
        console.warn('resolveLoginEmail:', e);
    }

    if (typeof serverResolve === 'function') {
        try {
            const email = await serverResolve(identifier);
            if (email) return { email: String(email).trim().toLowerCase(), status: 'found' };
            if (worker.status === 'unavailable') return { email: null, status: 'unavailable' };
            return { email: null, status: 'not_found' };
        } catch (e) {
            console.warn('resolvePhoneLoginEmail fallback:', e?.code || e?.message || e);
            return { email: null, status: 'unavailable' };
        }
    }

    return { email: null, status: worker.status === 'unavailable' ? 'unavailable' : 'not_found' };
}

export async function resolveLoginEmail(db, appId, identifier, serverResolve = null) {
    const raw = String(identifier || '').trim();
    if (!raw) return null;

    if (isEmailLike(raw)) return raw.toLowerCase();

    const result = await resolvePhoneEmail(db, appId, raw, serverResolve);
    if (result.status === 'found') return result.email;
    if (result.status === 'rate_limited') throw phoneLookupError('rate_limited');
    if (result.status === 'unavailable') throw phoneLookupError('unavailable');
    return null;
}

export function authErrorMessage(err, context = 'login') {
    const classified = classifyPasswordResetError(err);
    if (classified && (context === 'reset' || classified.kind.startsWith('phone-'))) {
        return classified.text;
    }
    const code = err?.code || '';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        return context === 'reset'
            ? 'No encontramos una cuenta con esos datos.'
            : 'Correo/teléfono o contraseña incorrectos.';
    }
    if (code === 'auth/invalid-email') return 'Correo electrónico no válido.';
    if (code === 'auth/email-already-in-use') return 'Este correo ya está registrado.';
    if (code === 'auth/weak-password') return 'La contraseña debe tener al menos 6 caracteres.';
    if (code === 'auth/too-many-requests') {
        return context === 'reset'
            ? resetRateLimitedMessage()
            : 'Demasiados intentos. Espera un momento e intenta de nuevo.';
    }
    if (code === 'auth/network-request-failed') return 'Sin conexión. Revisa tu internet.';
    if (code === 'auth/api-key-expired' || /api-key-expired|api key expired/i.test(String(err?.message || ''))) {
        return 'Esta versión de HonduRaite está desactualizada. Actualiza la app e intenta de nuevo.';
    }
    return err?.message || 'Error de autenticación.';
}

export async function sendPasswordResetForIdentifier(auth, db, appId, identifier, serverResolve = null, opts = {}) {
    const raw = String(identifier || '').trim();
    if (isEmailLike(raw) && !opts.ignoreTypo) {
        const suggestion = suggestEmailCorrection(raw);
        if (suggestion) {
            const err = new Error('EMAIL_TYPO');
            err.typed = raw;
            err.suggestion = suggestion;
            throw err;
        }
    }

    let email = null;
    if (isEmailLike(raw)) {
        email = raw.toLowerCase();
    } else {
        email = await resolveLoginEmail(db, appId, raw, serverResolve);
    }
    if (!email) {
        throw new Error('PHONE_NOT_FOUND');
    }
    await sendPasswordResetEmail(auth, email);
    return email;
}
