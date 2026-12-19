import { LEGACY_XLS_TEMPLATE } from './xls-template.mjs';

const LEGACY_COLUMN_COUNT = 31;
const BIFF8_MAX_ROWS = 65_536;
const HOURS_DECIMAL_PLACES = 2;
const FORMULA_PREFIX = /^[=+\-@\t\r]/u;

const LISTING_TIME = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h12',
});

export function sanitizeSpreadsheetCell(value) {
    const text = String(value ?? '');
    if (!text) return '';
    return FORMULA_PREFIX.test(text) ? `'${text}` : text;
}

const courseVal = (camel, snake) => ({ course }) => course[snake] ?? course[camel] ?? '';
const meetingVal = (camel, snake) => ({ meeting }) => meeting?.[snake] ?? meeting?.[camel] ?? '';

const PUBLIC_CELLS = new Map([
    ['編號', ({ index }) => index],
    ['學期', courseVal('semester', 'semester')],
    ['科目代碼(新碼全碼)', courseVal('fullCode', 'full_code')],
    ['系所代碼', courseVal('departmentCode', 'department_code')],
    ['核心四碼', courseVal('code', 'course_code')],
    ['科目組別', courseVal('section', 'section')],
    ['年級', courseVal('grade', 'grade')],
    ['上課班組', courseVal('classGroup', 'class_group')],
    ['科目中文名稱', courseVal('name', 'course_name')],
    ['科目英文名稱', courseVal('englishName', 'english_name')],
    ['學分數', courseVal('credits', 'credits')],
    ['上課週次', meetingVal('weeksText', 'weeks_text')],
    ['上課時數/週', ({ course }) => Number(course.hours ?? 0).toFixed(HOURS_DECIMAL_PLACES)],
    ['課別代碼', courseVal('typeCode', 'course_type_code')],
    ['課別名稱', courseVal('type', 'course_type')],
    ['上課地點', meetingVal('room', 'classroom')],
    ['上課星期', ({ meeting }) => meeting ? (meeting.weekday ?? meeting.day ?? '') : ''],
    ['上課節次', meetingVal('periodsText', 'periods_text')],
]);

function listingTimestamp(date) {
    if (!(date instanceof Date) || !Number.isFinite(date.valueOf())) {
        throw new TypeError('匯出時間無效');
    }
    const parts = Object.fromEntries(LISTING_TIME.formatToParts(date).map(({ type, value }) => [type, value]));
    return `列表時間:${parts.year}/${parts.month}/${parts.day} ${parts.dayPeriod} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function exportRows(courses, columns) {
    const cells = columns.map(column => PUBLIC_CELLS.get(column));
    const rows = [];
    for (const course of courses) {
        const meetings = course.meetings?.length ? course.meetings : [null];
        for (const meeting of meetings) {
            const row = { index: rows.length + 1, course, meeting };
            rows.push(cells.map(read => sanitizeSpreadsheetCell(read?.(row) ?? '')));
        }
    }
    return rows;
}

export function createCatalogXls({ courses, excel = LEGACY_XLS_TEMPLATE, generatedAt = new Date(), spreadsheet }) {
    if (!courses.length) throw new RangeError('沒有可匯出的課程');
    if (excel.columns.length !== LEGACY_COLUMN_COUNT || excel.widths.length !== LEGACY_COLUMN_COUNT) {
        throw new RangeError('XLS 範本的欄位配置不完整');
    }
    const terms = [...new Set(courses.map(course => course.semester))];
    const preamble = [[`${terms.join('、')} 全校修課資料表`], [], [listingTimestamp(generatedAt)], []];
    if (excel.headerRow !== preamble.length + 1) throw new RangeError('XLS 範本的表頭列不符');

    const rows = exportRows(courses, excel.columns);
    if (rows.length + excel.headerRow > BIFF8_MAX_ROWS) {
        throw new RangeError('超過 XLS 列數上限（65,536 列），請縮小篩選範圍後再匯出');
    }

    const { utils } = spreadsheet;
    const workbook = utils.book_new();
    const sheet = utils.aoa_to_sheet([...preamble, excel.columns, ...rows]);
    sheet['!cols'] = excel.widths.map(width => ({ width }));
    utils.book_append_sheet(workbook, sheet, excel.sheetName);
    return spreadsheet.write(workbook, { bookType: 'biff8', type: 'array' });
}
