import { HttpError } from './http.ts';

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
export const TERM_PATTERN = /^[0-9]{3}[12]$/u;
export const COURSE_CODE_PATTERN = /^[A-Z0-9-]+$/u;
export const DEPARTMENT_CODE_PATTERN = /^[0-9][0-9A-Z][0-9]{3}$/u;

export function normalizeSearchText(value: unknown): string {
    return String(value ?? '').normalize('NFKC').trim().replace(/\p{White_Space}+/gu, ' ');
}

export function escapeLikePattern(value: string): string {
    return value.replace(/[\\%_]/gu, ch => `\\${ch}`);
}

export function assertNoUnknownKeys(obj: Record<string, unknown>, allowedKeys: Set<string>, label = '請求'): void {
    const unknown = Object.keys(obj).filter(key => !allowedKeys.has(key));
    if (unknown.length > 0) {
        throw new HttpError(400, 'UNKNOWN_FIELDS', `${label}包含不支援的欄位：${unknown.join(', ')}`);
    }
}

export function requireUuid(value: unknown, field: string): string {
    const str = String(value ?? '').trim();
    if (!UUID_PATTERN.test(str)) {
        throw new HttpError(422, 'INVALID_UUID', `${field} 格式不正確`, { [field]: '必須為有效 UUID' });
    }
    return str;
}

export function requireTerm(value: unknown, field = 'semester'): string {
    const str = String(value ?? '').trim();
    if (!TERM_PATTERN.test(str)) {
        throw new HttpError(422, 'INVALID_SEMESTER', '學期格式須為四位數字（如 1151）', { [field]: '學期格式不符' });
    }
    return str;
}

export function requireCourseCode(value: unknown, field = 'course_code', maxLen = 24): string {
    const str = normalizeSearchText(value).toUpperCase();
    if (!str || str.length > maxLen || !COURSE_CODE_PATTERN.test(str)) {
        throw new HttpError(422, 'INVALID_CODE', `${field} 僅接受大寫英數與連字號`, { [field]: '代碼格式不符' });
    }
    return str;
}

export function requireText(value: unknown, field: string, minLen = 1, maxLen = 120): string {
    const str = String(value ?? '').normalize('NFKC').trim();
    if (str.length < minLen || str.length > maxLen) {
        throw new HttpError(422, 'INVALID_TEXT_LENGTH', `${field} 長度須介於 ${minLen} 至 ${maxLen} 字`, {
            [field]: `長度須為 ${minLen}–${maxLen} 字`,
        });
    }
    return str;
}

export function optionalText(value: unknown, field: string, maxLen = 200): string {
    if (value === undefined || value === null) return '';
    const str = String(value).normalize('NFKC').trim();
    if (str.length > maxLen) {
        throw new HttpError(422, 'INVALID_TEXT_LENGTH', `${field} 長度不可超過 ${maxLen} 字`, {
            [field]: `不可超過 ${maxLen} 字`,
        });
    }
    return str;
}

export function parseCredits(value: unknown, field = 'credits', allowZero = true, max = 300): number {
    const text = String(value ?? '').trim();
    if (!/^\d+(?:\.\d{1,2})?$/u.test(text)) {
        throw new HttpError(422, 'INVALID_CREDITS', `${field} 須為非負數字，最多兩位小數`, { [field]: '格式不符' });
    }
    const num = Number(text);
    if (!Number.isFinite(num) || (!allowZero && num <= 0) || num > max) {
        throw new HttpError(422, 'INVALID_CREDITS_RANGE', `${field} 數值超出允許範圍`, { [field]: '超出範圍' });
    }
    return Math.round(num * 100) / 100;
}

export function parseOptionalCredits(value: unknown, field: string): number | null {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    return parseCredits(value, field, true, 300);
}

export function parseAdmissionYear(value: unknown, field = 'admission_year'): number {
    const num = Number(value);
    if (!Number.isInteger(num) || num < 90 || num > 200) {
        throw new HttpError(422, 'INVALID_ADMISSION_YEAR', '入學年度須為 90 至 200 之間的民國年整數', {
            [field]: '入學年度須為 90–200 整數',
        });
    }
    return num;
}

export function parseOptionalVersion(value: unknown): number | null {
    if (value === undefined || value === null) return null;
    const num = Number(value);
    if (!Number.isInteger(num) || num < 1) {
        throw new HttpError(422, 'INVALID_VERSION', '資料版本號格式不正確');
    }
    return num;
}

export function parseIntRangeList(value: unknown, max: number, field: string, allowNull = false): number[] | null {
    if (value === null && allowNull) return null;
    if (!Array.isArray(value) || value.length === 0) {
        throw new HttpError(422, 'INVALID_ARRAY', `${field} 須為非空整數陣列`, { [field]: '不可為空' });
    }
    const unique = new Set<number>();
    for (const item of value) {
        const num = Number(item);
        if (!Number.isInteger(num) || num < 1 || num > max) {
            throw new HttpError(422, 'INVALID_RANGE', `${field} 數值須介於 1 至 ${max}`, { [field]: `須介於 1–${max}` });
        }
        unique.add(num);
    }
    return [...unique].sort((a, b) => a - b);
}

export function parseMeetingList(value: unknown): Array<{
    weekday: number;
    periods: number[];
    periods_text: string;
    weeks: number[] | null;
    weeks_text: string;
    classroom: string;
}> {
    if (!Array.isArray(value) || value.length > 14) {
        throw new HttpError(422, 'INVALID_MEETINGS', '上課時段須為陣列（最多 14 個時段）', { meetings: '格式不符' });
    }
    const ALLOWED_MEETING_KEYS = new Set(['weekday', 'day', 'periods', 'periods_text', 'periodsText', 'weeks', 'weeks_text', 'weeksText', 'classroom', 'room']);
    return value.map((item, idx) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new HttpError(422, 'INVALID_MEETING_ITEM', `第 ${idx + 1} 個時段格式不符`);
        }
        const raw = item as Record<string, unknown>;
        assertNoUnknownKeys(raw, ALLOWED_MEETING_KEYS, `第 ${idx + 1} 個時段`);
        const weekday = Number(raw.weekday ?? raw.day);
        if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
            throw new HttpError(422, 'INVALID_WEEKDAY', `第 ${idx + 1} 個時段星期須為 1 至 7`);
        }
        const periods = parseIntRangeList(raw.periods, 14, `第 ${idx + 1} 個時段節次`, false) as number[];
        const weeks = raw.weeks === undefined ? null : parseIntRangeList(raw.weeks, 18, `第 ${idx + 1} 個時段週次`, true);
        const classroom = optionalText(raw.classroom ?? raw.room, '教室', 128);
        const periods_text = optionalText(raw.periods_text ?? raw.periodsText, '節次說明', 80) || periods.join(',');
        const weeks_text = optionalText(raw.weeks_text ?? raw.weeksText, '週次說明', 120)
            || (weeks ? (weeks.length === 18 ? '全18週' : `第${weeks.join(',')}週`) : '未公告週次');
        return { weekday, periods, periods_text, weeks, weeks_text, classroom };
    });
}
