import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../src/handler.js';
import { resolveMapLink, validateMapLinkUrl } from '../src/resolve-map-link.js';

function handler() {
    return createHandler({
        config: {
            origins: ['https://honduraite.com'],
            appId: 'app',
            publicUrl: 'https://pub.example',
            uploadExpires: 60,
            readExpires: 60,
        },
        fetchImpl: async (url) => mockFetch(url),
    });
}

function redirect(location, status = 302) {
    return new Response(null, { status, headers: { Location: location } });
}

async function mockFetch(url) {
    const href = String(url);
    if (href === 'https://maps.app.goo.gl/nauvoo') {
        return redirect('https://www.google.com/maps/@14.05648,-87.18976,17z');
    }
    if (href === 'https://www.google.com/maps/@14.05648,-87.18976,17z') {
        return new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    if (href === 'https://maps.app.goo.gl/evil') {
        return redirect('https://evil.example/phish');
    }
    if (href === 'https://maps.app.goo.gl/html') {
        return new Response(
            '<meta http-equiv="refresh" content="0;url=https://www.google.com/maps?ll=14.0723,-87.1921">',
            { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
    }
    return new Response('missing', { status: 404 });
}

test('acepta solo https de hosts de Google Maps', () => {
    assert.equal(validateMapLinkUrl('https://maps.app.goo.gl/abc').ok, true);
    assert.equal(validateMapLinkUrl('http://maps.app.goo.gl/abc').ok, false);
    assert.equal(validateMapLinkUrl('https://evil.example/maps').ok, false);
    assert.equal(validateMapLinkUrl('https://127.0.0.1/maps').ok, false);
    assert.equal(validateMapLinkUrl('https://goo.gl/abc').ok, false);
    assert.equal(validateMapLinkUrl('https://goo.gl/maps/abc').ok, true);
});

test('maps.app.goo.gl redirige y saca lat/lng', async () => {
    const result = await resolveMapLink('https://maps.app.goo.gl/nauvoo', { fetchImpl: mockFetch });
    assert.equal(result.ok, true);
    assert.equal(result.lat, 14.05648);
    assert.equal(result.lng, -87.18976);
    assert.match(result.resolvedUrl, /google\.com\/maps/);
});

test('lee coordenadas del HTML si el link corto no las trae en la URL', async () => {
    const result = await resolveMapLink('https://maps.app.goo.gl/html', { fetchImpl: mockFetch });
    assert.equal(result.ok, true);
    assert.equal(result.lat, 14.0723);
    assert.equal(result.lng, -87.1921);
});

test('rechaza redirect a un host que no es Google', async () => {
    const result = await resolveMapLink('https://maps.app.goo.gl/evil', { fetchImpl: mockFetch });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
});

test('GET /v1/resolve-map-link responde CORS y coordenadas', async () => {
    const h = handler();
    const denied = await h(new Request('https://w/v1/resolve-map-link?url=' + encodeURIComponent('https://evil.example/x'), {
        headers: { Origin: 'https://honduraite.com' },
    }));
    assert.equal(denied.status, 400);
    assert.equal(denied.headers.get('Access-Control-Allow-Origin'), 'https://honduraite.com');

    const ok = await h(new Request('https://w/v1/resolve-map-link?url=' + encodeURIComponent('https://maps.app.goo.gl/nauvoo'), {
        headers: { Origin: 'https://honduraite.com' },
    }));
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.lat, 14.05648);
    assert.equal(body.lng, -87.18976);
    assert.ok(body.label);
    assert.ok(body.resolvedUrl);
});
