import {
    COURSE_CODE_PATTERN,
    DEPARTMENT_CODE_PATTERN,
    TERM_PATTERN,
    assertNoUnknownKeys,
    optionalText,
    parseCredits,
    parseMeetingList,
    requireCourseCode,
    requireTerm,
    requireText,
} from './validation.ts';

export const MAX_IMPORT_ROWS = 500;

export interface ImportRowInput {
    semester: string;
    fullCode: string;
    code: string;
    section: string;
    departmentCode: string;
    departmentName: string;
    name: string;
    englishName: string;
    grade: string;
    classGroup: string;
    typeCode: string;
    type: string;
    credits: number;
    hours: number;
    closed: boolean;
    meetings: ReturnType<typeof parseMeetingList>;
    sourceSerial: string;
    mainTeacher: string;
    teachers: string;
    enrollmentTotal: number;
    enrollmentMale: number;
    enrollmentFemale: number;
    remarks: string;
    chineseSummary: string;
    englishSummary: string;
    oldMainTeacherCode: string;
    oldSubjectCode: string;
    oldScheduleCode: string;
    oldScheduleName: string;
    oldTeacherCodes: string;
}

export interface ClassifiedImportRow {
    rowNo: number;
    action: 'insert' | 'update' | 'skip' | 'error';
    courseKey: string;
    payload: ImportRowInput | null;
    errorCode: string | null;
    errorMessage: string | null;
}

const ALLOWED_ROW_KEYS = new Set([
    'semester', 'fullCode', 'code', 'section', 'departmentCode', 'departmentName',
    'name', 'englishName', 'grade', 'classGroup', 'typeCode', 'type',
    'credits', 'hours', 'closed', 'meetings',
    'sourceSerial', 'mainTeacher', 'teachers',
    'enrollmentTotal', 'enrollmentMale', 'enrollmentFemale',
    'remarks', 'chineseSummary', 'englishSummary',
    'oldMainTeacherCode', 'oldSubjectCode', 'oldScheduleCode', 'oldScheduleName', 'oldTeacherCodes',
]);

function parseNonNegInt(value: unknown, label: string): number {
    if (value === undefined || value === null || String(value).trim() === '') return 0;
    const num = Number(value);
    if (!Number.isInteger(num) || num < 0 || num > 10_000) {
        throw new Error(`${label}須為 0 至 10,000 的整數`);
    }
    return num;
}

function validateSingleImportRow(raw: unknown): ImportRowInput {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('資料列格式須為物件');
    }
    const obj = raw as Record<string, unknown>;
    assertNoUnknownKeys(obj, ALLOWED_ROW_KEYS, '匯入列');

    const semester = requireTerm(obj.semester, 'semester');
    if (!TERM_PATTERN.test(semester)) throw new Error('學期格式不符');
    const fullCode = requireCourseCode(obj.fullCode, 'fullCode', 24);
    if (!COURSE_CODE_PATTERN.test(fullCode)) throw new Error('班別全碼格式不符');
    const code = requireCourseCode(obj.code, 'code', 24);
    const departmentCode = String(obj.departmentCode ?? '').trim().toUpperCase();
    if (!DEPARTMENT_CODE_PATTERN.test(departmentCode)) {
        throw new Error('系所代碼須為五碼（如 22140 或 1D120）');
    }
    const departmentName = requireText(obj.departmentName, 'departmentName', 1, 120);
    const name = requireText(obj.name, 'name', 1, 120);
    const englishName = optionalText(obj.englishName, 'englishName', 200);
    const section = optionalText(obj.section, 'section', 24);
    const grade = requireText(obj.grade, 'grade', 1, 24);
    const classGroup = requireText(obj.classGroup, 'classGroup', 1, 24);
    const typeCode = requireText(obj.typeCode, 'typeCode', 1, 24);
    const type = requireText(obj.type, 'type', 1, 80);
    const credits = parseCredits(obj.credits, 'credits', true, 30);
    const hours = obj.hours === undefined ? 0 : parseCredits(obj.hours, 'hours', true, 60);
    const closed = Boolean(obj.closed);
    const meetings = obj.meetings === undefined ? [] : parseMeetingList(obj.meetings);

    const sourceSerial = optionalText(obj.sourceSerial, 'sourceSerial', 24);
    const mainTeacher = optionalText(obj.mainTeacher, 'mainTeacher', 120);
    const teachers = optionalText(obj.teachers, 'teachers', 1000);
    const enrollmentTotal = parseNonNegInt(obj.enrollmentTotal, '上課人數');
    const enrollmentMale = parseNonNegInt(obj.enrollmentMale, '男學生上課人數');
    const enrollmentFemale = parseNonNegInt(obj.enrollmentFemale, '女學生上課人數');
    const remarks = optionalText(obj.remarks, 'remarks', 2000);
    const chineseSummary = optionalText(obj.chineseSummary, 'chineseSummary', 8000);
    const englishSummary = optionalText(obj.englishSummary, 'englishSummary', 8000);
    const oldMainTeacherCode = optionalText(obj.oldMainTeacherCode, 'oldMainTeacherCode', 40);
    const oldSubjectCode = optionalText(obj.oldSubjectCode, 'oldSubjectCode', 40);
    const oldScheduleCode = optionalText(obj.oldScheduleCode, 'oldScheduleCode', 40);
    const oldScheduleName = optionalText(obj.oldScheduleName, 'oldScheduleName', 80);
    const oldTeacherCodes = optionalText(obj.oldTeacherCodes, 'oldTeacherCodes', 1000);

    // 防禦以 =, +, -, @ 開頭之危險公式字元
    for (const textVal of [
        name, englishName, classGroup, type, mainTeacher, teachers, remarks,
        chineseSummary, englishSummary, ...meetings.map(m => m.classroom),
    ]) {
        if (/^[=+\-@]/u.test(textVal)) {
            throw new Error('欄位開頭不可含有試算表公式字元 (=, +, -, @)');
        }
    }

    return {
        semester, fullCode, code, section, departmentCode, departmentName,
        name, englishName, grade, classGroup, typeCode, type, credits, hours, closed, meetings,
        sourceSerial, mainTeacher, teachers, enrollmentTotal, enrollmentMale, enrollmentFemale,
        remarks, chineseSummary, englishSummary,
        oldMainTeacherCode, oldSubjectCode, oldScheduleCode, oldScheduleName, oldTeacherCodes,
    };
}

