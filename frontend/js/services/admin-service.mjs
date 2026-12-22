import {
    DAYS_PER_WEEK,
    PERIODS_PER_DAY,
    parseIndexRangeList,
    parseWorkbookWeeks,
} from '../core/course-schema.mjs';
import { COURSE_XLS_TEMPLATE } from '../core/xls-template.mjs';
import { apiRequest } from './api-client.mjs';

const MAX_EXCEL_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMPORT_ROWS = 500;

function parseCount(value) {
    const str = String(value ?? '').trim();
    if (!str) return 0;
    const num = Number(str);
    return Number.isInteger(num) && num >= 0 ? num : 0;
}

export function createImportTemplateXls(spreadsheet) {
    if (!spreadsheet?.utils) throw new Error('試算表元件尚未載入，請重試。');
    const sampleRow = [
        '0001', '1152', '王大明', '221409999011A0', '資訊管理系日間部四技', '22140', '9999', '01',
        '1', 'A0', '範例課程名稱', 'Sample Course', '王大明',
        '45', '20', '25', '2', '全18週', '2.00',
        '7', '專業選修(系所)', 'F601', '2', '3,4',
        '修課限制或課堂備註範例', '課程中文摘要內容', 'Course English summary',
        '0001', 'OLD9999', 'OLD221', '資管範例', '0001',
    ];
    const book = spreadsheet.utils.book_new();
    const sheet = spreadsheet.utils.aoa_to_sheet([COURSE_XLS_TEMPLATE.columns, sampleRow]);
    spreadsheet.utils.book_append_sheet(book, sheet, '課程查詢');
    return spreadsheet.write(book, { bookType: 'xlsx', type: 'array' });
}

export function parseAdminSpreadsheetFile(bytes, spreadsheet) {
    if (!spreadsheet?.read) {
        throw new Error('試算表解析元件未載入，請重新整理網頁。');
    }
    if (bytes.byteLength > MAX_EXCEL_FILE_BYTES) {
        throw new Error('線上匯入檔案上限為 2 MB（大量全校資料請使用離線匯入腳本）。');
    }
    const workbook = spreadsheet.read(bytes, { cellHTML: false, cellText: false });
    const sheetName = workbook.Sheets?.['課程查詢'] ? '課程查詢' : workbook.SheetNames?.[0];
    const sheet = sheetName ? workbook.Sheets?.[sheetName] : null;
    if (!sheet) throw new Error('工作簿缺少可讀取的工作表。');
    const rawRows = spreadsheet.utils.sheet_to_json(sheet, { defval: '' });
    if (!rawRows.length) throw new Error('工作表沒有課程資料列。');
    if (rawRows.length > MAX_IMPORT_ROWS) {
        throw new Error(`單次線上預覽上限為 ${MAX_IMPORT_ROWS} 筆資料列。`);
    }

    const grouped = new Map();
    for (const row of rawRows) {
        const semester = String(row['學期'] ?? row.semester ?? '').trim();
        const fullCode = String(row['科目代碼(新碼全碼)'] ?? row.fullCode ?? '').trim().toUpperCase();
        const key = `${semester}:${fullCode}`;
        const existing = grouped.get(key) ?? {
            semester,
            fullCode,
            code: String(row['核心四碼'] ?? row.code ?? '').trim().toUpperCase(),
            section: String(row['科目組別'] ?? row.section ?? '').trim(),
            departmentCode: String(row['系所代碼'] ?? row.departmentCode ?? '').trim().toUpperCase(),
            departmentName: String(row['系所'] ?? row.departmentName ?? '').trim(),
            name: String(row['科目中文名稱'] ?? row.name ?? '').trim(),
            englishName: String(row['科目英文名稱'] ?? row.englishName ?? '').trim(),
            grade: String(row['年級'] ?? row.grade ?? '').trim(),
            classGroup: String(row['上課班組'] ?? row.classGroup ?? '').trim(),
            typeCode: String(row['課別代碼'] ?? row.typeCode ?? '').trim(),
            type: String(row['課別名稱'] ?? row.type ?? '').trim(),
            credits: Number(row['學分數'] ?? row.credits ?? 0),
            hours: Number(row['上課時數/週'] ?? row.hours ?? 0),
            sourceSerial: String(row['編號'] ?? row.sourceSerial ?? '').trim(),
            mainTeacher: String(row['主開課教師姓名'] ?? row.mainTeacher ?? '').trim(),
            teachers: String(row['授課教師姓名'] ?? row.teachers ?? '').trim(),
            enrollmentTotal: parseCount(row['上課人數'] ?? row.enrollmentTotal),
            enrollmentMale: parseCount(row['男學生上課人數'] ?? row.enrollmentMale),
            enrollmentFemale: parseCount(row['女學生上課人數'] ?? row.enrollmentFemale),
            remarks: String(row['課表備註'] ?? row.remarks ?? '').trim(),
            chineseSummary: String(row['課程中文摘要'] ?? row.chineseSummary ?? '').trim(),
            englishSummary: String(row['課程英文摘要'] ?? row.englishSummary ?? '').trim(),
            oldMainTeacherCode: String(row['主開課教師代碼(舊碼)'] ?? row.oldMainTeacherCode ?? '').trim(),
            oldSubjectCode: String(row['科目代碼(舊碼)'] ?? row.oldSubjectCode ?? '').trim(),
            oldScheduleCode: String(row['課表代碼(舊碼)'] ?? row.oldScheduleCode ?? '').trim(),
            oldScheduleName: String(row['課表名稱(舊碼)'] ?? row.oldScheduleName ?? '').trim(),
            oldTeacherCodes: String(row['授課教師代碼(舊碼)'] ?? row.oldTeacherCodes ?? '').trim(),
            closed: false,
            meetings: [],
        };

        const day = Number(row['上課星期'] ?? row.weekday ?? 0);
        const periodsRaw = String(row['上課節次'] ?? row.periods ?? '').trim();
        const weeksRaw = String(row['上課週次'] ?? row.weeks ?? '').trim();
        const room = String(row['上課地點'] ?? row.classroom ?? '').trim();

        if (day >= 1 && day <= DAYS_PER_WEEK && periodsRaw) {
            const periods = parseIndexRangeList(periodsRaw.normalize('NFKC'), PERIODS_PER_DAY, '上課節次');
            const weeks = weeksRaw ? parseWorkbookWeeks(weeksRaw) : null;
            existing.meetings.push({
                weekday: day,
                periods,
                periods_text: periodsRaw,
                weeks,
                weeks_text: weeksRaw || '未公告週次',
                classroom: room,
            });
        }
        grouped.set(key, existing);
    }
    return [...grouped.values()];
}

