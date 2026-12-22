import {
    CATALOG_VERSION,
    COURSE_CODE_PATTERN,
    DAYS_PER_WEEK,
    DEPARTMENT_CODE_PATTERN,
    PERIODS_PER_DAY,
    TERM_PATTERN,
    WEEKS_PER_SEMESTER,
    buildCourseKey,
} from './course-schema.mjs';
import { COURSE_XLS_TEMPLATE } from './xls-template.mjs';

const COURSE_TEXT = ['name', 'grade', 'classGroup', 'typeCode', 'type'];
const OPTIONAL_TEXT = [
    'englishName', 'section', 'sourceSerial', 'mainTeacher', 'teachers',
    'remarks', 'chineseSummary', 'englishSummary',
    'oldMainTeacherCode', 'oldSubjectCode', 'oldScheduleCode', 'oldScheduleName', 'oldTeacherCodes',
];
const OPTIONAL_INT = ['enrollmentTotal', 'enrollmentMale', 'enrollmentFemale'];
const EDITABLE_FIELDS = new Set([
    ...COURSE_TEXT, ...OPTIONAL_TEXT, ...OPTIONAL_INT, 'code', 'departmentCode', 'credits', 'hours', 'closed', 'meetings',
]);
const NEW_FIELDS = new Set([...EDITABLE_FIELDS, 'semester', 'fullCode']);
const COURSE_FIELDS = new Set([...NEW_FIELDS, 'id', 'archived']);
const MEETING_FIELDS = new Set(['day', 'periods', 'periodsText', 'room', 'weeks', 'weeksText']);
const DOCUMENT_FIELDS = new Set(['version', 'excel', 'stats', 'departments', 'courses']);
const EXCEL_FIELDS = new Set(['sheetName', 'headerRow', 'columns', 'widths']);
const COUNTER_FIELDS = ['baselineClasses', 'incomingRows', 'skippedExistingRows', 'addedClasses', 'addedMultiMeetingClasses'];
const STATS_FIELDS = new Set([...COUNTER_FIELDS, 'bySemester']);

const isText = value => typeof value === 'string';
const nonblank = value => isText(value) && value.trim().length > 0;
const matches = (value, pattern) => isText(value) && pattern.test(value);
const nonnegative = value => Number.isFinite(value) && value >= 0;
const isCount = value => Number.isInteger(value) && value >= 0;
const inRange = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;

function requireValue(condition, message) {
    if (!condition) throw new TypeError(message);
}

