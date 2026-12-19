export interface MeetingSlot {
    weekday: number;
    periods: number[];
    weeks: number[] | null;
    classroom?: string;
}

export interface ConflictDetail {
    firstId: string;
    firstName: string;
    secondId: string;
    secondName: string;
    weekday: number;
    periods: number[];
    weeks: number[] | null;
}

function intersectNumbers(left: number[], right: number[]): number[] {
    const rightSet = new Set(right);
    return left.filter(v => rightSet.has(v));
}

export function detectMeetingOverlap(left: MeetingSlot, right: MeetingSlot): {
    weekday: number;
    periods: number[];
    weeks: number[] | null;
} | null {
    if (left.weekday !== right.weekday) return null;
    const periods = intersectNumbers(left.periods, right.periods);
    if (periods.length === 0) return null;
    const weeks = left.weeks && right.weeks ? intersectNumbers(left.weeks, right.weeks) : null;
    if (weeks && weeks.length === 0) return null;
    return { weekday: left.weekday, periods, weeks };
}

export function detectCoursePairConflict(
    first: { id: string; course_name: string; meetings: MeetingSlot[] },
    second: { id: string; course_name: string; meetings: MeetingSlot[] },
): ConflictDetail | null {
    for (const m1 of first.meetings) {
        for (const m2 of second.meetings) {
            const overlap = detectMeetingOverlap(m1, m2);
            if (overlap) {
                return {
                    firstId: first.id,
                    firstName: first.course_name,
                    secondId: second.id,
                    secondName: second.course_name,
                    ...overlap,
                };
            }
        }
    }
    return null;
}

export function detectTimetableConflicts(
    courses: Array<{ id: string; course_name: string; meetings: MeetingSlot[] }>,
): ConflictDetail[] {
    const conflicts: ConflictDetail[] = [];
    for (let i = 0; i < courses.length; i++) {
        for (let j = i + 1; j < courses.length; j++) {
            const conflict = detectCoursePairConflict(courses[i], courses[j]);
            if (conflict) conflicts.push(conflict);
        }
    }
    return conflicts;
}
