import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const vendorDir = join(root, 'frontend', 'assets', 'vendor');

async function sha256(path) {
    const bytes = await readFile(path);
    return createHash('sha256').update(bytes).digest('hex');
}

export async function syncVendorAssets() {
    await mkdir(vendorDir, { recursive: true });
    const supabaseSrc = join(root, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js');
    const supabaseDest = join(vendorDir, 'supabase.min.js');
    await copyFile(supabaseSrc, supabaseDest);

    const sheetJsPath = join(vendorDir, 'spreadsheet-file-reader.min.js');
    const sheetJsHash = await sha256(sheetJsPath);
    const supabaseHash = await sha256(supabaseDest);
    return { supabaseHash, sheetJsHash };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { supabaseHash, sheetJsHash } = await syncVendorAssets();
    console.log(`Vendor 同步完成：\n- supabase.min.js (sha256: ${supabaseHash})\n- spreadsheet-file-reader.min.js (sha256: ${sheetJsHash})`);
}
