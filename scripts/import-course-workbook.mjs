import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const spreadsheet = require('../frontend/assets/vendor/spreadsheet-file-reader.min.js');
import {
    DAYS_PER_WEEK,
    PERIODS_PER_DAY,
    buildCourseKey,
    countBySemester,
    parseIndexRangeList,
    parseWorkbookWeeks,
} from '../frontend/js/core/course-schema.mjs';
import { createEmptyCatalogDocument, validateCatalogDocument } from '../frontend/js/core/catalog-validator.mjs';

const COURSE_SHEET = '課程查詢';
const REQUIRED_COLUMNS = Object.entries({
    semester: '學期',
    fullCode: '科目代碼(新碼全碼)',
    departmentName: '系所',
    departmentCode: '系所代碼',
    code: '核心四碼',
    section: '科目組別',
    grade: '年級',
    classGroup: '上課班組',
    name: '科目中文名稱',
    englishName: '科目英文名稱',
    credits: '學分數',
    hours: '上課時數/週',
    typeCode: '課別代碼',
    type: '課別名稱',
    day: '上課星期',
    periodsText: '上課節次',
    weeksText: '上課週次',
    room: '上課地點',
});

const OPTIONAL_COLUMNS = Object.entries({
    sourceSerial: '編號',
    mainTeacher: '主開課教師姓名',
    teachers: '授課教師姓名',
    enrollmentTotal: '上課人數',
    enrollmentMale: '男學生上課人數',
    enrollmentFemale: '女學生上課人數',
    remarks: '課表備註',
    chineseSummary: '課程中文摘要',
    englishSummary: '課程英文摘要',
    oldMainTeacherCode: '主開課教師代碼(舊碼)',
    oldSubjectCode: '科目代碼(舊碼)',
    oldScheduleCode: '課表代碼(舊碼)',
    oldScheduleName: '課表名稱(舊碼)',
    oldTeacherCodes: '授課教師代碼(舊碼)',
});

const { decode_range: decodeRange, encode_cell: encodeCell } = spreadsheet.utils;

function requireInput(condition, message) {
    if (!condition) throw new TypeError(message);
}

function readSheet(bytes) {
    let workbook;
    try {
        workbook = spreadsheet.read(bytes, { sheets: COURSE_SHEET, cellHTML: false, cellText: false });
    } catch (error) {
        throw new TypeError('無法解析課程工作簿。', { cause: error });
    }
    const sheet = workbook.Sheets?.[COURSE_SHEET];
    requireInput(sheet?.['!ref'], '工作簿缺少有資料的「課程查詢」工作表。');
    return sheet;
}

function workbookColumns(sheet, range) {
    const requested = new Set([
        ...REQUIRED_COLUMNS.map(([, heading]) => heading),
        ...OPTIONAL_COLUMNS.map(([, heading]) => heading),
    ]);
    const indexes = new Map();
    for (let c = range.s.c; c <= range.e.c; c++) {
        const heading = sheet[encodeCell({ r: range.s.r, c })]?.v;
        if (!requested.has(heading)) continue;
        requireInput(!indexes.has(heading), `工作表欄位「${heading}」重複。`);
        indexes.set(heading, c);
    }
    const required = REQUIRED_COLUMNS.map(([key, heading]) => {
        requireInput(indexes.has(heading), `工作表缺少「${heading}」欄位。`);
        return { key, heading, c: indexes.get(heading) };
    });
    const optional = OPTIONAL_COLUMNS
        .filter(([, heading]) => indexes.has(heading))
        .map(([key, heading]) => ({ key, heading, c: indexes.get(heading) }));
    return [...required, ...optional];
}

function readCell(cell, heading) {
    requireInput(cell?.t !== 'e' && !cell?.f && !cell?.F, `欄位「${heading}」含公式或錯誤值。`);
    const value = cell?.v;
    if (value == null) return '';
    const numeric = Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
    requireInput(typeof value === 'string' || numeric, `欄位「${heading}」不是可辨識的文字或數字。`);
    return String(value).trim();
}

function decimal(text, heading) {
    const value = Number(text);
    requireInput(/^\d+(?:\.\d+)?$/u.test(text) && Number.isFinite(value), `欄位「${heading}」須為非負數字。`);
    return value;
}

function integerCount(text, heading) {
    if (!text) return 0;
    const value = Number(text);
    requireInput(/^\d+$/u.test(text) && Number.isSafeInteger(value) && value >= 0, `欄位「${heading}」須為非負整數。`);
    return value;
}

