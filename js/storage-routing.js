/**
 * Decide si un archivo nuevo va a Firebase o a R2, y cómo se lee
 * un valor ya guardado. Sin red y sin credenciales: lo usa la app y las pruebas.
 *
 * Valores guardados (el campo de Firestore sigue siendo un string):
 *   - URL de Firebase Storage → se abre tal cual (archivos viejos).
 *   - URL https pública de R2 (R2_PUBLIC_URL o *.r2.dev) → se abre tal cual.
 *   - r2://artifacts/... o la ruta artifacts/... → el servicio firma un GET.
 *   - URL que ya trae X-Amz-Signature → se usa tal cual hasta que venza.
 */

export function getStorageProvider(config) {
    const raw = config && Object.prototype.hasOwnProperty.call(config, 'storageProvider')
        ? config.storageProvider
        : 'firebase';
    return String(raw == null ? '' : raw).trim().toLowerCase() === 'r2' ? 'r2' : 'firebase';
}

export function isFirebaseStorageUrl(value) {
    const raw = String(value || '').trim();
    if (raw.startsWith('gs://')) return true;
    try {
        const host = new URL(raw).hostname.toLowerCase();
        return host === 'firebasestorage.googleapis.com'
            || host.endsWith('.firebasestorage.app')
            || host === 'storage.googleapis.com';
    } catch (_) {
        return false;
    }
}

export function planRead(value, options = {}) {
    const publicBase = String(options.publicBase || '').replace(/\/$/, '');
    if (typeof value !== 'string') return { kind: 'passthrough', url: '' };
    const raw = value.trim();
    if (!raw) return { kind: 'empty', url: '' };
    if (raw.startsWith('r2://')) return { kind: 'signed', key: raw.slice('r2://'.length), ref: raw };
    if (raw.startsWith('r2:')) return { kind: 'signed', key: raw.slice(3), ref: raw };
    if (raw.startsWith('gs://')) return { kind: 'firebase', url: raw, ref: raw };
    if (raw.startsWith('artifacts/')) return { kind: 'signed', key: raw.split('?')[0], ref: raw };
    if (/^https?:\/\//i.test(raw)) {
        if (/[?&]X-Amz-Signature=/i.test(raw)) return { kind: 'signed-url', url: raw, ref: raw };
        if (isFirebaseStorageUrl(raw)) return { kind: 'firebase', url: raw, ref: raw };
        if (publicBase && (raw === publicBase || raw.startsWith(`${publicBase}/`))) {
            return { kind: 'public', url: raw, ref: raw };
        }
        try {
            const host = new URL(raw).hostname.toLowerCase();
            if (host.endsWith('.r2.dev')) return { kind: 'public', url: raw, ref: raw };
        } catch (_) {}
        return { kind: 'passthrough', url: raw, ref: raw };
    }
    if (raw.startsWith('data:') || raw.startsWith('blob:')) return { kind: 'passthrough', url: raw, ref: raw };
    return { kind: 'unknown', url: raw, ref: raw };
}

/** action "use": abrir esa URL. action "sign": pedir un GET firmado al servicio. */
export function readRoute(value, config) {
    const plan = planRead(value, { publicBase: config?.r2PublicUrl || '' });
    if (plan.kind === 'empty') return { action: 'empty', url: '', kind: 'empty' };
    if (plan.kind === 'signed') return { action: 'sign', ref: plan.ref, key: plan.key, kind: 'signed' };
    return { action: 'use', url: plan.url || '', kind: plan.kind };
}
