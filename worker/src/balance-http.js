import { resolveVerificationStaff } from './verification-access.js';

function bearer(request) {
    const header = request.headers.get('authorization') || '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    return match ? match[1] : '';
}

function json(cors, status, body) {
    const headers = new Headers(cors);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    return new Response(JSON.stringify(body), { status, headers });
}

export function matchBalanceRoute(path) {
    const clean = String(path || '');
    if (clean === '/v1/balances' || clean === '/v1/balances/me' || clean === '/v1/balances/backfill') {
        return { kind: clean.slice('/v1/balances'.length).replace(/^\//, '') || 'list' };
    }
    const one = /^\/v1\/balances\/([^/]+)$/.exec(clean);
    if (one) return { kind: 'one', driverId: decodeURIComponent(one[1]) };
    const entry = /^\/v1\/balances\/([^/]+)\/(entries|payment)$/.exec(clean);
    if (entry) return { kind: 'entry', driverId: decodeURIComponent(entry[1]), payment: entry[2] === 'payment' };
    return null;
}

export function createBalanceHttp({ store, db, verifyIdToken }) {
    return async function balanceRequest(request, cors, path) {
        const route = matchBalanceRoute(path);
        if (!route) return json(cors, 404, { error: 'not-found', message: 'No existe.' });
        try {
            const token = bearer(request);
            if (!token) return json(cors, 401, { error: 'unauthenticated', message: 'Inicia sesión.' });
            const actor = await verifyIdToken(token);
            if (!actor?.uid) return json(cors, 401, { error: 'unauthenticated', message: 'La sesión no es válida.' });

            if (request.method === 'GET' && route.kind === 'me') {
                const balance = await store.getBalance(actor.uid);
                const ledger = await store.listLedger(actor.uid);
                return json(cors, 200, { ok: true, balance, ledger });
            }

            const staff = await resolveVerificationStaff(db, actor);
            if (!staff.staff) return json(cors, 403, { error: 'permission-denied', message: 'Solo supervisión ve los saldos.' });

            if (request.method === 'GET' && route.kind === 'list') {
                const list = await store.listBalances();
                return json(cors, 200, { ok: true, ...list });
            }
            if (request.method === 'GET' && route.kind === 'one') {
                const balance = await store.getBalance(route.driverId);
                const ledger = await store.listLedger(route.driverId, 80);
                return json(cors, 200, { ok: true, balance, ledger });
            }
            if (request.method === 'POST' && route.kind === 'backfill') {
                const result = await store.backfillCompleted();
                return json(cors, 200, { ok: true, ...result });
            }
            if (request.method === 'POST' && route.kind === 'entry') {
                const body = await request.json().catch(() => ({}));
                if (route.payment) body.kind = 'payment';
                const result = await store.addEntry(route.driverId, body, actor);
                return json(cors, 200, { ok: true, ...result });
            }
            return json(cors, 405, { error: 'method', message: 'Método no permitido.' });
        } catch (err) {
            const status = err.status || 500;
            return json(cors, status, { error: err.code || 'error', message: err.message || 'No se pudo leer el saldo.' });
        }
    };
}
