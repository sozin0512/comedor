/**
 * Verificaciones en D1. Firestore sigue como copia si responde.
 * El panel lee el Worker. El propio usuario lee su approvalStatus aquí
 * y, si no hay fila, se queda con Firestore.
 */

const WATCH_MS = 20000;

export function verificationSnapshot(profile) {
    const src = profile && typeof profile === 'object' ? profile : {};
    const url = (value) => {
        const text = typeof value === 'string' ? value : '';
        if (!text || text.startsWith('data:')) return '';
        return text.slice(0, 2000);
    };
    return {
        uid: src.uid || '',
        name: src.name || '',
        phone: src.phone || '',
        email: src.email || '',
        role: src.role || 'client',
        approvalStatus: src.approvalStatus || 'pending',
        identity: src.identity || '',
        photo: url(src.photo),
        verificationPhoto: url(src.verificationPhoto),
        identityFrontPhoto: url(src.identityFrontPhoto),
        identityBackPhoto: url(src.identityBackPhoto),
        birthCertificatePhoto: url(src.birthCertificatePhoto),
        vehicleType: src.vehicleType || '',
        vehicle: src.vehicle || null,
        vehiclePhotos: src.vehiclePhotos || null,
        cascoPhotos: src.cascoPhotos || null,
        passengerCascoPhotos: src.passengerCascoPhotos || null,
        documentsPhotos: src.documentsPhotos || null,
        identityVerificationSubmitted: !!src.identityVerificationSubmitted,
        birthDate: src.birthDate || '',
        verified: src.verified === true,
        allowSwitchToDriver: !!src.allowSwitchToDriver,
    };
}

export function createVerificationCloud({ config, getToken, fetchImpl } = {}) {
    function cfg() {
        return (typeof config === 'function' ? config() : config) || {};
    }
    function base() {
        return String(cfg().storageServiceUrl || '').trim().replace(/\/$/, '');
    }
    function enabled() {
        return !!base() && cfg().verificationBackend !== 'firestore';
    }

    async function request(path, { method = 'GET', body } = {}) {
        const token = await getToken();
        const fetcher = fetchImpl || fetch;
        const res = await fetcher(`${base()}${path}`, {
            method,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: body == null ? undefined : JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.message || 'No se pudo leer la verificación.');
            err.code = data.error || String(res.status);
            err.status = res.status;
            throw err;
        }
        return data;
    }

    return {
        enabled,
        publish(profile) {
            if (!enabled()) return Promise.resolve(null);
            return request('/v1/verifications', {
                method: 'POST',
                body: { record: verificationSnapshot(profile) },
            }).then((data) => data.record);
        },
        mine() {
            return request('/v1/verifications/me').then((data) => data.record);
        },
        list(bucket = 'open') {
            return request(`/v1/verifications?bucket=${encodeURIComponent(bucket)}`).then((data) => data.records || []);
        },
        review(uid, status, note = '') {
            return request(`/v1/verifications/${encodeURIComponent(uid)}/decision`, {
                method: 'POST',
                body: { status, note },
            }).then((data) => data.record);
        },
        watchMine(onRecord) {
            let timer = null;
            let closed = false;
            const tick = async () => {
                if (closed) return;
                try {
                    const record = await request('/v1/verifications/me').then((data) => data.record);
                    if (!closed && record) onRecord(record);
                    if (record && record.approvalStatus && record.approvalStatus !== 'pending') {
                        closed = true;
                        if (timer) clearInterval(timer);
                    }
                } catch (err) {
                    if (err.status === 404) return;
                }
            };
            tick();
            timer = setInterval(tick, WATCH_MS);
            return () => {
                closed = true;
                if (timer) clearInterval(timer);
            };
        },
    };
}
