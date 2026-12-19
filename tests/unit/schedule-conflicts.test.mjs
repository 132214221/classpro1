import assert from 'node:assert/strict';
import test from 'node:test';
import { detectMeetingOverlap, detectTimetableConflicts } from '../../backend/supabase/functions/_shared/conflict-check.ts';
import { summarizePlanCourses, validatePlanName, weekTimetable } from '../../frontend/js/core/schedule-logic.mjs';

test('課表名稱驗證恢復 60 字限制並拒絕純空白', () => {
    assert.throws(() => validatePlanName('   '), /請輸入預排課表名稱/u);
    assert.throws(() => validatePlanName('a'.repeat(61)), /不可超過 60 字/u);
    assert.equal(validatePlanName(' １１５上理想課表 '), '115上理想課表');
});

test('衝堂偵測精準判斷星期、節次交集與週次重疊／不重疊／未知週次', () => {
    // 單週 vs 雙週不衝堂
    assert.equal(
        detectMeetingOverlap(
            { weekday: 1, periods: [1, 2], weeks: [1, 3, 5] },
            { weekday: 1, periods: [2, 3], weeks: [2, 4, 6] },
        ),
        null,
    );

    // 任一方週次未知 (null) 保守判為可能重疊
    const unknownOverlap = detectMeetingOverlap(
        { weekday: 1, periods: [1, 2], weeks: null },
        { weekday: 1, periods: [2, 3], weeks: [2, 4, 6] },
    );
    assert.deepEqual(unknownOverlap, { weekday: 1, periods: [2], weeks: null });

    const conflicts = detectTimetableConflicts([
        { id: 'c1', course_name: '甲課', meetings: [{ weekday: 3, periods: [5, 6], weeks: [1, 2, 3] }] },
        { id: 'c2', course_name: '乙課', meetings: [{ weekday: 3, periods: [6, 7], weeks: [3, 4] }] },
    ]);
    assert.equal(conflicts.length, 1);
    assert.deepEqual(conflicts[0].periods, [6]);
    assert.deepEqual(conflicts[0].weeks, [3]);
});

test('週課表依 14 節 x 7 日與指定週次正確排入課程格子', () => {
    const courses = [
        { id: 'c1', course_name: '單週課', credits: 2, meetings: [{ weekday: 2, periods: [3, 4], weeks: [1, 3] }] },
        { id: 'c2', course_name: '雙週課', credits: 2, meetings: [{ weekday: 2, periods: [3], weeks: [2, 4] }] },
    ];
    const week1 = weekTimetable(courses, '1');
    assert.equal(week1[2].days[1].length, 1);
    assert.equal(week1[2].days[1][0].course.id, 'c1');

    const allWeeks = weekTimetable(courses, 'all');
    assert.equal(allWeeks[2].days[1].length, 2);
    assert.equal(summarizePlanCourses(courses).conflicts.length, 0);
});