export function parseTranscriptCsv(csvText) {
    const lines = String(csvText ?? '').split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
    if (!lines.length) throw new Error('請貼上或選擇至少一筆修課紀錄。');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const cols = lines[i].split(',').map(c => c.trim());
        if (i === 0 && cols[0] === '學期') continue;
        if (cols.length < 4) {
            throw new Error(`第 ${i + 1} 行欄位不足（格式：學期,科目代碼,課程名稱,學分[,修別,分類,成績,狀態]）。`);
        }
        const [semester, course_code, course_name, creditsRaw, typeRaw, catRaw, gradeRaw, statusRaw] = cols;
        const course_type = typeRaw === 'elective' || typeRaw === '選修' ? 'elective' : 'required';
        const defaultCat = course_type === 'required' ? 'major_required' : 'major_elective';
        const status = statusRaw === 'failed' || statusRaw === '未通過' ? 'failed' : 'passed';
        out.push({
            semester,
            course_code: course_code.toUpperCase(),
            course_name,
            credits: Number(creditsRaw),
            course_type,
            course_category: catRaw || defaultCat,
            grade: gradeRaw ?? '',
            status,
        });
    }
    if (!out.length) throw new Error('沒有可匯入的修課紀錄資料列。');
    return out;
}

export const adminListCourses = (params, signal) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.semester) qs.set('semester', params.semester);
    if (params.state) qs.set('state', params.state);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return apiRequest(`/admin/courses?${qs.toString()}`, { requireAuth: true, signal });
};

export const adminCreateCourse = payload =>
    apiRequest('/admin/courses', { method: 'POST', requireAuth: true, body: payload });

export const adminUpdateCourse = (id, payload) =>
    apiRequest(`/admin/courses/${encodeURIComponent(id)}`, { method: 'PATCH', requireAuth: true, body: payload });

export const adminArchiveCourse = (id, archived, version) =>
    apiRequest(`/admin/courses/${encodeURIComponent(id)}/${archived ? 'archive' : 'restore'}`, {
        method: 'POST', requireAuth: true, body: { version },
    });

export const adminExportCatalog = () =>
    apiRequest('/admin/catalog/export', { requireAuth: true });

export const adminPreviewImport = rows =>
    apiRequest('/admin/imports', { method: 'POST', requireAuth: true, body: { rows } });

export const adminCommitImport = batchId =>
    apiRequest(`/admin/imports/${encodeURIComponent(batchId)}/commit`, { method: 'POST', requireAuth: true, body: {} });

export const adminListUsers = (params = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.role) qs.set('role', params.role);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return apiRequest(`/admin/users?${qs.toString()}`, { requireAuth: true });
};

export const adminCreateStudentAccount = payload =>
    apiRequest('/admin/students', { method: 'POST', requireAuth: true, body: payload });

export const adminUpdateStudentProfile = (studentId, payload) =>
    apiRequest(`/admin/students/${encodeURIComponent(studentId)}`, { method: 'PATCH', requireAuth: true, body: payload });

export const adminListStudentCompleted = studentId =>
    apiRequest(`/admin/students/${encodeURIComponent(studentId)}/completed-courses`, { requireAuth: true });

export const adminAddCompletedCourse = (studentId, payload) =>
    apiRequest(`/admin/students/${encodeURIComponent(studentId)}/completed-courses`, {
        method: 'POST', requireAuth: true, body: payload,
    });

export const adminUpdateCompletedCourse = (recordId, payload) =>
    apiRequest(`/admin/completed-courses/${encodeURIComponent(recordId)}`, {
        method: 'PATCH', requireAuth: true, body: payload,
    });

export const adminVoidCompletedCourse = (recordId, voidReason, version) =>
    apiRequest(`/admin/completed-courses/${encodeURIComponent(recordId)}`, {
        method: 'DELETE', requireAuth: true, body: { void_reason: voidReason, version },
    });

export const adminListGraduationRequirements = (departmentId = '') =>
    apiRequest(`/admin/graduation-requirements${departmentId ? `?departmentId=${encodeURIComponent(departmentId)}` : ''}`, {
        requireAuth: true,
    });

export const adminCreateGraduationRequirement = payload =>
    apiRequest('/admin/graduation-requirements', { method: 'POST', requireAuth: true, body: payload });

export const adminUpdateGraduationRequirement = (id, payload) =>
    apiRequest(`/admin/graduation-requirements/${encodeURIComponent(id)}`, {
        method: 'PATCH', requireAuth: true, body: payload,
    });

export const adminListAuditLogs = (page = 1, pageSize = 20) =>
    apiRequest(`/admin/audit-logs?page=${page}&pageSize=${pageSize}`, { requireAuth: true });
