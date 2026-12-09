/**
 * Un objeto por viaje. Hiberna cuando nadie manda nada: el plan gratis
 * no cobra el rato en que el socket está quieto, solo el mensaje.
 * La copia que manda es la de D1 (el objeto no es la fuente).
 */
export class TripRoom {
    constructor(state, env) {
        this.state = state;
        this.env = env;
    }

    async fetch(request) {
        const url = new URL(request.url);
        const tripId = url.searchParams.get('id') || '';
        if (request.headers.get('Upgrade') === 'websocket') {
            if (!tripId) return new Response('viaje', { status: 400 });
            const pair = new WebSocketPair();
            this.state.acceptWebSocket(pair[1], [tripId]);
            const trip = await readTrip(this.env, tripId);
            try {
                pair[1].send(JSON.stringify({ type: 'trip', trip }));
            } catch (_) {}
            return new Response(null, { status: 101, webSocket: pair[0] });
        }
        if (request.method === 'POST' && url.pathname.endsWith('/broadcast')) {
            const body = await request.json().catch(() => ({}));
            const trip = body?.trip || null;
            const msg = JSON.stringify({ type: 'trip', trip });
            for (const ws of this.state.getWebSockets(tripId || undefined)) {
                try { ws.send(msg); } catch (_) {}
            }
            return Response.json({ ok: true, listeners: this.state.getWebSockets(tripId || undefined).length });
        }
        return new Response('no', { status: 404 });
    }

    async webSocketMessage() {}

    async webSocketClose(ws) {
        try { ws.close(); } catch (_) {}
    }
}

async function readTrip(env, tripId) {
    if (!env?.PUSH_DB || !tripId) return null;
    try {
        const row = await env.PUSH_DB.prepare('SELECT payload FROM trips WHERE id = ?').bind(tripId).first();
        return row?.payload ? JSON.parse(row.payload) : null;
    } catch (_) {
        return null;
    }
}