function isPlainRecord(value) {
    if (value === null || typeof value !== 'object') return false;
    return [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function checkFields(value, fields, label) {
    requireValue(isPlainRecord(value) && Object.keys(value).every(key => fields.has(key)), `${label}包含不支援的欄位或格式。`);
}

function validIndexes(list, max) {
    return Array.isArray(list) && list.length > 0 && list.every(item => inRange(item, max));
}

export function validateMeeting(meeting) {
    checkFields(meeting, MEETING_FIELDS, '上課時段');
    requireValue(inRange(meeting.day, DAYS_PER_WEEK), '上課星期不在有效範圍。');
    requireValue(validIndexes(meeting.periods, PERIODS_PER_DAY), '上課節次不在有效範圍。');
    requireValue(meeting.weeks === null || validIndexes(meeting.weeks, WEEKS_PER_SEMESTER), '上課週次不在有效範圍。');
    requireValue([meeting.room, meeting.periodsText, meeting.weeksText].every(isText), '教室、節次或週次說明格式不符。');
}

function validateIdentity(course) {
    requireValue(matches(course.semester, TERM_PATTERN), '開課學期須為四位代碼，末碼為 1 或 2。');
    requireValue(matches(course.fullCode, COURSE_CODE_PATTERN), '班別全碼只接受大寫英數及連字號。');
    requireValue(course.id === buildCourseKey(course.semester, course.fullCode), '班別 ID 與學期或全碼不一致。');
    requireValue(matches(course.code, COURSE_CODE_PATTERN), '科目編號只接受大寫英數及連字號。');
    requireValue(matches(course.departmentCode, DEPARTMENT_CODE_PATTERN), '系所代碼須為五碼，第二碼可為大寫英文字母。');
}

export function validateCourse(course, departments) {
    checkFields(course, COURSE_FIELDS, '課程');
    validateIdentity(course);
    if (departments !== undefined) {
        requireValue(Object.hasOwn(departments, course.departmentCode), '系所代碼沒有名稱對照。');
    }
    requireValue(COURSE_TEXT.every(key => nonblank(course[key])), '科目名稱、年級、班組與課別不得空白。');
    requireValue(OPTIONAL_TEXT.every(key => !Object.hasOwn(course, key) || isText(course[key])), '英文名稱、教師與備註摘要欄位須為文字。');
    requireValue(OPTIONAL_INT.every(key => !Object.hasOwn(course, key) || isCount(course[key])), '上課人數須為非負整數。');
    requireValue([course.credits, course.hours].every(nonnegative), '學分及時數須為非負數。');
    requireValue(typeof course.closed === 'boolean', '關課狀態須為布林值。');
    requireValue(!Object.hasOwn(course, 'archived') || typeof course.archived === 'boolean', '下架狀態須為布林值。');
    requireValue(Array.isArray(course.meetings), '上課時段須為陣列。');
    course.meetings.forEach(validateMeeting);
}

function validateExcel(excel) {
    checkFields(excel, EXCEL_FIELDS, 'XLS 範本');
    requireValue(nonblank(excel.sheetName) && Number.isInteger(excel.headerRow) && excel.headerRow > 0, 'XLS 範本標頭不符。');
    requireValue(Array.isArray(excel.columns) && excel.columns.every(isText), 'XLS 欄位格式不符。');
    requireValue(Array.isArray(excel.widths) && excel.widths.length === excel.columns.length && excel.widths.every(nonnegative), 'XLS 欄寬格式不符。');
}

function validateStats(stats) {
    checkFields(stats, STATS_FIELDS, '目錄統計');
    requireValue(COUNTER_FIELDS.every(key => !Object.hasOwn(stats, key) || isCount(stats[key])), '目錄統計筆數須為非負整數。');
    requireValue(isPlainRecord(stats.bySemester), '目錄學期統計格式不符。');
    requireValue(Object.entries(stats.bySemester).every(([term, total]) => matches(term, TERM_PATTERN) && isCount(total)), '目錄學期統計值不符。');
}

function validateDepartments(departments) {
    requireValue(isPlainRecord(departments), '系所名稱對照須為物件。');
    const valid = Object.entries(departments).every(([code, name]) => matches(code, DEPARTMENT_CODE_PATTERN) && nonblank(name));
    requireValue(valid, '系所名稱對照包含無效代碼或空白名稱。');
}

export function validateCatalogDocument(document) {
    checkFields(document, DOCUMENT_FIELDS, '課程目錄');
    requireValue(document.version === CATALOG_VERSION && Array.isArray(document.courses), '課程目錄版本或課程清單格式不符。');
    validateExcel(document.excel);
    if (Object.hasOwn(document, 'stats')) validateStats(document.stats);
    if (Object.hasOwn(document, 'departments')) validateDepartments(document.departments);
    const ids = new Set();
    for (const [index, course] of document.courses.entries()) {
        try {
            validateCourse(course, document.departments);
            requireValue(!ids.has(course.id), '學期與班別全碼重複。');
        } catch (error) {
            if (!(error instanceof TypeError)) throw error;
            throw new TypeError(`目錄第 ${index + 1} 筆：${error.message}`, { cause: error });
        }
        ids.add(course.id);
    }
    return document;
}

export function createEmptyCatalogDocument() {
    return {
        version: CATALOG_VERSION,
        excel: structuredClone(COURSE_XLS_TEMPLATE),
        departments: {},
        courses: [],
    };
}

export function publishedCourses(courses) {
    return courses.filter(course => !course.archived);
}
