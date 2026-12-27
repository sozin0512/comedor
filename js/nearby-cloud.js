/** Lista de conductores en línea desde el Worker (D1). */

export function createNearbyCloud({ config, getToken, fetchImpl } = {}) {
    function base() {
        const cfg = (typeof config === 'function' ? config() : config) || {};
        return String(cfg.storageServiceUrl || '').trim().replace(/\/$/, '');
    }
    return {
        enabled() { return !!base(); },
        async list() {
            const token = await getToken();
            const fetcher = fetchImpl || fetch;
            const res = await fetcher(`${base()}/v1/drivers/nearby`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                const err = new Error(data.message || 'No se pudieron leer los conductores.');
                err.status = res.status;
                throw err;
            }
            return data.drivers || [];
        },
        async update(payload) {
            const token = await getToken();
            const fetcher = fetchImpl || fetch;
            const res = await fetcher(`${base()}/v1/push/status`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(payload || {}),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                const err = new Error(data.message || 'No se pudo publicar la ubicación.');
                err.status = res.status;
                throw err;
            }
            return data;
        },
    };
}

export function mergeDriverLocations(baseSnap, drivers) {
    const map = new Map();
    baseSnap?.forEach?.((docSnap) => {
        if (docSnap?.id) map.set(docSnap.id, docSnap.data?.() || {});
    });
    for (const driver of drivers || []) {
        if (!driver?.uid) continue;
        map.set(driver.uid, {
            ...(map.get(driver.uid) || {}),
            lat: driver.lat,
            lng: driver.lng,
            online: true,
            approvalStatus: driver.approvalStatus || 'approved',
            vehicleType: driver.vehicleType || 'auto',
            name: driver.name || map.get(driver.uid)?.name || '',
            serviceZoneId: driver.serviceZoneId || driver.zoneId || '',
            updatedAt: driver.updatedAt || Date.now(),
        });
    }
    return {
        forEach(fn) {
            for (const [id, data] of map) fn({ id, data: () => data });
        },
    };
}
