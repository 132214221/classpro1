import assert from 'node:assert/strict';
import test from 'node:test';
import { compactBundleCourses, compactDetailsCourses, filterAndSortCourses, parseCourseQueryParams } from '../../backend/supabase/functions/courses/index.ts';

const sampleCourses = [
    {
        id: '11111111-1111-4111-8111-111111111111',
        course_key: '1151:221401200011A0',
        semester: '1151',
        full_code: '221401200011A0',
        course_code: '1200',
        section: '01',
        course_name: '程式設計案例與應用',
        english_name: 'Introduction to JAVA Programming',
        department_id: 'd1',
        department_code: '22140',
        department_name: '資訊管理系日間部四技',
        credits: 3,
        hours: 3,
        course_type_code: '3',
        course_type: '專業必修(系所)',
        grade: '1',
        class_group: 'A0',
        is_closed: false,
        is_archived: false,
        version: 1,
        main_teacher: '陳老師',
        teachers: '陳老師、林老師',
        enrollment_total: 45,
        enrollment_male: 20,
        enrollment_female: 25,
        remarks: '需具備基礎電腦操作能力',
        chinese_summary: '完整中文摘要',
        english_summary: 'Full English summary',
        meetings: [{ weekday: 2, periods: [8, 9, 10], periods_text: '8,9,10', weeks: [1, 2, 3], weeks_text: '第1~3週', classroom: 'F601' }],
    },
    {
        id: '22222222-2222-4222-8222-222222222222',
        course_key: '1151:1D1200001011A0',
        semester: '1151',
        full_code: '1D1200001011A0',
        course_code: '0001',
        section: '01',
        course_name: '數位學習導論',
        english_name: 'E-Learning Foundations',
        department_id: 'd2',
        department_code: '1D120',
        department_name: '醫護教育暨數位學習系日間部二技',
        credits: 2,
        hours: 2,
        course_type_code: '7',
        course_type: '專業選修(系所)',
        grade: '2',
        class_group: 'B0',
        is_closed: false,
        is_archived: false,
        version: 1,
        main_teacher: '張教師',
        teachers: '張教師',
        meetings: [
            { weekday: 2, periods: [3], periods_text: '3', weeks: null, weeks_text: '全18週', classroom: 'B201' },
            { weekday: 4, periods: [8], periods_text: '8', weeks: null, weeks_text: '全18週', classroom: 'F601' },
        ],
    },
    {
        id: '33333333-3333-4333-8333-333333333333',
        course_key: '1151:221409999011A0',
        semester: '1151',
        full_code: '221409999011A0',
        course_code: '9999',
        section: '01',
        course_name: '已下架課程',
        english_name: 'Archived Course',
        department_id: 'd1',
        department_code: '22140',
        department_name: '資訊管理系日間部四技',
        credits: 1,
        hours: 1,
        course_type_code: '7',
        course_type: '專業選修(系所)',
        grade: '3',
        class_group: 'A0',
        is_closed: false,
        is_archived: true,
        version: 1,
        meetings: [],
    },
];

test('課程查詢支援 11 項多條件、NFKC 全形關鍵字、英數系所代碼與排除下架課程', () => {
    const url = new URL('https://example.test/courses?semester=1151&q=%20%EF%BC%AA%EF%BC%A1%EF%BC%B6%EF%BC%A1%20&departmentCode=22140&types=3&grades=1&weekdays=2&periods=8&classGroup=a0&room=f601&code=1200&category=%E5%B0%88%E6%A5%AD%E5%BF%85%E4%BF%AE(%E7%B3%BB%E6%89%80)');
    const params = parseCourseQueryParams(url);
    const res = filterAndSortCourses(sampleCourses, params);
    assert.deepEqual(res.map(c => c.id), ['11111111-1111-4111-8111-111111111111']);
});

test('星期、節次、教室必須命中同一個上課時段（不可跨時段誤配）', () => {
    // 第二門課在週二第3節(B201)、週四第8節(F601)，故週二第8節+F601不可命中第二門課
    const params = parseCourseQueryParams(new URL('https://example.test/courses?semester=1151&weekdays=2&periods=8&room=F601'));
    const res = filterAndSortCourses(sampleCourses, params);
    assert.deepEqual(res.map(c => c.course_code), ['1200']);
});

test('排序白名單與英數混合系所代碼 1D120 正確運作，非法排序與非法學期被拒絕', () => {
    const desc = filterAndSortCourses(sampleCourses, parseCourseQueryParams(new URL('https://example.test/courses?sort=credits_desc')));
    assert.deepEqual(desc.map(c => c.course_code), ['1200', '0001']);

    const asc = filterAndSortCourses(sampleCourses, parseCourseQueryParams(new URL('https://example.test/courses?departmentCode=1D120&sort=credits_asc')));
    assert.deepEqual(asc.map(c => c.course_code), ['0001']);

    assert.throws(() => parseCourseQueryParams(new URL('https://example.test/courses?sort=drop_table')), /不支援的排序條件/u);
    assert.throws(() => parseCourseQueryParams(new URL('https://example.test/courses?semester=abc')), /開課學期格式/u);
});

test('支援授課教師篩選且精簡 Bundle 保留教師、人數與備註並延後載入大段落摘要', () => {
    const teacherParams = parseCourseQueryParams(new URL('https://example.test/courses?semester=1151&teacher=%20%E6%9E%97%E8%80%81%E5%B8%AB%20'));
    const byTeacher = filterAndSortCourses(sampleCourses, teacherParams);
    assert.deepEqual(byTeacher.map(c => c.course_code), ['1200']);

    const compact = compactBundleCourses([sampleCourses[0]]);
    assert.equal(compact[0].main_teacher, '陳老師');
    assert.equal(compact[0].teachers, '陳老師、林老師');
    assert.equal(compact[0].enrollment_total, 45);
    assert.equal(compact[0].remarks, '需具備基礎電腦操作能力');
    assert.equal(compact[0].chinese_summary, undefined);

    const detailsOnly = compactDetailsCourses([sampleCourses[0], sampleCourses[1]]);
    assert.equal(detailsOnly.length, 2);
    assert.equal(detailsOnly[0].chinese_summary, '完整中文摘要');
    assert.equal(detailsOnly[0].english_summary, 'Full English summary');
    assert.equal(detailsOnly[1].chinese_summary, undefined);
});
