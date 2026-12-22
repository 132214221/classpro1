import { HttpError } from '../_shared/http.ts';
import {
    assertNoUnknownKeys,
    optionalText,
    parseAdmissionYear,
    parseCredits,
    parseMeetingList,
    parseOptionalCredits,
    parseOptionalVersion,
    requireCourseCode,
    requireTerm,
    requireText,
    requireUuid,
} from '../_shared/validation.ts';

const VALID_CATEGORIES = new Set([
    'general_required', 'university_mandatory', 'department_mandatory',
    'major_required', 'general_elective', 'major_elective', 'other',
]);
const VALID_RETAKE_POLICIES = new Set(['highest_credits_latest', 'latest_passed', 'first_passed']);

const COURSE_DETAIL_KEYS = [
    'source_serial', 'main_teacher', 'teachers',
    'enrollment_total', 'enrollment_male', 'enrollment_female',
    'remarks', 'chinese_summary', 'english_summary',
    'old_main_teacher_code', 'old_subject_code', 'old_schedule_code',
    'old_schedule_name', 'old_teacher_codes',
];
const COURSE_CREATE_KEYS = new Set([
    'semester', 'full_code', 'course_code', 'section', 'course_name', 'english_name',
    'department_id', 'credits', 'hours', 'course_type_code', 'course_type',
    'grade', 'class_group', 'is_closed', 'meetings', ...COURSE_DETAIL_KEYS,
]);
const COURSE_UPDATE_KEYS = new Set([
    'course_code', 'section', 'course_name', 'english_name', 'department_id',
    'credits', 'hours', 'course_type_code', 'course_type', 'grade', 'class_group',
    'is_closed', 'meetings', 'version', ...COURSE_DETAIL_KEYS,
]);
const COMPLETED_UPSERT_KEYS = new Set([
    'course_id', 'course_code', 'course_name', 'semester', 'attempt_key',
    'credits', 'course_type', 'course_category', 'grade', 'status', 'version',
]);
const GRAD_REQ_KEYS = new Set([
    'department_id', 'admission_year', 'required_total', 'required_mandatory',
    'required_elective', 'required_general', 'required_university_mandatory',
    'required_department_mandatory', 'required_professional_elective',
    'retake_policy', 'rule_note', 'is_active', 'version',
]);
const STUDENT_CREATE_KEYS = new Set([
    'account_id', 'full_name', 'password', 'department_code', 'admission_year', 'email',
]);
const STUDENT_UPDATE_KEYS = new Set([
    'full_name', 'department_id', 'clear_department', 'admission_year',
    'clear_admission_year', 'is_active', 'version',
]);

export function parseAdminCourseInput(body: Record<string, unknown>, isCreate: boolean) {
    assertNoUnknownKeys(body, isCreate ? COURSE_CREATE_KEYS : COURSE_UPDATE_KEYS, '課程管理');
    const parsed: Record<string, unknown> = {
        course_code: requireCourseCode(body.course_code, 'course_code', 24),
        section: optionalText(body.section, '科目組別', 24),
        course_name: requireText(body.course_name, '科目中文名稱', 1, 120),
        english_name: optionalText(body.english_name, '科目英文名稱', 200),
        department_id: requireUuid(body.department_id, 'department_id'),
        credits: parseCredits(body.credits, '學分', true, 30),
        hours: body.hours === undefined ? 0 : parseCredits(body.hours, '時數', true, 60),
        course_type_code: requireText(body.course_type_code, '課別代碼', 1, 24),
        course_type: requireText(body.course_type, '課別名稱', 1, 80),
        grade: requireText(body.grade, '年級', 1, 24),
        class_group: requireText(body.class_group, '班組', 1, 24),
        is_closed: Boolean(body.is_closed),
        meetings: parseMeetingList(body.meetings ?? []),
    };
    if (isCreate) {
        parsed.semester = requireTerm(body.semester, 'semester');
        parsed.full_code = requireCourseCode(body.full_code, 'full_code', 24);
    } else {
        parsed.version = parseOptionalVersion(body.version);
    }

    const detailLimits = {
        source_serial: 24,
        main_teacher: 120,
        teachers: 1000,
        remarks: 2000,
        chinese_summary: 8000,
        english_summary: 8000,
        old_main_teacher_code: 40,
        old_subject_code: 40,
        old_schedule_code: 40,
        old_schedule_name: 80,
        old_teacher_codes: 1000,
    };
    const details: Record<string, unknown> = {};
    for (const [k, maxLen] of Object.entries(detailLimits)) {
        if (Object.hasOwn(body, k)) details[k] = optionalText(body[k], k, maxLen);
    }
    for (const countKey of ['enrollment_total', 'enrollment_male', 'enrollment_female']) {
        if (Object.hasOwn(body, countKey)) {
            const raw = body[countKey] === '' || body[countKey] === null ? 0 : Number(body[countKey]);
            if (!Number.isInteger(raw) || raw < 0 || raw > 10_000) {
                throw new HttpError(422, 'INVALID_ENROLLMENT', `${countKey} 須為 0 至 10,000 的整數`);
            }
            details[countKey] = raw;
        }
    }
    if (Object.keys(details).length > 0) parsed.details = details;
    return parsed;
}

