/**
 * Firestore por REST (sin firebase-admin) para el Worker.
 * Los Timestamp se leen como FsTimestamp: tienen toMillis() y Number(ts) da los ms,
 * así las reglas copiadas de functions/ funcionan igual.
 */
export class FsTimestamp {
    constructor(ms) { this.ms = ms; }
    toMillis() { return this.ms; }
    valueOf() { return this.ms; }
    toDate() { return new Date(this.ms); }
}

export function decodeValue(v) {
    if (!v || typeof v !== 'object') return null;
    if ('nullValue' in v) return null;
    if ('booleanValue' in v) return v.booleanValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('stringValue' in v) return v.stringValue;
    if ('timestampValue' in v) return new FsTimestamp(Date.parse(v.timestampValue));
    if ('referenceValue' in v) return v.referenceValue;
    if ('bytesValue' in v) return v.bytesValue;
    if ('geoPointValue' in v) return { latitude: v.geoPointValue.latitude || 0, longitude: v.geoPointValue.longitude || 0 };
    if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
    if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
    return null;
}

export function decodeFields(fields) {
    const out = {};
    for (const [k, val] of Object.entries(fields || {})) out[k] = decodeValue(val);
    return out;
}

export function encodeValue(v) {
    if (v === null || v === undefined) return { nullValue: null };
    if (v instanceof FsTimestamp) return { timestampValue: new Date(v.ms).toISOString() };
    if (v instanceof Date) return { timestampValue: v.toISOString() };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') {
        return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    }
    if (typeof v === 'string') return { stringValue: v };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
    if (typeof v === 'object') return { mapValue: { fields: encodeFields(v) } };
    return { stringValue: String(v) };
}

export function encodeFields(obj) {
    const out = {};
    for (const [k, val] of Object.entries(obj || {})) {
        if (val !== undefined) out[k] = encodeValue(val);
    }
    return out;
}

/** Ruta de campo para updateMask: `a.b` o con backticks si el nombre no es simple. */
export function fieldPath(name) {
    return /^[A-Za-z_][A-Za-z_0-9]*$/.test(name) ? name : `\`${String(name).replace(/[`\\]/g, '\\$&')}\``;
}

function docIdFromName(name) {
    return String(name || '').split('/').pop();
}

export function createFirestoreRest({ projectId, getToken, fetchImpl = fetch }) {
    const root = `projects/${projectId}/databases/(default)/documents`;
    const base = `https://firestore.googleapis.com/v1/${root}`;

    async function call(url, init = {}) {
        const token = await getToken();
        const res = await fetchImpl(url, {
            ...init,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
        });
        return res;
    }

    function encPath(path) {
        return String(path).split('/').map(encodeURIComponent).join('/');
    }

    return {
        root,
        /** { id, data, updateTime } o null si no existe. */
        async getDoc(path) {
            const res = await call(`${base}/${encPath(path)}`);
            if (res.status === 404) return null;
            if (!res.ok) throw new Error(`firestore get ${res.status}`);
            const doc = await res.json();
            return { id: docIdFromName(doc.name), data: decodeFields(doc.fields), updateTime: doc.updateTime };
        },

        /** Varios documentos en una llamada. Devuelve Map id → data (los que existen). */
        async batchGet(paths) {
            const out = new Map();
            const list = [...new Set(paths)];
            for (let i = 0; i < list.length; i += 100) {
                const chunk = list.slice(i, i + 100);
                const res = await call(`${base}:batchGet`, {
                    method: 'POST',
                    body: JSON.stringify({ documents: chunk.map((p) => `${root}/${p}`) }),
                });
                if (!res.ok) throw new Error(`firestore batchGet ${res.status}`);
                const rows = await res.json();
                for (const row of rows) {
                    if (!row.found) continue;
                    const name = row.found.name.slice(root.length + 1);
                    out.set(name, decodeFields(row.found.fields));
                }
            }
            return out;
        },

        /** structuredQuery sobre una colección hija de `parentPath`. Devuelve [{ id, data, updateTime }]. */
        async runQuery(parentPath, structuredQuery) {
            const res = await call(`${base}/${encPath(parentPath)}:runQuery`, {
                method: 'POST',
                body: JSON.stringify({ structuredQuery }),
            });
            if (!res.ok) throw new Error(`firestore query ${res.status}`);
            const rows = await res.json();
            return rows.filter((r) => r.document).map((r) => ({
                id: docIdFromName(r.document.name),
                data: decodeFields(r.document.fields),
                updateTime: r.document.updateTime,
            }));
        },

        /**
         * Cambia solo los campos de `patch`. Con `updateTime`, falla (false) si el
         * documento cambió desde que se leyó: sirve para reclamar el envío una sola vez.
         */
        async patchDoc(path, patch, { updateTime = '', mustExist = true } = {}) {
            const params = new URLSearchParams();
            Object.keys(patch).forEach((k) => params.append('updateMask.fieldPaths', fieldPath(k)));
            if (updateTime) params.set('currentDocument.updateTime', updateTime);
            else if (mustExist) params.set('currentDocument.exists', 'true');
            const res = await call(`${base}/${encPath(path)}?${params}`, {
                method: 'PATCH',
                body: JSON.stringify({ fields: encodeFields(patch) }),
            });
            if (res.status === 400 || res.status === 409 || res.status === 412 || res.status === 404) {
                if (updateTime || mustExist) return false;
            }
            if (!res.ok) throw new Error(`firestore patch ${res.status}`);
            return true;
        },
    };
}
