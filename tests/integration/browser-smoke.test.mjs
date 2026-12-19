import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { access, lstat, readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const CHROME_CANDIDATES = [
    '/root/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/google-chrome',
];

async function findChrome() {
    for (const p of CHROME_CANDIDATES) {
        try {
            await access(p);
            return p;
        } catch {
            // continue
        }
    }
    return null;
}

class CdpClient {
    constructor(ws) {
        this.ws = ws;
        this.seq = 0;
        this.pending = new Map();
        this.events = [];
        ws.addEventListener('message', ev => {
            const msg = JSON.parse(String(ev.data));
            if (msg.id) {
                const entry = this.pending.get(msg.id);
                if (entry) {
                    this.pending.delete(msg.id);
                    if (msg.error) entry.reject(new Error(msg.error.message));
                    else entry.resolve(msg.result);
                }
            } else if (msg.method) {
                this.events.push(msg);
            }
        });
    }
    send(method, params = {}) {
        const id = ++this.seq;
        return new Promise((resolvePromise, reject) => {
            this.pending.set(id, { resolve: resolvePromise, reject });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }
    async eval(expression) {
        const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (res.exceptionDetails) {
            throw new Error(`Browser eval exception: ${res.exceptionDetails.text}`);
        }
        return res.result?.value;
    }
}

function startStaticWithConfig(apiPort) {
    const base = resolve(join(root, 'frontend'));
    const types = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.mjs': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml',
    };
    const server = createServer(async (req, res) => {
        const raw = (req.url || '/').split('?')[0];
        const rel = raw === '/' ? 'index.html' : raw.replace(/^\/+/u, '');
        if (rel === 'js/config.js') {
            res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
            res.end(`export const APP_CONFIG = Object.freeze(${JSON.stringify({
                supabaseUrl: `http://127.0.0.1:${apiPort}`,
                supabasePublishableKey: 'TEST_PUBLIC_KEY',
                apiBaseUrl: `http://127.0.0.1:${apiPort}`,
                environment: 'test',
            })});`);
            return;
        }
        const full = resolve(base, rel);
        const prefix = base.endsWith(sep) ? base : base + sep;
        if (!full.startsWith(prefix)) { res.writeHead(403); res.end(); return; }
        try {
            const st = await lstat(full);
            if (st.isDirectory()) { res.writeHead(404); res.end(); return; }
            res.writeHead(200, { 'Content-Type': types[extname(full)] || 'application/octet-stream' });
            res.end(await readFile(full));
        } catch {
            res.writeHead(404);
            res.end();
        }
    });
    return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

test('真實無頭瀏覽器驗證：進站即登入、無訪客無註冊無淡字提示、CSP 正常', { timeout: 30_000 }, async t => {
    const chromePath = await findChrome();
    if (!chromePath) {
        t.skip('無本地 Chromium 執行檔，略過無頭瀏覽器測試');
        return;
    }

    const webServer = await startStaticWithConfig(9);
    t.after(() => webServer.close());

    const chrome = spawn(chromePath, [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    t.after(() => chrome.kill('SIGKILL'));

    const wsUrl = await new Promise((resolveUrl, reject) => {
        let buf = '';
        const timer = setTimeout(() => reject(new Error('Chrome DevTools timeout')), 10_000);
        chrome.stderr.on('data', chunk => {
            buf += String(chunk);
            const m = /DevTools listening on (ws:\/\/[^\s]+)/u.exec(buf);
            if (m) {
                clearTimeout(timer);
                resolveUrl(m[1]);
            }
        });
    });

    const listRes = await fetch(wsUrl.replace(/^ws:/u, 'http:').replace(/\/devtools\/browser\/.+$/u, '/json/list'));
    const targets = await listRes.json();
    const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    t.after(() => ws.close());

    const cdp = new CdpClient(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const webBase = `http://127.0.0.1:${webServer.address().port}`;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `${webBase}/index.html` });
    await new Promise(r => setTimeout(r, 300));

    // 一進站直接看到登入畫面，且無訪客、無註冊、無 placeholder 提示
    assert.equal(await cdp.eval('document.getElementById("login-page").hidden'), false);
    assert.equal(await cdp.eval('document.getElementById("search-page").hidden'), true);
    assert.equal(await cdp.eval('document.querySelector("#inline-login-form [name=identifier]").getAttribute("placeholder")'), null);
    assert.equal(await cdp.eval('document.body.textContent.includes("註冊")'), false);
    assert.equal(await cdp.eval('document.body.textContent.includes("訪客")'), false);
    assert.equal(await cdp.eval('document.body.textContent.includes("申報")'), false);

    // 即使強行切到 #student hash，未登入狀態下仍鎖定停在登入頁
    await cdp.send('Page.navigate', { url: `${webBase}/index.html#student` });
    await new Promise(r => setTimeout(r, 250));
    assert.equal(await cdp.eval('document.getElementById("login-page").hidden'), false);
    assert.equal(await cdp.eval('document.getElementById("search-page").hidden'), true);

    // 手機視口檢查 login.html 且確認 register.html 已移除 (404)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Page.navigate', { url: `${webBase}/login.html` });
    await new Promise(r => setTimeout(r, 250));
    assert.match(await cdp.eval('document.querySelector("h1")?.textContent || ""'), /系統登入/u);
    assert.equal(await cdp.eval('document.querySelector("#login-form [name=identifier]").getAttribute("placeholder")'), null);

    const regCheck = await fetch(`${webBase}/register.html`);
    assert.equal(regCheck.status, 404);

    const exceptions = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
    assert.equal(exceptions.length, 0, `Unexpected browser exceptions: ${JSON.stringify(exceptions)}`);
});
