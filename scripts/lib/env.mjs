import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

function parseEnvContent(raw) {
    const map = {};
    for (const line of raw.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        if (!key) continue;
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        map[key] = val;
    }
    return map;
}

/**
 * 讀取本機或外層目錄之 .env，僅回填尚未在 process.env 設定的鍵值。
 */
export async function loadLocalEnv(projectRoot = DEFAULT_ROOT) {
    for (const candidate of [join(projectRoot, '.env'), join(dirname(projectRoot), '.env')]) {
        try {
            const raw = await readFile(candidate, 'utf8');
            const parsed = parseEnvContent(raw);
            for (const [key, val] of Object.entries(parsed)) {
                if (val && !process.env[key]) {
                    process.env[key] = val;
                }
            }
            return parsed;
        } catch (error) {
            if (error?.code !== 'ENOENT') {
                throw error;
            }
        }
    }
    return {};
}

export function requiredEnv(name) {
    const value = process.env[name]?.trim();
    if (!value) {
        throw new Error(`缺少必要環境變數：${name}（請透過 .env 或執行環境注入，絕不可寫死於程式碼）`);
    }
    return value;
}