export function parseAdminCompletedCourseInput(body: Record<string, unknown>, isCreate: boolean) {
    assertNoUnknownKeys(body, COMPLETED_UPSERT_KEYS, '正式修課紀錄');
    const course_type = String(body.course_type ?? '').trim();
    if (course_type !== 'required' && course_type !== 'elective') {
        throw new HttpError(422, 'INVALID_COURSE_TYPE', '修別須為 required 或 elective');
    }
    const course_category = String(body.course_category ?? (course_type === 'required' ? 'major_required' : 'major_elective')).trim();
    if (!VALID_CATEGORIES.has(course_category)) {
        throw new HttpError(422, 'INVALID_COURSE_CATEGORY', '不支援的課程分類');
    }
    const status = String(body.status ?? '').trim();
    if (status !== 'passed' && status !== 'failed') {
        throw new HttpError(422, 'INVALID_STATUS', '通過狀態須為 passed 或 failed');
    }
    return {
        course_id: body.course_id ? requireUuid(body.course_id, 'course_id') : null,
        course_code: requireCourseCode(body.course_code, 'course_code', 24),
        course_name: requireText(body.course_name, '課程名稱', 1, 120),
        semester: requireTerm(body.semester, 'semester'),
        attempt_key: optionalText(body.attempt_key, '修習梯次', 40) || 'regular',
        credits: parseCredits(body.credits, '學分數', true, 30),
        course_type,
        course_category,
        grade: optionalText(body.grade, '成績', 20),
        status,
        version: isCreate ? null : parseOptionalVersion(body.version),
    };
}

export function parseAdminCreateStudentInput(body: Record<string, unknown>) {
    assertNoUnknownKeys(body, STUDENT_CREATE_KEYS, '建立學生帳號');
    const account_id = requireText(body.account_id, '學號', 4, 32);
    if (!/^[A-Za-z0-9_.-]{4,32}$/u.test(account_id)) {
        throw new HttpError(422, 'INVALID_ACCOUNT_ID', '學號格式須為 4 至 32 碼英數或符號');
    }
    const full_name = requireText(body.full_name, '姓名', 1, 80);
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8 || password.length > 128) {
        throw new HttpError(422, 'INVALID_PASSWORD', '初始密碼長度須為 8 至 128 字元');
    }
    const department_code = optionalText(body.department_code, '系所代碼', 10) || null;
    const admission_year = body.admission_year !== undefined && body.admission_year !== null && body.admission_year !== ''
        ? parseAdmissionYear(body.admission_year)
        : null;
    const emailRaw = optionalText(body.email, '電子郵件', 254);
    const email = emailRaw || `${account_id}@student.classpro.local`;
    return { account_id, full_name, password, department_code, admission_year, email };
}

export function parseGraduationRequirementInput(body: Record<string, unknown>, isCreate: boolean) {
    assertNoUnknownKeys(body, GRAD_REQ_KEYS, '畢業門檻');
    const required_total = parseCredits(body.required_total, '畢業總學分需求', false, 300);
    const required_mandatory = parseCredits(body.required_mandatory, '必修學分需求', true, 300);
    const required_elective = parseCredits(body.required_elective, '選修學分需求', true, 300);
    if (Math.round((required_mandatory + required_elective) * 100) > Math.round(required_total * 100)) {
        throw new HttpError(422, 'INVALID_CREDIT_SUM', '必修與選修學分需求加總不可大於畢業總學分需求');
    }
    const retake_policy = String(body.retake_policy ?? 'highest_credits_latest').trim();
    if (!VALID_RETAKE_POLICIES.has(retake_policy)) {
        throw new HttpError(422, 'INVALID_RETAKE_POLICY', '不支援的重修採計規則');
    }
    return {
        ...(isCreate ? {
            department_id: requireUuid(body.department_id, 'department_id'),
            admission_year: parseAdmissionYear(body.admission_year),
        } : {}),
        required_total,
        required_mandatory,
        required_elective,
        required_general: parseOptionalCredits(body.required_general, '通識學分需求'),
        required_university_mandatory: parseOptionalCredits(body.required_university_mandatory, '校訂必修需求'),
        required_department_mandatory: parseOptionalCredits(body.required_department_mandatory, '系訂必修需求'),
        required_professional_elective: parseOptionalCredits(body.required_professional_elective, '專業選修需求'),
        retake_policy,
        rule_note: optionalText(body.rule_note, '規則備註', 500),
        is_active: body.is_active === undefined ? true : Boolean(body.is_active),
        version: isCreate ? null : parseOptionalVersion(body.version),
    };
}

export function parseAdminStudentUpdateInput(body: Record<string, unknown>) {
    if (Object.hasOwn(body, 'role')) {
        throw new HttpError(403, 'ROLE_CHANGE_FORBIDDEN', '系統管理介面禁止修改使用者角色 (profiles.role)');
    }
    assertNoUnknownKeys(body, STUDENT_UPDATE_KEYS, '更新學生資料');
    return {
        full_name: body.full_name !== undefined ? requireText(body.full_name, '姓名', 1, 80) : null,
        department_id: body.department_id ? requireUuid(body.department_id, 'department_id') : null,
        clear_department: Boolean(body.clear_department),
        admission_year: body.admission_year !== undefined && body.admission_year !== null && body.admission_year !== ''
            ? parseAdmissionYear(body.admission_year)
            : null,
        clear_admission_year: Boolean(body.clear_admission_year),
        is_active: body.is_active === undefined ? null : Boolean(body.is_active),
        version: parseOptionalVersion(body.version),
    };
}
