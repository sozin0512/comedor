/**
 * Capturas del mapa de ejemplo (datos sintéticos). Requiere el server en :8765.
 *   node scripts/shot-osm-map.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const OUT = '/opt/cursor/artifacts';
fs.mkdirSync(OUT, { recursive: true });

function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function withPage(url, file) {
    const chrome = spawn(CHROME, [
        '--headless=new', '--disable-gpu', '--hide-scrollbars',
        '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
        '--remote-debugging-port=9223', '--window-size=420,900',
        'about:blank',
    ], { stdio: 'ignore' });
    try {
        let ver;
        for (let i = 0; i < 40; i += 1) {
            try {
                ver = await (await fetch('http://127.0.0.1:9223/json/version')).json();
                break;
            } catch (_) { await delay(150); }
        }
        if (!ver) throw new Error('chrome no abrió');
        const ws = new WebSocket(ver.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        let id = 0;
        const pending = new Map();
        ws.onmessage = (ev) => {
            const msg = JSON.parse(ev.data);
            if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg.result);
        };
        const send = (method, params = {}) => new Promise((res) => {
            const n = ++id;
            pending.set(n, res);
            ws.send(JSON.stringify({ id: n, method, params }));
        });
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const call = (method, params = {}) => new Promise((res) => {
            const n = ++id;
            pending.set(n, res);
            ws.send(JSON.stringify({ id: n, method, params, sessionId }));
        });
        await call('Page.enable');
        await call('Runtime.enable');
        await call('Page.navigate', { url });
        for (let i = 0; i < 40; i += 1) {
            const r = await call('Runtime.evaluate', { expression: 'window.__mapReady === true', returnByValue: true });
            if (r?.result?.value) break;
            await delay(500);
        }
        await delay(1200);
        const shot = await call('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        ws.close();
    } finally {
        chrome.kill();
    }
}

await withPage('http://127.0.0.1:8765/preview/mapa-osm.html?vista=pasajero', `${OUT}/mapa-pasajero.png`);
await withPage('http://127.0.0.1:8765/preview/mapa-osm.html?vista=conductor', `${OUT}/mapa-conductor-botones.png`);
fs.copyFileSync(`${OUT}/mapa-conductor-botones.png`, `${OUT}/mapa-conductor.png`);
console.log('shots ok');
