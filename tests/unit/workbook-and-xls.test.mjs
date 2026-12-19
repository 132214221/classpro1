import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { classifyImportBatch } from '../../backend/supabase/functions/_shared/workbook-import.ts';
import { createCatalogXls, sanitizeSpreadsheetCell } from '../../frontend/js/core/xls-export.mjs';
import { convertCourseWorkbook, renderSanitizedSqlSeed } from '../../scripts/import-course-workbook.mjs';

const require = createRequire(import.meta.url);
const spreadsheet = require('../../frontend/assets/vendor/spreadsheet-file-reader.min.js');

function buildWorkbookBuffer(rows, sheetName = '課程查詢') {
    const headers = Object.keys(rows[0]);
    const book = spreadsheet.utils.book_new();
    const sheet = spreadsheet.utils.aoa_to_sheet([headers, ...rows.map(r => headers.map(h => r[h]))]);
    spreadsheet.utils.book_append_sheet(book, sheet, sheetName);
    return spreadsheet.write(book, { bookType: 'xlsx', type: 'buffer' });
}

const sampleWorkbookRow = (overrides = {}) => ({
    '學期': '1151',
    '科目代碼(新碼全碼)': '221401200011A0',
    '系所': '資訊管理系日間部四技',
    '系所代碼': '22140',
    '核心四碼': '1200',
    '科目組別': '01',
    '年級': '1',
    '上課班組': 'A0',
    '科目中文名稱': '程式設計',
    '科目英文名稱': 'Programming',
    '學分數': '3',
    '上課時數/週': '3',
    '課別代碼': '3',
    '課別名稱': '專業必修(系所)',
    '上課星期': '2',
    '上課節次': '8,9,10',
    '上課週次': '全18週',
    '上課地點': 'F601',
    '主開課教師姓名': '秘密教師甲',
    '男學生上課人數': '25',
    '課表備註': '內部備註不應外洩',
    ...overrides,
});

test('工作簿轉檔僅取 18 欄公開資料，絕不洩漏教師姓名、人數或備註，SQL 匯出正確跳脫單引號', () => {
    const bytes = buildWorkbookBuffer([sampleWorkbookRow({ '科目中文名稱': "O'Reilly 程式設計" })]);
    const doc = convertCourseWorkbook(bytes);
    assert.equal(doc.courses.length, 1);
    assert.equal(doc.departments['22140'], '資訊管理系日間部四技');

    const jsonText = JSON.stringify(doc);
    assert.doesNotMatch(jsonText, /秘密教師甲|內部備註不應外洩/u);

    const sqlText = renderSanitizedSqlSeed(doc);
    assert.match(sqlText, /O''Reilly 程式設計/u);
    assert.doesNotMatch(sqlText, /秘密教師甲|內部備註不應外洩/u);
});

test('批次匯入預覽分類 insert/update/skip/error 且攔截非公開欄位與試算表公式字元', () => {
    const { classified, summary } = classifyImportBatch({
        rows: [
            {
                semester: '1151', fullCode: 'NEW001-01', code: 'NEW1', section: '01',
                departmentCode: '22140', departmentName: '資訊管理系日間部四技',
                name: '新開課程', englishName: 'New Course', grade: '1', classGroup: 'A0',
                typeCode: '3', type: '專業必修(系所)', credits: 2, hours: 2, closed: false, meetings: [],
            },
            {
                semester: '1151', fullCode: 'EXIST-01', code: 'EX01', section: '01',
                departmentCode: '22140', departmentName: '資訊管理系日間部四技',
                name: '既有課程更新', englishName: '', grade: '1', classGroup: 'A0',
                typeCode: '7', type: '專業選修(系所)', credits: 2, hours: 2, closed: false, meetings: [],
            },
            {
                semester: '1151', fullCode: 'NEW001-01', code: 'NEW1', section: '01',
                departmentCode: '22140', departmentName: '資訊管理系日間部四技',
                name: '重複列', englishName: '', grade: '1', classGroup: 'A0',
                typeCode: '3', type: '專業必修(系所)', credits: 2, hours: 2, closed: false, meetings: [],
            },
            {
                semester: '1151', fullCode: 'BAD001-01', code: 'BAD1', section: '01',
                departmentCode: '22140', departmentName: '資訊管理系日間部四技',
                name: '=CMD()', englishName: '', grade: '1', classGroup: 'A0',
                typeCode: '3', type: '專業必修(系所)', credits: 2, hours: 2, closed: false, meetings: [],
            },
            {
                semester: '1151', fullCode: 'BAD002-01', code: 'BAD2', section: '01',
                departmentCode: '22140', departmentName: '資訊管理系日間部四技',
                name: '含個資列', '主開課教師姓名': '老師', grade: '1', classGroup: 'A0',
                typeCode: '3', type: '專業必修(系所)', credits: 2, hours: 2, closed: false, meetings: [],
            },
        ],
        existingCourseKeys: new Set(['1151:EXIST-01']),
        existingDepartments: new Map([['22140', '資訊管理系日間部四技']]),
    });

    assert.deepEqual(summary, { total: 5, insert: 1, update: 1, skip: 1, error: 2 });
    assert.equal(classified[3].action, 'error');
    assert.match(classified[3].errorMessage, /公式字元/u);
    assert.equal(classified[4].action, 'error');
    assert.match(classified[4].errorMessage, /非公開或敏感欄位/u);
});

test('XLS 匯出保留 31 欄結構與空白敏感欄並防禦公式注入前綴', () => {
    assert.equal(sanitizeSpreadsheetCell('=1+1'), "'=1+1");
    assert.equal(sanitizeSpreadsheetCell('+SUM(A1)'), "'+SUM(A1)");
    assert.equal(sanitizeSpreadsheetCell('0001'), '0001');

    const bytes = createCatalogXls({
        courses: [{
            semester: '1151',
            full_code: '221401200011A0',
            department_code: '22140',
            course_code: '1200',
            section: '01',
            grade: '1',
            class_group: 'A0',
            course_name: '=測試課名',
            english_name: 'Course',
            credits: 3,
            hours: 3,
            course_type_code: '3',
            course_type: '專業必修(系所)',
            meetings: [{ weekday: 2, periods: [8, 9], periods_text: '8,9', weeks_text: '全18週', classroom: 'F601' }],
        }],
        spreadsheet,
    });

    const parsed = spreadsheet.read(bytes, { type: 'array' });
    const rows = spreadsheet.utils.sheet_to_json(parsed.Sheets['課程查詢'], { header: 1, defval: '' });
    assert.equal(rows[4].length, 31);
    assert.equal(rows[5][2], ''); // 主開課教師姓名欄空白
    assert.equal(rows[5][9], "'=測試課名");
});
