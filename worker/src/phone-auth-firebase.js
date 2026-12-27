import { normalizeEmail, normalizePhoneKey, phoneVariants } from './phone-normalize.js';

function lookupFailed(status) {
    const err = new Error(`firebase lookup ${status}`);
    err.status = status;
    err.incomplete = true;
    return err;
}

/**
 * Respaldo con la cuenta de servicio: Firestore (índice y perfiles) y Auth.
 * Si Firestore responde 429 u otro error, se marca incomplete y se sigue con Auth.
 */
export function createFirebasePhoneLookup({
    projectId,
    appId,
    getToken,
    fs,
    fetchImpl = fetch,
} = {}) {
    async function authLookup(body) {
        if (!getToken || !projectId) return { user: null, incomplete: true };
        try {
            const token = await getToken();
            const res = await fetchImpl(
                `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:lookup`,
                {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                }
            );
            if (res.status === 400 || res.status === 404) return { user: null, incomplete: false };
            if (!res.ok) return { user: null, incomplete: true, status: res.status };
            const json = await res.json();
            const user = Array.isArray(json.users) ? json.users[0] : null;
            return { user: user || null, incomplete: false };
        } catch (_) {
            return { user: null, incomplete: true };
        }
    }

    async function emailFromUid(uid) {
        if (!uid) return '';
        const looked = await authLookup({ localId: [uid] });
        return {
            email: normalizeEmail(looked.user?.email),
            incomplete: looked.incomplete,
        };
    }

    async function resolve(phoneKey) {
        let incomplete = false;
        let uid = '';
        let email = '';

        if (fs) {
            try {
                const snap = await fs.getDoc(`artifacts/${appId}/public/data/auth_phone_index/${phoneKey}`);
                if (snap?.data) {
                    email = normalizeEmail(snap.data.email);
                    uid = String(snap.data.uid || '');
                }
            } catch (_) {
                incomplete = true;
            }

            if (!email) {
                try {
                    const variants = phoneVariants(phoneKey).slice(0, 10);
                    const rows = await fs.runQuery(`artifacts/${appId}/public/data`, {
                        from: [{ collectionId: 'users' }],
                        where: {
                            fieldFilter: {
                                field: { fieldPath: 'phone' },
                                op: 'IN',
                                value: { arrayValue: { values: variants.map((v) => ({ stringValue: v })) } },
                            },
                        },
                        limit: 3,
                    });
                    const uids = [...new Set((rows || []).map((r) => r.id).filter(Boolean))];
                    if (uids.length === 1) {
                        uid = uids[0];
                        email = normalizeEmail(rows[0]?.data?.email);
                    }
                } catch (_) {
                    incomplete = true;
                }
            }
        } else {
            incomplete = true;
        }

        if (!email && uid) {
            const fromUid = await emailFromUid(uid);
            if (fromUid.email) email = fromUid.email;
            if (fromUid.incomplete) incomplete = true;
        }

        if (!email) {
            const byPhone = await authLookup({ phoneNumber: [`+${phoneKey}`] });
            if (byPhone.user) {
                email = normalizeEmail(byPhone.user.email);
                uid = uid || String(byPhone.user.localId || '');
            }
            if (byPhone.incomplete) incomplete = true;
        }

        if (email) return { found: true, email, uid, incomplete: false, source: 'firebase' };
        return { found: false, email: '', uid: '', incomplete, source: 'firebase' };
    }

    async function profilePhoneKey(uid) {
        if (!fs || !uid) return { phoneKey: '', incomplete: !fs };
        try {
            const snap = await fs.getDoc(`artifacts/${appId}/public/data/users/${uid}`);
            return { phoneKey: normalizePhoneKey(snap?.data?.phone), incomplete: false };
        } catch (_) {
            return { phoneKey: '', incomplete: true };
        }
    }

    async function authPhoneKey(uid) {
        const looked = await authLookup({ localId: [uid] });
        return {
            phoneKey: normalizePhoneKey(looked.user?.phoneNumber),
            email: normalizeEmail(looked.user?.email),
            incomplete: looked.incomplete,
        };
    }

    return { resolve, profilePhoneKey, authPhoneKey, emailFromUid, authLookup };
}

export { lookupFailed };
