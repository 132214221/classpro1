import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncVendorAssets } from './build-vendor.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const frontendDir = join(root, 'frontend');
const distDir = join(root, 'dist');

const ALLOWED_STATIC_ITEMS = [
    'index.html',
    'login.html',
    'assets',
    'css',
    'js',
];

async function readLocalEnvFile() {
    try {
        const raw = await readFile(join(root, '.env'), 'utf8');
        const map = {};
        for (const line of raw.split(/\r?\n/u)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const eq = trimmed.indexOf('=');
            if (eq === -1) continue;
            const key = trimmed.slice(0, eq).trim();
            let val = trimmed.slice(eq + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                val = val.slice(1, -1);
            }
            map[key] = val;
        }
        return map;
    } catch {
        return {};
    }
}

function validatePublicUrl(url) {
    if (!url) return '';
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
        throw new Error(`SUPABASE_URL 必須為 HTTPS 網址（本機測試除外）：${url}`);
    }
    return parsed.origin;
}

function buildRuntimeConfigSource(localEnv) {
    const supabaseUrl = validatePublicUrl((process.env.SUPABASE_URL ?? localEnv.SUPABASE_URL ?? '').trim());
    const supabasePublishableKey = (
        process.env.SUPABASE_PUBLISHABLE_KEY
        ?? process.env.SUPABASE_ANON_KEY
        ?? localEnv.SUPABASE_PUBLISHABLE_KEY
        ?? localEnv.SUPABASE_ANON_KEY
        ?? ''
    ).trim();
    const apiBaseUrl = (process.env.API_BASE_URL ?? localEnv.API_BASE_URL ?? '').trim()
        || (supabaseUrl ? `${supabaseUrl}/functions/v1` : '');

    if (/service_role|sb_secret_/iu.test(supabasePublishableKey)) {
        throw new Error('安全阻斷：不可將 Service Role / Secret Key 注入前端公開設定！');
    }

    const payload = {
        supabaseUrl,
        supabasePublishableKey,
        apiBaseUrl,
        environment: (process.env.DEPLOY_ENV ?? localEnv.DEPLOY_ENV ?? 'production').trim(),
    };

    return [
        '// 由 scripts/build-pages.mjs 自動產生之公開前端設定（不含任何私密金鑰）',
        `export const APP_CONFIG = Object.freeze(${JSON.stringify(payload, null, 4)});`,
        '',
    ].join('\n');
}

export async function buildPagesArtifact() {
    await syncVendorAssets();
    const localEnv = await readLocalEnvFile();
    await rm(distDir, { recursive: true, force: true });
    await mkdir(distDir, { recursive: true });

    for (const item of ALLOWED_STATIC_ITEMS) {
        const src = join(frontendDir, item);
        const dest = join(distDir, item);
        await cp(src, dest, { recursive: true });
    }

    await writeFile(join(distDir, 'js', 'config.js'), buildRuntimeConfigSource(localEnv), 'utf8');
    await writeFile(join(distDir, '.nojekyll'), '', 'utf8');
    return distDir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const out = await buildPagesArtifact();
    console.log(`GitHub Pages 靜態發佈包已組裝完成（白名單模式）：${out}`);
}
