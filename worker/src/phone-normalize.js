/**
 * Teléfonos a dígitos internacionales sin +.
 * 8 dígitos, 504 y +504 quedan como 504XXXXXXXX. EE. UU. queda como 1 + 10 dígitos.
 */

function digitsOnly(raw) {
    return String(raw || '').replace(/\D/g, '');
}

function looksNanp(d) {
    return d.length === 10 && d[0] >= '2' && d[0] <= '9';
}

export function normalizePhoneKey(raw) {
    if (!raw) return '';
    let d = digitsOnly(raw);
    if (!d) return '';
    if (d.startsWith('00')) d = d.slice(2);

    if (d.startsWith('504')) {
        const rest = d.slice(3).replace(/^0+/, '');
        if (rest.length >= 8) return `504${rest.slice(0, 8)}`;
        if (rest.length > 0) return `504${rest.padStart(8, '0').slice(-8)}`;
        return '';
    }

    if (d.startsWith('1') && d.length === 11 && d[1] >= '2') return d;
    if (looksNanp(d)) return `1${d}`;

    if (d.startsWith('0')) d = d.slice(1);

    if (d.length === 8) return `504${d}`;
    if (d.length === 11 && d.startsWith('504')) return d;
    if (d.length > 8) return `504${d.slice(-8)}`;
    if (d.length > 0) return `504${d.padStart(8, '0').slice(-8)}`;
    return '';
}

export function validPhoneKey(v) {
    const s = String(v || '').trim();
    return /^[0-9]{8,15}$/.test(s) ? s : '';
}

/** Formas en que el teléfono pudo quedar guardado en el perfil. */
export function phoneVariants(phoneKey) {
    const key = validPhoneKey(phoneKey) || normalizePhoneKey(phoneKey);
    if (!key) return [];
    const out = new Set([key, `+${key}`]);
    if (key.startsWith('504') && key.length === 11) {
        const local = key.slice(3);
        out.add(local);
        out.add(`${local.slice(0, 4)}-${local.slice(4)}`);
        out.add(`+504 ${local}`);
        out.add(`+504 ${local.slice(0, 4)}-${local.slice(4)}`);
        out.add(`504${local}`);
        out.add(`504 ${local}`);
        out.add(`504 ${local.slice(0, 4)}-${local.slice(4)}`);
    }
    if (key.startsWith('1') && key.length === 11) {
        const local = key.slice(1);
        out.add(local);
        out.add(`+1${local}`);
        out.add(`+1 ${local}`);
    }
    return [...out];
}

export function isEmailLike(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

export function normalizeEmail(value) {
    const mail = String(value || '').trim().toLowerCase();
    return isEmailLike(mail) ? mail : '';
}
