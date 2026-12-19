import { DAYS_PER_WEEK, PERIODS_PER_DAY, PLAN_NAME_MAX_LENGTH } from './course-schema.mjs';

const indexes = count => Array.from({ length: count }, (_, idx) => idx + 1);

function overlaps(left, right) {
    const rightSet = new Set(right);
    return left.filter(value => rightSet.has(value));
}

export function validatePlanName(value) {
    const name = String(value ?? '').normalize('NFKC').trim();
    if (!name) throw new Error('請輸入預排課表名稱。');
    if (name.length > PLAN_NAME_MAX_LENGTH) {
        throw new Error(`預排課表名稱不可超過 ${PLAN_NAME_MAX_LENGTH} 字。`);
    }
    return name;
}

export function meetingConflict(left, right) {
    const leftDay = left.weekday ?? left.day;
    const rightDay = right.weekday ?? right.day;
    if (leftDay !== rightDay) return null;
    const periods = overlaps(left.periods ?? [], right.periods ?? []);
    if (!periods.length) return null;
    const weeks = left.weeks && right.weeks ? overlaps(left.weeks, right.weeks) : null;
    if (weeks?.length === 0) return null;
    return { weekday: leftDay, periods, weeks };
}

export function firstConflict(left, right) {
    for (const meeting of left.meetings ?? []) {
        for (const other of right.meetings ?? []) {
            const match = meetingConflict(meeting, other);
            if (match) return { ...match, first: left, second: right };
        }
    }
    return null;
}

function availableForWeek(meeting, week) {
    return week === 'all' || !meeting.weeks || meeting.weeks.includes(Number(week));
}

export function weekTimetable(courses, week) {
    const grid = indexes(PERIODS_PER_DAY).map(period => ({
        period,
        days: indexes(DAYS_PER_WEEK).map(() => []),
    }));
    for (const course of courses) {
        for (const meeting of (course.meetings ?? []).filter(item => availableForWeek(item, week))) {
            const dayIdx = (meeting.weekday ?? meeting.day) - 1;
            for (const period of meeting.periods ?? []) {
                if (grid[period - 1]?.days[dayIdx]) {
                    grid[period - 1].days[dayIdx].push({ course, meeting });
                }
            }
        }
    }
    return grid;
}

export function summarizePlanCourses(courses) {
    const conflicts = [];
    for (let i = 0; i < courses.length; i++) {
        for (let j = i + 1; j < courses.length; j++) {
            const conflict = firstConflict(courses[i], courses[j]);
            if (conflict) conflicts.push(conflict);
        }
    }
    const credits = Math.round(courses.reduce((sum, c) => sum + Number(c.credits ?? 0), 0) * 100) / 100;
    return { courses, credits, conflicts };
}
