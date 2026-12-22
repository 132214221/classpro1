import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPagesArtifact } from '../../scripts/build-pages.mjs';
import { startPreviewServer } from '../../scripts/dev-server.mjs';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

async function walkJs(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    const out = [];
    for (const e of entries) {
        const full = join(dir, e.name);
        if (e.isDirectory()) out.push(...await walkJs(full));
        else if (e.name.endsWith('.js') || e.name.endsWith('.mjs')) out.push(full);
    }
    return out;
}

test('前端原始碼禁用 innerHTML / outerHTML / eval / new Function / document.write 且無 inline style', async () => {
    const jsFiles = await walkJs(join(root, 'frontend', 'js'));
    for (const file of jsFiles) {
        const rel = relative(root, file);
        const content = await readFile(file, 'utf8');
        assert.doesNotMatch(content, /\.innerHTML\s*=|\.outerHTML\s*=|document\.write\s*\(|\beval\s*\(|new\s+Function\s*\(/u, `${rel} 包含禁止的不安全 DOM 或動態執行寫法`);
        assert.doesNotMatch(content, /\.setAttribute\(\s*['"]style['"]/u, `${rel} 不可設定 inline style 屬性以免違反嚴格 CSP`);
    }
});

test('本地安全預覽伺服器強制回傳 CSP / X-Frame-Options / nosniff 並阻擋路徑穿越與非 GET 請求', async t => {
    const distDir = join(root, 'dist');
    if (!existsSync(join(distDir, 'index.html'))) {
        await buildPagesArtifact();
    }
    const server = await startPreviewServer(distDir, 0);
    t.after(() => server.close());
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const res = await fetch(`${base}/index.html`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('content-security-policy') || '', /script-src 'self'/u);
    assert.match(res.headers.get('content-security-policy') || '', /object-src 'none'/u);

    const traversal = await fetch(`${base}/../package.json`);
    assert.equal(traversal.status === 403 || traversal.status === 404, true);

    const postRes = await fetch(`${base}/index.html`, { method: 'POST' });
    assert.equal(postRes.status, 405);
});
