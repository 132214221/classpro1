import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { countBySemester } from '../frontend/js/core/course-schema.mjs';
import { COURSE_XLS_TEMPLATE } from '../frontend/js/core/xls-template.mjs';
import { publishedCourses, validateCatalogDocument } from '../frontend/js/core/catalog-validator.mjs';

export function validateCatalogSnapshot(catalog, legacyCourses = []) {
    validateCatalogDocument(catalog);
    if (!catalog.departments || !Object.keys(catalog.departments).length) {
        throw new Error('發佈目錄缺少系所名稱對照。');
    }
    if (!isDeepStrictEqual(catalog.excel, COURSE_XLS_TEMPLATE)) {
        throw new Error('XLS 範本必須保留完整 32 欄及欄寬配置。');
    }
    const ids = new Set(catalog.courses.map(({ id }) => id));
    if (legacyCourses.some(({ id }) => !ids.has(id))) {
        throw new Error('發佈目錄缺少原班別 ID；若不再提供查詢，請下架，不要刪除。');
    }
    const bySemester = countBySemester(catalog.courses);
    if (catalog.stats && !isDeepStrictEqual(catalog.stats.bySemester, bySemester)) {
        throw new Error('目錄的學期統計與實際班別數不符。');
    }
    return {
        totalCourses: catalog.courses.length,
        publishedCount: publishedCourses(catalog.courses).length,
        departmentCount: Object.keys(catalog.departments).length,
        bySemester,
    };
}

async function main(args) {
    if (args.length !== 1) {
        throw new Error('用法：node scripts/validate-catalog.mjs <待驗證的課程 JSON 路徑>');
    }
    const raw = await readFile(args[0], 'utf8');
    const summary = validateCatalogSnapshot(JSON.parse(raw));
    console.log(
        `課程目錄驗證通過：共 ${summary.totalCourses} 班（公開 ${summary.publishedCount} 班）、${summary.departmentCount} 系所；`
        + `學期分布：${Object.entries(summary.bySemester).map(([k, v]) => `${k}=${v}`).join('、')}`,
    );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    try { await main(process.argv.slice(2)); }
    catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
