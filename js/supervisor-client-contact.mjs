/** Teléfono del cliente y enlace de WhatsApp para supervisión. */

const PHONE_FIELDS = [
    'clientPhone',
    'pendingClientPhone',
    'passengerPhone',
    'customerPhone',
    'guestPhone',
    'buyerPhone',
    'recipientPhone',
    'phone',
];

function digitsOnly(raw) {
    return String(raw || '').replace(/\D/g, '');
}

/**
 * 8 dígitos de Honduras → 504 + número.
 * 504 + 8 dígitos, u otro código internacional de 10 o más, se deja igual.
 */
export function normalizeSupervisorPhone(raw) {
    let d = digitsOnly(raw);
    if (!d) return '';
    if (d.startsWith('00')) d = d.slice(2);
    if (d.length === 8) return `504${d}`;
    if (d.startsWith('504') && d.length === 11) return d;
    if (d.length >= 10) return d;
    return '';
}

export function formatSupervisorPhone(raw) {
    const norm = normalizeSupervisorPhone(raw);
    if (!norm) return '';
    if (norm.startsWith('504') && norm.length === 11) {
        return `504 ${norm.slice(3, 7)}-${norm.slice(7)}`;
    }
    return norm;
}

function firstPhone(values) {
    for (const value of values) {
        const norm = normalizeSupervisorPhone(value);
        if (norm) return norm;
    }
    return '';
}

/** Busca el teléfono en el viaje, el pedido o el usuario ya cargado. */
export function resolveCustomerPhone(record = {}, userPhone = '') {
    const details = record.deliveryDetails && typeof record.deliveryDetails === 'object' ? record.deliveryDetails : {};
    return firstPhone([
        ...PHONE_FIELDS.map((key) => record[key]),
        details.senderPhone,
        details.recipientPhone,
        details.clientPhone,
        details.phone,
        userPhone,
    ]);
}

export function customerWhatsAppGreeting({ code = '', serviceLabel = '' } = {}) {
    const short = String(code || '').trim();
    const svc = String(serviceLabel || '').trim();
    if (short && svc) return `Hola, le escribe HonduRaite por su ${svc} ${short}.`;
    if (short) return `Hola, le escribe HonduRaite por su viaje ${short}.`;
    return 'Hola, le escribe HonduRaite.';
}

export function buildCustomerWhatsAppUrl(rawPhone, greeting = '') {
    const norm = normalizeSupervisorPhone(rawPhone);
    if (!norm) return '';
    const text = String(greeting || '').trim();
    if (!text) return `https://wa.me/${norm}`;
    return `https://wa.me/${norm}?text=${encodeURIComponent(text)}`;
}

export function customerContactModel(record = {}, { userPhone = '', code = '', serviceLabel = '' } = {}) {
    const digits = resolveCustomerPhone(record, userPhone);
    if (!digits) return { digits: '', display: '', href: '', missing: true };
    return {
        digits,
        display: formatSupervisorPhone(digits),
        href: buildCustomerWhatsAppUrl(digits, customerWhatsAppGreeting({ code, serviceLabel })),
        missing: false,
    };
}