function parseMeeting({ day, periodsText, weeksText, room }) {
    if (![day, periodsText, weeksText, room].some(Boolean)) return null;
    const weekday = Number(day);
    requireInput(/^\d+$/u.test(day) && weekday >= 1 && weekday <= DAYS_PER_WEEK, '欄位「上課星期」須為有效星期。');
    const periods = parseIndexRangeList(periodsText.normalize('NFKC'), PERIODS_PER_DAY, '上課節次');
    return { day: weekday, periods, periodsText, weeks: parseWorkbookWeeks(weeksText), weeksText, room };
}

function collectCourse(groups, departments, row) {
    const meeting = parseMeeting(row);
    const {
        departmentName, day, periodsText, weeksText, room, credits, hours,
        sourceSerial, enrollmentTotal, enrollmentMale, enrollmentFemale,
        ...fields
    } = row;
    requireInput(departmentName, '欄位「系所」不得空白。');
    const code = fields.departmentCode;
    requireInput(!departments.has(code) || departments.get(code) === departmentName, '同一系所代碼對應不同名稱。');
    departments.set(code, departmentName);

    const id = buildCourseKey(fields.semester, fields.fullCode);
    const course = {
        id,
        ...fields,
        credits: decimal(credits, '學分數'),
        hours: decimal(hours, '上課時數/週'),
        ...(sourceSerial !== undefined ? { sourceSerial } : {}),
        ...(enrollmentTotal !== undefined ? { enrollmentTotal: integerCount(enrollmentTotal, '上課人數') } : {}),
        ...(enrollmentMale !== undefined ? { enrollmentMale: integerCount(enrollmentMale, '男學生上課人數') } : {}),
        ...(enrollmentFemale !== undefined ? { enrollmentFemale: integerCount(enrollmentFemale, '女學生上課人數') } : {}),
    };

    const existing = groups.get(id);
    if (existing) {
        const coreKeys = [
            'semester', 'fullCode', 'departmentCode', 'code', 'section', 'grade',
            'classGroup', 'name', 'englishName', 'credits', 'hours', 'typeCode', 'type',
        ];
        requireInput(coreKeys.every(key => course[key] === existing.course[key]), '同一學期與班別全碼的課程欄位互相矛盾。');
        const mergeTextKeys = [
            'sourceSerial', 'mainTeacher', 'teachers', 'remarks', 'chineseSummary', 'englishSummary',
            'oldMainTeacherCode', 'oldSubjectCode', 'oldScheduleCode', 'oldScheduleName', 'oldTeacherCodes',
        ];
        for (const k of mergeTextKeys) {
            if (!existing.course[k] && course[k]) existing.course[k] = course[k];
        }
    }
    const entry = existing ?? { course: { ...course, closed: false, meetings: [] }, meetingKeys: new Set() };
    groups.set(id, entry);
    if (!meeting) return;
    const key = JSON.stringify([meeting.day, meeting.periods, meeting.weeks, meeting.room]);
    if (entry.meetingKeys.has(key)) return;
    entry.meetingKeys.add(key);
    entry.course.meetings.push(meeting);
}

function collectSheet(sheet) {
    const range = decodeRange(sheet['!ref']);
    const columns = workbookColumns(sheet, range);
    const groups = new Map();
    const departments = new Map();
    let incomingRows = 0;
    for (let r = range.s.r + 1; r <= range.e.r; r++) {
        try {
            const row = Object.fromEntries(columns.map(({ key, heading, c }) => [key, readCell(sheet[encodeCell({ r, c })], heading)]));
            if (!Object.values(row).some(Boolean)) continue;
            collectCourse(groups, departments, row);
            incomingRows++;
        } catch (error) {
            if (!(error instanceof TypeError)) throw error;
            throw new TypeError(`工作表第 ${r + 1} 列：${error.message}`, { cause: error });
        }
    }
    requireInput(incomingRows > 0, '「課程查詢」工作表沒有課程列。');
    return { groups, departments, incomingRows };
}

function preserveStatuses(groups, previousCourses) {
    let missing = 0;
    for (const previous of previousCourses) {
        const entry = groups.get(previous.id);
        if (!entry) { missing++; continue; }
        entry.course.closed = previous.closed;
        if (Object.hasOwn(previous, 'archived')) entry.course.archived = previous.archived;
    }
    requireInput(missing === 0, `工作簿缺少 ${missing} 個既有班別，不能保留 ID 與狀態。`);
}

