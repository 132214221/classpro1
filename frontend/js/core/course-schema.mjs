export const DAYS_PER_WEEK = 7;
export const PERIODS_PER_DAY = 14;
export const WEEKS_PER_SEMESTER = 18;
export const PLAN_NAME_MAX_LENGTH = 60;
export const CATALOG_VERSION = 1;

export const TERM_PATTERN = /^\d{3}[12]$/u;
export const COURSE_CODE_PATTERN = /^[A-Z0-9-]+$/u;
export const DEPARTMENT_CODE_PATTERN = /^[0-9][0-9A-Z][0-9]{3}$/u;

const WHITESPACE_RUN = /\p{White_Space}+/gu;

export function normalizeText(value) {
    return String(value ?? '').normalize('NFKC').trim().replace(WHITESPACE_RUN, ' ').toLowerCase();
}

export function buildCourseKey(semester, fullCode) {
    return `${String(semester ?? '').trim()}:${String(fullCode ?? '').trim().toUpperCase()}`;
}

export function parseIndexRangeList(text, max, label = '清單') {
    const values = new Set();
    for (const part of String(text ?? '').split(/[,、]/u)) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const match = /^(\d+)(?:\s*[~-]\s*(\d+))?$/u.exec(trimmed);
        if (!match) {
            throw new TypeError(`欄位「${label}」格式不符。`);
        }
        const start = Number(match[1]);
        const end = Number(match[2] ?? match[1]);
        if (start < 1 || start > end || end > max) {
            throw new TypeError(`欄位「${label}」數值須介於 1 至 ${max}。`);
        }
        for (let i = start; i <= end; i++) values.add(i);
    }
    if (!values.size) {
        throw new TypeError(`欄位「${label}」不可為空。`);
    }
    return [...values].sort((a, b) => a - b);
}

export function parseWorkbookWeeks(text) {
    const normalized = String(text ?? '').normalize('NFKC').trim();
    if (!normalized) return null;
    if (normalized === `全${WEEKS_PER_SEMESTER}週`) {
        return Array.from({ length: WEEKS_PER_SEMESTER }, (_, index) => index + 1);
    }
    const match = /^第(.+)週$/u.exec(normalized);
    if (!match) {
        throw new TypeError('欄位「上課週次」格式不符。');
    }
    return parseIndexRangeList(match[1], WEEKS_PER_SEMESTER, '上課週次');
}

export function countBySemester(courses) {
    const totals = new Map();
    for (const course of courses) {
        totals.set(course.semester, (totals.get(course.semester) ?? 0) + 1);
    }
    return Object.fromEntries([...totals.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

export const COURSE_TYPE_TO_CATEGORY = Object.freeze({
    '1': { courseType: 'required', courseCategory: 'general_required', label: '通識必修(通識)' },
    '3': { courseType: 'required', courseCategory: 'major_required', label: '專業必修(系所)' },
    '5': { courseType: 'elective', courseCategory: 'general_elective', label: '通識選修(通識)' },
    '7': { courseType: 'elective', courseCategory: 'major_elective', label: '專業選修(系所)' },
});

export function mapTypeCodeToClassification(typeCode) {
    const match = COURSE_TYPE_TO_CATEGORY[String(typeCode ?? '').trim()];
    if (match) return { courseType: match.courseType, courseCategory: match.courseCategory };
    const numeric = Number(typeCode);
    if (numeric === 1 || numeric === 3) {
        return { courseType: 'required', courseCategory: numeric === 1 ? 'general_required' : 'major_required' };
    }
    return { courseType: 'elective', courseCategory: numeric === 5 ? 'general_elective' : 'major_elective' };
}
