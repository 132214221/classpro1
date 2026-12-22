import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { classifyImportBatch } from '../../backend/supabase/functions/_shared/workbook-import.ts';
import { createCatalogXls, sanitizeSpreadsheetCell } from '../../frontend/js/core/xls-export.mjs';
import { convertCourseWorkbook, renderCourseCatalogSql } from '../../scripts/import-course-workbook.mjs';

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
    '編號': '0001',
    '學期': '1151',
    '主開課教師姓名': '陳測試老師',
    '科目代碼(新碼全碼)': '221401200011A0',
    '系所': '資訊管理系日間部四技',
    '系所代碼': '22140',
    '核心四碼': '1200',
    '科目組別': '01',
    '年級': '1',
    '上課班組': 'A0',
    '科目中文名稱': '程式設計',
    '科目英文名稱': 'Programming',
    '授課教師姓名': '陳測試老師、李協同',
    '上課人數': '42',
    '男學生上課人數': '18',
    '女學生上課人數': '24',
    '學分數': '3',
    '上課週次': '全18週',
    '上課時數/週': '3',
    '課別代碼': '3',
    '課別名稱': '專業必修(系所)',
    '上課地點': 'F601',
    '上課星期': '2',
    '上課節次': '8,9,10',
    '課表備註': '需自備筆電上課',
    '課程中文摘要': '介紹程式邏輯與結構化開發。',
    '課程英文摘要': 'Introduction to structured programming.',
    '主開課教師代碼(舊碼)': 'T001',
    '科目代碼(舊碼)': 'OLD1200',
    '課表代碼(舊碼)': 'SCH01',
    '課表名稱(舊碼)': '資管一A',
    '授課教師代碼(舊碼)': 'T001,T002',
    ...overrides,
});

test('工作簿轉檔完整保留 32 欄課程細項，SQL 匯出正確跳脫單引號', () => {
    const bytes = buildWorkbookBuffer([sampleWorkbookRow({ '科目中文名稱': "O'Reilly 程式設計" })]);
    const doc = convertCourseWorkbook(bytes);
    assert.equal(doc.courses.length, 1);
    assert.equal(doc.departments['22140'], '資訊管理系日間部四技');

    const c = doc.courses[0];
    assert.equal(c.sourceSerial, '0001');
    assert.equal(c.mainTeacher, '陳測試老師');
    assert.equal(c.teachers, '陳測試老師、李協同');
    assert.equal(c.enrollmentTotal, 42);
    assert.equal(c.enrollmentMale, 18);
    assert.equal(c.enrollmentFemale, 24);
    assert.equal(c.remarks, '需自備筆電上課');
    assert.equal(c.chineseSummary, '介紹程式邏輯與結構化開發。');
    assert.equal(c.englishSummary, 'Introduction to structured programming.');
    assert.equal(c.oldMainTeacherCode, 'T001');
    assert.equal(c.oldSubjectCode, 'OLD1200');
    assert.equal(c.oldScheduleCode, 'SCH01');
    assert.equal(c.oldScheduleName, '資管一A');
    assert.equal(c.oldTeacherCodes, 'T001,T002');

    const sqlText = renderCourseCatalogSql(doc);
    assert.match(sqlText, /O''Reilly 程式設計/u);
    assert.match(sqlText, /陳測試老師/u);
    assert.match(sqlText, /需自備筆電上課/u);
});

test('批次匯入預覽支援 32 欄欄位並分類 insert/update/skip/error，同時攔截未知欄位與試算表公式字元', () => {
    const { classified, summary } = classifyImportBatch({
        rows: [
            {
                semester: '1151', fullCode: 'NEW001-01', code: 'NEW1', section: '01',
                departmentCode: '22140', departmentName: '資訊管理系日間部四技',
                name: '新開課程', englishName: 'New Course', grade: '1', classGroup: 'A0',
                typeCode: '3', type: '專業必修(系所)', credits: 2, hours: 2, closed: false, meetings: [],
                sourceSerial: '0099', mainTeacher: '王老師', teachers: '王老師',
                enrollmentTotal: 35, enrollmentMale: 15, enrollmentFemale: 20,
                remarks: '實作課程', chineseSummary: '中文摘要內容', englishSummary: 'English summary',
                oldSubjectCode: 'OLD99',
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
                name: '含未知欄位列', '未知自訂欄位': 'extra', grade: '1', classGroup: 'A0',
                typeCode: '3', type: '專業必修(系所)', credits: 2, hours: 2, closed: false, meetings: [],
            },
        ],
        existingCourseKeys: new Set(['1151:EXIST-01']),
        existingDepartments: new Map([['22140', '資訊管理系日間部四技']]),
    });

    assert.deepEqual(summary, { total: 5, insert: 1, update: 1, skip: 1, error: 2 });
    assert.equal(classified[0].payload.mainTeacher, '王老師');
    assert.equal(classified[0].payload.remarks, '實作課程');
    assert.equal(classified[3].action, 'error');
    assert.match(classified[3].errorMessage, /公式字元/u);
    assert.equal(classified[4].action, 'error');
    assert.match(classified[4].errorMessage, /不支援的欄位/u);
});

test('XLS 匯出完整包含 32 欄課程細項並防禦公式注入前綴', () => {
    assert.equal(sanitizeSpreadsheetCell('=1+1'), "'=1+1");
    assert.equal(sanitizeSpreadsheetCell('+SUM(A1)'), "'+SUM(A1)");
    assert.equal(sanitizeSpreadsheetCell('0001'), '0001');

    const bytes = createCatalogXls({
        courses: [{
            source_serial: '0007',
            semester: '1151',
            main_teacher: '王大明',
            full_code: '221401200011A0',
            department_name: '資訊管理系日間部四技',
            department_code: '22140',
            course_code: '1200',
            section: '01',
            grade: '1',
            class_group: 'A0',
            course_name: '=測試課名',
            english_name: 'Course',
            teachers: '王大明、陳小華',
            enrollment_total: 40,
            enrollment_male: 18,
            enrollment_female: 22,
            credits: 3,
            hours: 3,
            course_type_code: '3',
            course_type: '專業必修(系所)',
            remarks: '=需分組報告',
            chinese_summary: '中文摘要內容',
            english_summary: 'English summary',
            old_main_teacher_code: 'T100',
            old_subject_code: 'OLD01',
            old_schedule_code: 'SCH1',
            old_schedule_name: '資管甲',
            old_teacher_codes: 'T100,T200',
            meetings: [{ weekday: 2, periods: [8, 9], periods_text: '8,9', weeks_text: '全18週', classroom: 'F601' }],
        }],
        spreadsheet,
    });

    const parsed = spreadsheet.read(bytes, { type: 'array' });
    const rows = spreadsheet.utils.sheet_to_json(parsed.Sheets['課程查詢'], { header: 1, defval: '' });
    assert.equal(rows[4].length, 32);
    assert.equal(rows[5][0], '0007');
    assert.equal(rows[5][2], '王大明');
    assert.equal(rows[5][4], '資訊管理系日間部四技');
    assert.equal(rows[5][10], "'=測試課名");
    assert.equal(rows[5][12], '王大明、陳小華');
    assert.equal(rows[5][13], '40');
    assert.equal(rows[5][24], "'=需分組報告");
    assert.equal(rows[5][25], '中文摘要內容');
    assert.equal(rows[5][31], 'T100,T200');
});