export function convertCourseWorkbook(bytes, previous = createEmptyCatalogDocument()) {
    const { version, excel, courses: previousCourses } = validateCatalogDocument(previous);
    const { groups, departments, incomingRows } = collectSheet(readSheet(bytes));
    preserveStatuses(groups, previousCourses);
    const courses = [...groups.values()].map(({ course }) => course);
    return validateCatalogDocument({
        version,
        excel: structuredClone(excel),
        stats: { incomingRows, bySemester: countBySemester(courses) },
        departments: Object.fromEntries(departments),
        courses,
    });
}

function sqlLiteral(value) {
    if (value === null || value === undefined) return 'NULL';
    return `'${String(value).replace(/'/gu, "''")}'`;
}

function sqlSmallintArray(values) {
    if (values === null || values === undefined) return 'NULL';
    return `ARRAY[${values.map(n => Number(n)).join(',')}]::smallint[]`;
}

export function renderCourseCatalogSql(document) {
    validateCatalogDocument(document);
    const lines = [
        '-- =============================================================================',
        '-- 由 scripts/import-course-workbook.mjs 自動產生之完整課程 SQL 匯入檔',
        '-- 含全部 32 欄課程、教師、人數、課表備註、中英文摘要與舊碼資訊',
        '-- =============================================================================',
        'BEGIN;',
        '',
    ];

    for (const [code, name] of Object.entries(document.departments ?? {})) {
        lines.push(
            `INSERT INTO public.departments (department_code, department_name) VALUES (${sqlLiteral(code)}, ${sqlLiteral(name)}) `
            + 'ON CONFLICT (department_code) DO UPDATE SET department_name = EXCLUDED.department_name;',
        );
    }
    lines.push('');

    const subjectsSeen = new Set();
    for (const c of document.courses) {
        const canonical = `${c.code.toUpperCase()}:${c.name.trim().replace(/\s+/gu, ' ').toLowerCase()}`;
        if (!subjectsSeen.has(canonical)) {
            subjectsSeen.add(canonical);
            lines.push(
                'INSERT INTO public.course_subjects (canonical_key, course_code, course_name) '
                + `VALUES (${sqlLiteral(canonical)}, ${sqlLiteral(c.code)}, ${sqlLiteral(c.name)}) `
                + 'ON CONFLICT (canonical_key) DO UPDATE SET course_name = EXCLUDED.course_name;',
            );
        }
    }
    lines.push('');

    for (const c of document.courses) {
        const canonical = `${c.code.toUpperCase()}:${c.name.trim().replace(/\s+/gu, ' ').toLowerCase()}`;
        lines.push(
            'INSERT INTO public.courses ('
            + 'course_key, semester, full_code, course_code, section, course_name, english_name, '
            + 'department_id, subject_id, credits, hours, course_type_code, course_type, grade, class_group, is_closed, is_archived, '
            + 'source_serial, main_teacher, teachers, enrollment_total, enrollment_male, enrollment_female, '
            + 'remarks, chinese_summary, english_summary, old_main_teacher_code, old_subject_code, old_schedule_code, old_schedule_name, old_teacher_codes'
            + ') SELECT '
            + `${sqlLiteral(c.id)}, ${sqlLiteral(c.semester)}, ${sqlLiteral(c.fullCode)}, ${sqlLiteral(c.code)}, `
            + `${sqlLiteral(c.section)}, ${sqlLiteral(c.name)}, ${sqlLiteral(c.englishName)}, `
            + `(SELECT id FROM public.departments WHERE department_code = ${sqlLiteral(c.departmentCode)}), `
            + `(SELECT id FROM public.course_subjects WHERE canonical_key = ${sqlLiteral(canonical)}), `
            + `${Number(c.credits)}, ${Number(c.hours)}, ${sqlLiteral(c.typeCode)}, ${sqlLiteral(c.type)}, `
            + `${sqlLiteral(c.grade)}, ${sqlLiteral(c.classGroup)}, ${Boolean(c.closed)}, ${Boolean(c.archived)}, `
            + `${sqlLiteral(c.sourceSerial ?? '')}, ${sqlLiteral(c.mainTeacher ?? '')}, ${sqlLiteral(c.teachers ?? '')}, `
            + `${Number(c.enrollmentTotal ?? 0)}, ${Number(c.enrollmentMale ?? 0)}, ${Number(c.enrollmentFemale ?? 0)}, `
            + `${sqlLiteral(c.remarks ?? '')}, ${sqlLiteral(c.chineseSummary ?? '')}, ${sqlLiteral(c.englishSummary ?? '')}, `
            + `${sqlLiteral(c.oldMainTeacherCode ?? '')}, ${sqlLiteral(c.oldSubjectCode ?? '')}, `
            + `${sqlLiteral(c.oldScheduleCode ?? '')}, ${sqlLiteral(c.oldScheduleName ?? '')}, ${sqlLiteral(c.oldTeacherCodes ?? '')} `
            + 'ON CONFLICT (course_key) DO UPDATE SET '
            + 'course_code = EXCLUDED.course_code, section = EXCLUDED.section, course_name = EXCLUDED.course_name, '
            + 'english_name = EXCLUDED.english_name, department_id = EXCLUDED.department_id, subject_id = EXCLUDED.subject_id, '
            + 'credits = EXCLUDED.credits, hours = EXCLUDED.hours, course_type_code = EXCLUDED.course_type_code, '
            + 'course_type = EXCLUDED.course_type, grade = EXCLUDED.grade, class_group = EXCLUDED.class_group, '
            + 'source_serial = EXCLUDED.source_serial, main_teacher = EXCLUDED.main_teacher, teachers = EXCLUDED.teachers, '
            + 'enrollment_total = EXCLUDED.enrollment_total, enrollment_male = EXCLUDED.enrollment_male, enrollment_female = EXCLUDED.enrollment_female, '
            + 'remarks = EXCLUDED.remarks, chinese_summary = EXCLUDED.chinese_summary, english_summary = EXCLUDED.english_summary, '
            + 'old_main_teacher_code = EXCLUDED.old_main_teacher_code, old_subject_code = EXCLUDED.old_subject_code, '
            + 'old_schedule_code = EXCLUDED.old_schedule_code, old_schedule_name = EXCLUDED.old_schedule_name, old_teacher_codes = EXCLUDED.old_teacher_codes;',
        );

        lines.push(`DELETE FROM public.course_meetings WHERE course_id = (SELECT id FROM public.courses WHERE course_key = ${sqlLiteral(c.id)});`);
        for (const m of c.meetings) {
            lines.push(
                'INSERT INTO public.course_meetings (course_id, weekday, periods, periods_text, weeks, weeks_text, classroom) '
                + `SELECT id, ${Number(m.day)}, ${sqlSmallintArray(m.periods)}, ${sqlLiteral(m.periodsText)}, `
                + `${sqlSmallintArray(m.weeks)}, ${sqlLiteral(m.weeksText)}, ${sqlLiteral(m.room)} `
                + `FROM public.courses WHERE course_key = ${sqlLiteral(c.id)};`,
            );
        }
    }

    lines.push('COMMIT;');
    return `${lines.join('\n')}\n`;
}

