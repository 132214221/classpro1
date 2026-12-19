import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateGraduationProgress } from '../../backend/supabase/functions/_shared/graduation-calc.ts';
import { STUDENT_TRANSCRIPT_ROWS } from '../../scripts/seed-student-transcript.mjs';

const req128 = {
    id: 'req-1',
    department_id: 'dept-im',
    admission_year: 113,
    required_total: 128,
    required_mandatory: 72,
    required_elective: 56,
    required_general: 28,
    retake_policy: 'highest_credits_latest',
    rule_note: '資管系示範門檻',
};

const req72 = {
    id: 'req-2',
    department_id: 'dept-nur-2yr',
    admission_year: 114,
    required_total: 72,
    required_mandatory: 54,
    required_elective: 18,
    retake_policy: 'highest_credits_latest',
};

test('僅計入 passed 正式紀錄；不及格、作廢與重修同一門課不得重複計算學分', () => {
    const res = calculateGraduationProgress({
        departmentId: 'dept-im',
        admissionYear: 113,
        requirement: req128,
        completedCourses: [
            // 必修國文 2 學分，先不及格再重修通過 -> 僅計 2 學分
            {
                id: 'r1', user_id: 'u1', course_id: null, subject_id: 'sub-chi',
                course_code: '0001', course_name: '國文', semester: '1121', attempt_key: 'regular',
                credits: 2, course_type: 'required', course_category: 'general_required',
                grade: '45', status: 'failed',
            },
            {
                id: 'r2', user_id: 'u1', course_id: null, subject_id: 'sub-chi',
                course_code: '0001', course_name: '國文', semester: '1122', attempt_key: 'regular',
                credits: 2, course_type: 'required', course_category: 'general_required',
                grade: '82', status: 'passed',
            },
            // 同一門專業必修重修兩次都 passed -> 不可重複加總！僅採計一次 3 學分
            {
                id: 'r3', user_id: 'u1', course_id: null, subject_id: 'sub-java',
                course_code: '1200', course_name: '程式設計', semester: '1121', attempt_key: 'regular',
                credits: 3, course_type: 'required', course_category: 'major_required',
                grade: '61', status: 'passed',
            },
            {
                id: 'r4', user_id: 'u1', course_id: null, subject_id: 'sub-java',
                course_code: '1200', course_name: '程式設計', semester: '1131', attempt_key: 'regular',
                credits: 3, course_type: 'required', course_category: 'major_required',
                grade: '90', status: 'passed',
            },
            // 專業選修 1.5 學分
            {
                id: 'r5', user_id: 'u1', course_id: null, subject_id: 'sub-elec',
                course_code: '2001', course_name: '健康大數據', semester: '1132', attempt_key: 'regular',
                credits: 1.5, course_type: 'elective', course_category: 'major_elective',
                grade: '88', status: 'passed',
            },
            // 已作廢紀錄不得列入
            {
                id: 'r6', user_id: 'u1', course_id: null, subject_id: 'sub-void',
                course_code: '9999', course_name: '誤植課程', semester: '1132', attempt_key: 'regular',
                credits: 10, course_type: 'elective', course_category: 'major_elective',
                grade: '100', status: 'passed', voided_at: '2026-12-01T00:00:00Z',
            },
        ],
    });

    assert.equal(res.isOfficialAudit, false);
    assert.match(res.disclaimer, /畢業進度估算/u);
    assert.equal(res.summary.earned_mandatory, 5);
    assert.equal(res.summary.earned_elective, 1.5);
    assert.equal(res.summary.earned_total, 6.5);
    assert.equal(res.summary.remaining_total, 121.5);
    assert.equal(res.summary.remaining_mandatory, 67);
    assert.equal(res.summary.remaining_elective, 54.5);
    assert.equal(res.summary.excluded_retake_count, 1);
    assert.equal(res.summary.failed_record_count, 1);
});

test('不同系所／入學年度套用不同門檻，超過門檻時尚缺學分不可小於 0 且百分比上限 100%', () => {
    const res = calculateGraduationProgress({
        departmentId: 'dept-nur-2yr',
        admissionYear: 114,
        requirement: req72,
        completedCourses: [
            {
                id: 'n1', user_id: 'u2', course_id: null, subject_id: 'sub-1',
                course_code: 'N101', course_name: '進階護理', semester: '1141', attempt_key: 'regular',
                credits: 60, course_type: 'required', course_category: 'major_required',
                grade: '85', status: 'passed',
            },
            {
                id: 'n2', user_id: 'u2', course_id: null, subject_id: 'sub-2',
                course_code: 'N201', course_name: '長照選修', semester: '1142', attempt_key: 'regular',
                credits: 20, course_type: 'elective', course_category: 'major_elective',
                grade: '90', status: 'passed',
            },
        ],
    });

    assert.equal(res.summary.required_total, 72);
    assert.equal(res.summary.earned_total, 80);
    assert.equal(res.summary.remaining_total, 0);
    assert.equal(res.summary.remaining_mandatory, 0);
    assert.equal(res.summary.remaining_elective, 0);
    assert.equal(res.summary.progress_percent, 100);
});

test('未設定系所、入學年度或畢業門檻時不得寫死 128 學分', () => {
    const res = calculateGraduationProgress({
        departmentId: null,
        admissionYear: null,
        requirement: null,
        completedCourses: [],
    });
    assert.equal(res.hasRequirement, false);
    assert.equal(res.summary.required_total, null);
    assert.equal(res.summary.remaining_total, null);
    assert.equal(res.missingProfileContext.length, 2);
});

test('學生 113-1 至 114-2 歷年修課清單實得學分與必選修統計正確（18+19+22+25 = 84 學分）', () => {
    const records = STUDENT_TRANSCRIPT_ROWS.map((row, idx) => ({
        id: `tr-${idx + 1}`,
        user_id: 'u-demo',
        course_id: null,
        subject_id: `sub-${row.course_code}-${row.course_name}`,
        attempt_key: 'regular',
        status: 'passed',
        ...row,
    }));

    const res = calculateGraduationProgress({
        departmentId: 'dept-im',
        admissionYear: 113,
        requirement: req128,
        completedCourses: records,
    });

    assert.equal(records.length, 45);
    assert.equal(res.summary.earned_total, 84);
    assert.equal(res.summary.earned_mandatory, 61);
    assert.equal(res.summary.earned_elective, 23);
    assert.equal(res.summary.remaining_total, 44);
});
