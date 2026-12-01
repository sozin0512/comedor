'use strict';

/**
 * Permisos de objetos nuevos, alineados con storage.rules.
 *
 * Firebase evalúa las reglas que coinciden con OR: si una permite, pasa.
 * Por eso un audio de encuesta usa el límite de 8 MB de surveys/, y un logo
 * de tienda el de 12 MB, aunque la regla general del usuario diga 10 MB.
 *
 * Lectura:
 *   - public:     settings, public (apk, tonos), store_logos, store_products.
 *                 Logos y productos son públicos a propósito (R2_PUBLIC_URL).
 *                 En storage.rules esas dos carpetas piden usuario autenticado;
 *                 aquí se abren para poder servirlas sin URL firmada.
 *   - private:    verification, resubmit, deposits, surveys.
 *                 Dueño o staff (admin o supervisor de confianza).
 *   - vehicles/{id}/docs/** (licencia, revisión, antecedentes): dueño o staff.
 *                 storage.rules deja leer TODO vehicles/ a cualquier autenticado;
 *                 aquí los documentos van aparte porque son datos personales.
 *                 Fotos del vehículo (placa, exterior, casco) siguen siendo
 *                 de cualquier usuario autenticado, como la regla general.
 *   - el resto bajo users/{uid}: cualquier usuario autenticado
 *                 (perfil, marketplace, fotos del vehículo). No son públicos.
 *
 * Escritura de carpetas de usuario: solo el dueño.
 * settings, public y apk: solo admin (no un supervisor).
 * apk: además < 200 MB y tipo de paquete, como la regla específica.
 * settings y public/** (salvo apk) no tienen tope en storage.rules; aquí hay
 * un tope de seguridad de 200 MB.
 */

const MB = 1024 * 1024;
const DEFAULT_APP_ID = 'comayagua-vip-pro-v4';
const PRIVATE_FOLDERS = new Set(['verification', 'resubmit', 'deposits', 'surveys']);
const PUBLIC_USER_FOLDERS = new Set(['store_logos', 'store_products']);
const ADMIN_WRITE_CAP_MB = 200;

function baseType(contentType) {
    return String(contentType || '').split(';')[0].trim().toLowerCase();
}

function isImageOrPdf(contentType) {
    const t = baseType(contentType);
    return t.startsWith('image/')
        || t === 'application/pdf'
        || t === 'application/octet-stream'
        || t === 'application/x-octet-stream'
        || t === '';
}

function isAudio(contentType) {
    const t = baseType(contentType);
    return t.startsWith('audio/')
        || t === 'application/octet-stream'
        || t === 'application/x-octet-stream'
        || t === '';
}

function isApkType(contentType) {
    const t = baseType(contentType);
    return t === 'application/vnd.android.package-archive'
        || t === 'application/octet-stream'
        || t.startsWith('application/');
}

function underMb(maxMb, contentLength) {
    return Number.isInteger(contentLength) && contentLength >= 0 && contentLength < maxMb * MB;
}

function normalizePath(input) {
    if (typeof input !== 'string') return { error: 'Ruta inválida.' };
    let path = input.trim();
    if (!path || path.length > 512) return { error: 'Ruta inválida.' };
    if (path.includes('\\') || path.includes('\0') || /[\r\n]/.test(path)) return { error: 'Ruta inválida.' };
    try {
        path = decodeURIComponent(path);
    } catch (_) {
        return { error: 'Ruta inválida.' };
    }
    path = path.replace(/^\/+/, '');
    if (!path || path.includes('..') || path.includes('//') || path.endsWith('/')) {
        return { error: 'Ruta inválida.' };
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._~/-]*$/.test(path)) return { error: 'Ruta inválida.' };
    return { path };
}

function userFolder(tail) {
    const i = tail.indexOf('/');
    if (i <= 0) return '';
    return tail.slice(0, i);
}

/**
 * @returns {{ path: string, appId: string, scope: string, userId?: string, folder?: string } | { error: string }}
 */
function parseStoragePath(raw, appId = DEFAULT_APP_ID) {
    const norm = normalizePath(raw);
    if (norm.error) return norm;
    const path = norm.path;
    const m = /^artifacts\/([^/]+)\/(.+)$/.exec(path);
    if (!m) return { error: 'La ruta tiene que empezar por artifacts/{appId}/.' };
    if (appId && m[1] !== appId) return { error: 'appId no coincide.' };
    const rest = m[2];
    const user = /^users\/([^/]+)\/(.+)$/.exec(rest);
    if (user) {
        const tail = user[2];
        if (!tail || tail.endsWith('/')) return { error: 'Falta el nombre del archivo.' };
        return {
            path,
            appId: m[1],
            scope: 'user',
            userId: user[1],
            folder: userFolder(tail),
            tail,
        };
    }
    if (/^public\/apk\/[^/]+$/.test(rest)) {
        return { path, appId: m[1], scope: 'apk' };
    }
    if (rest.startsWith('public/')) {
        return { path, appId: m[1], scope: 'public' };
    }
    if (rest.startsWith('settings/')) {
        return { path, appId: m[1], scope: 'settings' };
    }
    return { error: 'Ruta no permitida.' };
}

function isVehicleDoc(parsed) {
    return parsed.folder === 'vehicles' && /(^|\/)docs\//.test(parsed.tail || '');
}