async function readInput(path, label) {
    try { return await readFile(path); }
    catch (error) { throw new Error(`無法讀取${label}（${error.code ?? '讀取失敗'}）。`, { cause: error }); }
}

function parseJson(bytes) {
    try { return JSON.parse(bytes.toString('utf8')); }
    catch (error) { throw new TypeError('既有目錄不是有效的 JSON。', { cause: error }); }
}

async function main(args) {
    if (args.length < 3 || args.length > 4) {
        throw new Error('用法：\n  node scripts/import-course-workbook.mjs --json <工作簿.xlsx> <輸出.json> [既有目錄.json]\n  node scripts/import-course-workbook.mjs --sql <工作簿.xlsx> <輸出.sql> [既有目錄.json]');
    }
    const [mode, workbookPath, outputPath, previousPath] = args;
    if (!['--json', '--sql'].includes(mode)) throw new Error('模式須為 --json 或 --sql');
    const workbookBytes = await readInput(workbookPath, '工作簿');
    const previous = previousPath ? parseJson(await readInput(previousPath, '既有目錄')) : createEmptyCatalogDocument();
    const document = convertCourseWorkbook(workbookBytes, previous);
    const content = mode === '--sql'
        ? renderCourseCatalogSql(document)
        : `${JSON.stringify(document, null, 2)}\n`;

    await mkdir(dirname(outputPath), { recursive: true });
    try {
        await writeFile(outputPath, content, { flag: 'wx' });
    } catch (error) {
        if (error.code === 'EEXIST') throw new Error('輸出檔已存在，不覆寫任何檔案。', { cause: error });
        throw new Error(`無法寫入輸出（${error.code ?? '寫入失敗'}）。`, { cause: error });
    }
    console.log(`已安全轉換 ${document.stats.incomingRows} 列為 ${document.courses.length} 個班別、${Object.keys(document.departments).length} 個系所（模式：${mode}）。`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    try { await main(process.argv.slice(2)); }
    catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
