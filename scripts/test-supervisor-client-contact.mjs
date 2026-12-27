/**
 * Teléfono y WhatsApp del cliente en supervisión.
 *   node scripts/test-supervisor-client-contact.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function loadEsm(rel) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
}

const c = await loadEsm('../js/supervisor-client-contact.mjs');

assert.equal(c.normalizeSupervisorPhone('9999-8888'), '50499998888');
assert.equal(c.normalizeSupervisorPhone('+504 9999-8888'), '50499998888');
assert.equal(c.normalizeSupervisorPhone('50499998888'), '50499998888');
assert.equal(c.normalizeSupervisorPhone(''), '');
assert.equal(c.normalizeSupervisorPhone('123'), '');
assert.equal(c.formatSupervisorPhone('99998888'), '504 9999-8888');

const services = [
    { serviceType: 'auto', clientPhone: '99998888' },
    { serviceType: 'taxi', passengerPhone: '88887777' },
    { serviceType: 'moto', guestPhone: '77776666' },
    { serviceType: 'delivery', deliveryDetails: { senderPhone: '96665555' } },
    { serviceType: 'flete_paila', customerPhone: '95554444' },
    { serviceType: 'grua', buyerPhone: '94443333' },
    { serviceType: 'delivery', recipientPhone: '93332222', storeOrderId: 'ord1' },
    { clientPhone: '', phone: '92221111' },
];
assert.deepEqual(services.map((row) => c.resolveCustomerPhone(row)), [
    '50499998888', '50488887777', '50477776666', '50496665555',
    '50495554444', '50494443333', '50493332222', '50492221111',
]);
assert.equal(c.resolveCustomerPhone({}, '50491110000'), '50491110000');
assert.equal(c.resolveCustomerPhone({ clientPhone: '' }, ''), '');

const href = c.buildCustomerWhatsAppUrl('9999-8888', c.customerWhatsAppGreeting({ code: '#T_EF17', serviceLabel: 'Taxi VIP' }));
assert.match(href, /^https:\/\/wa\.me\/50499998888\?text=/);
assert.match(decodeURIComponent(href), /HonduRaite/);
assert.match(decodeURIComponent(href), /#T_EF17/);
assert.equal(c.buildCustomerWhatsAppUrl(''), '');
assert.equal(c.customerContactModel({}).missing, true);
assert.equal(c.customerContactModel({ clientPhone: '99998888' }, { code: '#T_EF17' }).href.includes('wa.me/50499998888'), true);

const panel = fs.readFileSync(new URL('../js/ops-viajes-panel.js', import.meta.url), 'utf8');
assert.match(panel, /supervisor-client-contact/);
assert.match(panel, /customerContactHtml/);
const orders = fs.readFileSync(new URL('../js/ops-store-orders.js', import.meta.url), 'utf8');
assert.match(orders, /supervisor-client-contact/);

const version = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url), 'utf8'));
assert.equal(version.version, '2026.10.26.176');

console.log('ok');
