import { WEEKS_PER_SEMESTER } from './course-schema.mjs';

const PERIOD_TIMES = Object.freeze({
    1: ['0810', '0900'],
    2: ['0910', '1000'],
    3: ['1010', '1100'],
    4: ['1110', '1200'],
    5: ['1310', '1400'],
    6: ['1410', '1500'],
    7: ['1510', '1600'],
    8: ['1610', '1700'],
    9: ['1710', '1800'],
    10: ['1820', '1910'],
    11: ['1915', '2005'],
    12: ['2010', '2100'],
    13: ['2105', '2155'],
    14: ['2200', '2250'],
});

const ROC_TO_CE_OFFSET = 1911;
const FALL_MONTH = 9;
const SPRING_MONTH = 2;

function sanitizeIcsText(value) {
    return String(value ?? '')
        .replace(/[\r\n]+/gu, ' ')
        .replace(/([\\;,])/gu, '\\$1')
        .trim();
}

function formatIcsDateTime(date, hhmm) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}${m}${d}T${hhmm}00`;
}

function formatIcsUtcStamp(date) {
    return date.toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z');
}

function semesterStartMonday(semester) {
    const rocYear = Number(String(semester ?? '').slice(0, 3));
    const term = String(semester ?? '').slice(3, 4);
    const ceYear = (Number.isFinite(rocYear) && rocYear > 0 ? rocYear : 115) + ROC_TO_CE_OFFSET;
    const baseYear = term === '2' ? ceYear + 1 : ceYear;
    const month = term === '2' ? SPRING_MONTH : FALL_MONTH;
    const first = new Date(baseYear, month - 1, term === '2' ? 16 : 8);
    const day = first.getDay() || 7;
    first.setDate(first.getDate() - (day - 1));
    return first;
}

function groupConsecutivePeriods(periods) {
    const sorted = [...new Set((periods ?? []).map(Number).filter(p => PERIOD_TIMES[p]))].sort((a, b) => a - b);
    const blocks = [];
    for (const p of sorted) {
        const last = blocks[blocks.length - 1];
        if (last && last.end + 1 === p) {
            last.end = p;
        } else {
            blocks.push({ start: p, end: p });
        }
    }
    return blocks;
}

export function createTimetableIcs({ name, semester, courses, now = new Date() }) {
    if (!courses?.length) throw new RangeError('課表尚無課程可匯出。');
    const baseMonday = semesterStartMonday(semester);
    const dtstamp = formatIcsUtcStamp(now);
    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//NTUNHS ClassPro//Course Timetable//ZH',
        'CALSCALE:GREGORIAN',
        'X-WR-CALNAME:' + sanitizeIcsText(`${name} (${semester})`),
        'X-WR-TIMEZONE:Asia/Taipei',
    ];

    let eventCount = 0;
    for (const course of courses) {
        for (const meeting of course.meetings ?? []) {
            const weekday = Number(meeting.weekday ?? meeting.day ?? 0);
            if (weekday < 1 || weekday > 7) continue;
            const blocks = groupConsecutivePeriods(meeting.periods);
            const firstWeek = Array.isArray(meeting.weeks) && meeting.weeks.length
                ? Math.min(...meeting.weeks)
                : 1;
            const repeatCount = Array.isArray(meeting.weeks) && meeting.weeks.length
                ? Math.max(...meeting.weeks) - firstWeek + 1
                : WEEKS_PER_SEMESTER;

            for (const block of blocks) {
                const startDate = new Date(baseMonday);
                startDate.setDate(baseMonday.getDate() + (firstWeek - 1) * 7 + (weekday - 1));
                const startTime = PERIOD_TIMES[block.start][0];
                const endTime = PERIOD_TIMES[block.end][1];
                eventCount += 1;
                lines.push(
                    'BEGIN:VEVENT',
                    `UID:${sanitizeIcsText(`${semester}-${course.course_code}-${weekday}-${block.start}-${eventCount}`)}@ntunhs-classpro`,
                    `DTSTAMP:${dtstamp}`,
                    `DTSTART;TZID=Asia/Taipei:${formatIcsDateTime(startDate, startTime)}`,
                    `DTEND;TZID=Asia/Taipei:${formatIcsDateTime(startDate, endTime)}`,
                    `RRULE:FREQ=WEEKLY;COUNT=${repeatCount}`,
                    `SUMMARY:${sanitizeIcsText(course.course_name)}`,
                    `LOCATION:${sanitizeIcsText(meeting.classroom || '教室未定')}`,
                    `DESCRIPTION:${sanitizeIcsText(`${course.course_code} · ${course.course_type || ''} · 第${block.start}~${block.end}節 (${meeting.weeks_text || '全學期'})`)}`,
                    'END:VEVENT',
                );
            }
        }
    }

    if (eventCount === 0) {
        throw new RangeError('目前課表內課程均無具體上課星期與節次，無法建立行事曆。');
    }

    lines.push('END:VCALENDAR', '');
    return new TextEncoder().encode(lines.join('\r\n'));
}