export function classifyImportBatch(params: {
    rows: unknown[];
    existingCourseKeys: Set<string>;
    existingDepartments: Map<string, string>;
}): {
    classified: ClassifiedImportRow[];
    summary: { total: number; insert: number; update: number; skip: number; error: number };
} {
    const { rows, existingCourseKeys, existingDepartments } = params;
    if (!Array.isArray(rows) || rows.length === 0) {
        throw new Error('匯入資料列不可為空');
    }
    if (rows.length > MAX_IMPORT_ROWS) {
        throw new Error(`單次線上匯入最多 ${MAX_IMPORT_ROWS} 筆（大型全校試算表請使用離線安全匯入腳本）`);
    }

    const seenKeys = new Set<string>();
    const seenDepts = new Map(existingDepartments);
    const classified: ClassifiedImportRow[] = [];
    const summary = { total: rows.length, insert: 0, update: 0, skip: 0, error: 0 };

    for (let i = 0; i < rows.length; i++) {
        const rowNo = i + 1;
        try {
            const payload = validateSingleImportRow(rows[i]);
            const existingDeptName = seenDepts.get(payload.departmentCode);
            if (existingDeptName && existingDeptName !== payload.departmentName) {
                throw new Error(`系所代碼 ${payload.departmentCode} 與既有名稱「${existingDeptName}」矛盾`);
            }
            seenDepts.set(payload.departmentCode, payload.departmentName);

            const courseKey = `${payload.semester}:${payload.fullCode}`;
            if (seenKeys.has(courseKey)) {
                summary.skip += 1;
                classified.push({
                    rowNo, action: 'skip', courseKey, payload: null,
                    errorCode: 'DUPLICATE_IN_BATCH', errorMessage: '同一批匯入內重複的班別全碼（已略過）',
                });
                continue;
            }
            seenKeys.add(courseKey);

            const action = existingCourseKeys.has(courseKey) ? 'update' : 'insert';
            summary[action] += 1;
            classified.push({
                rowNo, action, courseKey, payload, errorCode: null, errorMessage: null,
            });
        } catch (error) {
            summary.error += 1;
            classified.push({
                rowNo,
                action: 'error',
                courseKey: '',
                payload: null,
                errorCode: 'ROW_VALIDATION_ERROR',
                errorMessage: error instanceof Error ? error.message : '資料格式錯誤',
            });
        }
    }

    return { classified, summary };
}