function visibilityOf(parsed) {
    if (parsed.scope === 'settings' || parsed.scope === 'public' || parsed.scope === 'apk') return 'public';
    if (parsed.scope === 'user') {
        if (PUBLIC_USER_FOLDERS.has(parsed.folder)) return 'public';
        if (PRIVATE_FOLDERS.has(parsed.folder) || isVehicleDoc(parsed)) return 'private';
        return 'authenticated';
    }
    return 'denied';
}

function bucketKindOf(parsed) {
    return visibilityOf(parsed) === 'public' ? 'public' : 'private';
}

function typeAllowed(contentType) {
    const t = String(contentType ?? '');
    if (/[\r\n]/.test(t) || t.length > 120) return false;
    return true;
}

function canRead(parsed, actor) {
    const visibility = visibilityOf(parsed);
    if (visibility === 'public') return true;
    if (!actor?.signedIn) return false;
    if (visibility === 'authenticated') return true;
    if (visibility === 'private') return actor.uid === parsed.userId || actor.staff === true;
    return false;
}

function canWrite(parsed, actor, contentType, contentLength) {
    if (!actor?.signedIn) return false;
    if (parsed.scope === 'apk') {
        return actor.admin === true && underMb(ADMIN_WRITE_CAP_MB, contentLength) && isApkType(contentType);
    }
    if (parsed.scope === 'settings' || parsed.scope === 'public') {
        return actor.admin === true && underMb(ADMIN_WRITE_CAP_MB, contentLength) && typeAllowed(contentType);
    }
    if (parsed.scope !== 'user' || actor.uid !== parsed.userId) return false;
    const folder = parsed.folder;
    if (folder === 'surveys' && underMb(8, contentLength) && isAudio(contentType)) return true;
    if ((folder === 'store_logos' || folder === 'store_products')
        && underMb(12, contentLength) && isImageOrPdf(contentType)) return true;
    if (underMb(10, contentLength) && isImageOrPdf(contentType)) return true;
    return false;
}

function canDelete(parsed, actor) {
    if (!actor?.signedIn) return false;
    if (parsed.scope === 'apk' || parsed.scope === 'settings' || parsed.scope === 'public') {
        return actor.admin === true;
    }
    if (parsed.scope !== 'user') return false;
    const owner = actor.uid === parsed.userId;
    if (parsed.folder === 'surveys' || parsed.folder === 'store_logos' || parsed.folder === 'store_products') {
        return owner || actor.admin === true;
    }
    return owner;
}

function identityAllowed(parsed, actor) {
    if (parsed.scope === 'user') return actor.uid === parsed.userId;
    return actor.admin === true;
}

function deny(status, code, message) {
    return { ok: false, status, code, message };
}

function allow(parsed) {
    return {
        ok: true,
        status: 200,
        code: 'ok',
        key: parsed.path,
        visibility: visibilityOf(parsed),
        bucketKind: bucketKindOf(parsed),
        scope: parsed.scope,
        userId: parsed.userId || null,
        folder: parsed.folder || null,
    };
}

/**
 * @param {{ action: 'read'|'write'|'delete', path: string, actor: object, contentType?: string, contentLength?: number, appId?: string }} req
 */
function authorize(req) {
    const parsed = parseStoragePath(req.path, req.appId || DEFAULT_APP_ID);
    if (parsed.error) return deny(400, 'bad-path', parsed.error);
    const actor = req.actor || { signedIn: false };
    const action = req.action;

    if (action === 'read') {
        if (canRead(parsed, actor)) return allow(parsed);
        if (!actor.signedIn) return deny(401, 'unauthenticated', 'Inicia sesión.');
        return deny(403, 'forbidden', 'No puedes ver este archivo.');
    }

    if (action !== 'write' && action !== 'delete') return deny(400, 'bad-action', 'Acción no soportada.');
    if (!actor.signedIn) return deny(401, 'unauthenticated', 'Inicia sesión.');
    if (!identityAllowed(parsed, actor) && !(action === 'delete' && actor.admin === true && parsed.scope === 'user'
        && (parsed.folder === 'surveys' || parsed.folder === 'store_logos' || parsed.folder === 'store_products'))) {
        return deny(403, 'forbidden', 'No puedes modificar este archivo.');
    }

    if (action === 'delete') {
        if (canDelete(parsed, actor)) return allow(parsed);
        return deny(403, 'forbidden', 'No puedes borrar este archivo.');
    }

    const contentType = req.contentType == null ? '' : String(req.contentType);
    if (!typeAllowed(contentType)) return deny(400, 'bad-type', 'Tipo de archivo inválido.');
    const contentLength = req.contentLength;
    if (!Number.isInteger(contentLength) || contentLength < 0) {
        return deny(400, 'bad-size', 'Indica el tamaño del archivo en bytes.');
    }
    if (canWrite(parsed, actor, contentType, contentLength)) return allow(parsed);
    return deny(400, 'bad-object', 'El archivo supera el tamaño permitido o el tipo no está permitido.');
}

function publicObjectUrl(publicBase, key) {
    const base = String(publicBase || '').replace(/\/$/, '');
    const encoded = String(key || '').split('/').map((seg) => encodeURIComponent(seg)).join('/');
    return `${base}/${encoded}`;
}

function storedValue(decision, publicBase) {
    if (decision.bucketKind === 'public') return publicObjectUrl(publicBase, decision.key);
    return `r2://${decision.key}`;
}

module.exports = {
    MB,
    DEFAULT_APP_ID,
    ADMIN_WRITE_CAP_MB,
    PRIVATE_FOLDERS,
    parseStoragePath,
    visibilityOf,
    authorize,
    isImageOrPdf,
    isAudio,
    isApkType,
    publicObjectUrl,
    storedValue,
};
