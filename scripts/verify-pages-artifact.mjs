import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const distDir = join(root, 'dist');

const FORBIDDEN_EXTENSIONS = new Set(['.xlsx', '.xls', '.env', '.sql', '.ts']);
const FORBIDDEN_PATTERNS = [
    { name: 'service_role_literal', pattern: /service_role/iu },
    { name: 'supabase_secret_key', pattern: /sb_secret_[A-Za-z0-9_-]{16,}/u },
    { name: 'postgres_dsn', pattern: /postgres(?:ql)?:\/\/[^\s'"]+/iu },
    { name: 'private_key_header', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u },
    { name: 'supabase_secret_token', pattern: /sbp_[A-Za-z0-9]{20,}/u },
    { name: 'workbook_private_heading', pattern: /主開課教師姓名|男學生上課人數|女學生上課人數/u },
];

async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) files.push(...await walk(full));
        else files.push(full);
    }
    return files;
}

export async function verifyPagesArtifact(targetDir = distDir) {
    const files = await walk(targetDir);
    const errors = [];
    let hasIndex = false;
    let hasConfig = false;

    for (const file of files) {
        const rel = relative(targetDir, file);
        const ext = extname(file).toLowerCase();
        if (rel === 'index.html') hasIndex = true;
        if (rel === join('js', 'config.js')) hasConfig = true;
        if (FORBIDDEN_EXTENSIONS.has(ext)) {
            errors.push(`發佈產物包含禁止副檔名檔案：${rel}`);
            continue;
        }
        if (['.html', '.js', '.mjs', '.css', '.json', '.svg'].includes(ext)) {
            const text = await readFile(file, 'utf8');
            if (rel.endsWith('.html') && !/http-equiv="Content-Security-Policy"/iu.test(text)) {
                errors.push(`${rel} 缺少 Content-Security-Policy meta 標頭`);
            }
            for (const rule of FORBIDDEN_PATTERNS) {
                if (rel.includes('xls-template') || rel.includes('xls-export')) {
                    if (rule.name === 'workbook_private_heading') continue;
                }
                if (rule.pattern.test(text)) {
                    errors.push(`${rel} 命中安全禁止規則：${rule.name}`);
                }
            }
        }
    }

    if (!hasIndex) errors.push('發佈產物缺少 index.html');
    if (!hasConfig) errors.push('發佈產物缺少 js/config.js');
    if (errors.length) throw new Error(`Pages 發佈包檢查失敗：\n- ${errors.join('\n- ')}`);
    return { fileCount: files.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { fileCount } = await verifyPagesArtifact();
    console.log(`Pages 發佈包安全檢查通過（共檢查 ${fileCount} 個檔案，無敏感憑證或原始工作簿）。`);
}
