'use strict';

/**
 * Orígenes desde los que el navegador y la app Capacitor llaman a este servicio
 * y suben directo a R2. La lista sale de cors.json más el origen real del WebView
 * (capacitor.config.json server.url apunta a Firebase Hosting).
 */
const DEFAULT_ORIGINS = Object.freeze([
    'https://honduraite.com',
    'https://www.honduraite.com',
    'https://comedor-86278.web.app',
    'https://comedor-86278.firebaseapp.com',
    'http://localhost',
    'http://localhost:5500',
    'http://localhost:5000',
    'http://127.0.0.1:5500',
    'http://127.0.0.1:5000',
    'capacitor://localhost',
    'https://localhost',
]);

function parseOrigins(raw) {
    if (!raw || !String(raw).trim()) return DEFAULT_ORIGINS.slice();
    return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
}

module.exports = { DEFAULT_ORIGINS, parseOrigins };
