import assert from 'node:assert/strict';
import test from 'node:test';
import { compactBundleCourses } from '../../backend/supabase/functions/courses/index.ts';
import { verifySupabaseJwtWithKeys } from '../../backend/supabase/functions/_shared/supabase-adapter.ts';
import { parseWorkbookWeeks } from '../../frontend/js/core/course-schema.mjs';
import { createTimetableIcs } from '../../frontend/js/core/ics-export.mjs';
import { expandCompactCourses } from '../../frontend/js/services/catalog-service.mjs';
import { parseTranscriptCsv } from '../../frontend/js/services/admin-service.mjs';
import { simulateProgressWithPlan } from '../../frontend/js/student/credits-view.mjs';

function toBase64Url(input) {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

async function signEs256Jwt(privateKey, header, payload) {
    const encHeader = toBase64Url(JSON.stringify(header));
    const encPayload = toBase64Url(JSON.stringify(payload));
    const signingInput = new TextEncoder().encode(`${encHeader}.${encPayload}`);
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, signingInput);
    return `${encHeader}.${encPayload}.${toBase64Url(sig)}`;
}

test('verifySupabaseJwtWithKeys 驗證 ES256 簽章並拒絕偽造、過期或錯誤來源 Token', async () => {
    const { publicKey, privateKey } = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );
    const { privateKey: wrongKey } = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );

    const issuer = 'https://example.supabase.co/auth/v1';
    const kid = 'kid-test-1';
    const keyLookup = async k => (k === kid ? { key: publicKey, alg: 'ES256' } : null);
    const now = Math.floor(Date.now() / 1000);
    const basePayload = {
        sub: '11111111-1111-4111-8111-111111111111',
        role: 'authenticated',
        iss: issuer,
        exp: now + 300,
        email: '113214001@student.classpro.local',
    };

    const validJwt = await signEs256Jwt(privateKey, { alg: 'ES256', kid, typ: 'JWT' }, basePayload);
    const okRes = await verifySupabaseJwtWithKeys(validJwt, issuer, keyLookup);
    assert.equal(okRes.status, 'verified');
    assert.equal(okRes.user?.id, basePayload.sub);

    const forgedJwt = await signEs256Jwt(wrongKey, { alg: 'ES256', kid, typ: 'JWT' }, basePayload);
    const forgedRes = await verifySupabaseJwtWithKeys(forgedJwt, issuer, keyLookup);
    assert.equal(forgedRes.status, 'invalid');

    const expiredJwt = await signEs256Jwt(privateKey, { alg: 'ES256', kid, typ: 'JWT' }, { ...basePayload, exp: now - 10 });
    const expRes = await verifySupabaseJwtWithKeys(expiredJwt, issuer, keyLookup);
    assert.equal(expRes.status, 'invalid');

    const badIssJwt = await signEs256Jwt(privateKey, { alg: 'ES256', kid, typ: 'JWT' }, { ...basePayload, iss: 'https://evil.test/auth/v1' });
    const badIssRes = await verifySupabaseJwtWithKeys(badIssJwt, issuer, keyLookup);
    assert.equal(badIssRes.status, 'invalid');
});

test('compactBundleCourses 與 expandCompactCourses 來回還原完整課程與全18週資訊', () => {
    const fullWeeks = Array.from({ length: 18 }, (_, i) => i + 1);
    const original = [{
        id: '11111111-1111-4111-8111-111111111111',
        course_key: '1152:221400001011A0',
        semester: '1152',
        full_code: '221400001011A0',
        course_code: '0001',
        section: '01',
        course_name: '測試課程',
        english_name: 'Test Course',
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
        meetings: [{
            id: 'm1',
            weekday: 2,
            periods: [3, 4],
            periods_text: '3,4',
            weeks: fullWeeks,
            weeks_text: '全18週',
            classroom: 'F601',
        }],
    }];

    const compact = compactBundleCourses(original);
    assert.equal(compact[0].meetings[0].weeks, 'all');
    assert.equal(compact[0].department_name, undefined);

    const expanded = expandCompactCourses(compact, [{ department_code: '22140', department_name: '資訊管理系日間部四技' }]);
    assert.equal(expanded[0].department_name, '資訊管理系日間部四技');
    assert.equal(expanded[0].course_key, '1152:221400001011A0');
    assert.deepEqual(expanded[0].meetings[0].weeks, fullWeeks);
});

test('createTimetableIcs 正確分組連堂時段並過濾換行注入字元', () => {
    const icsBytes = createTimetableIcs({
        name: '我的課表\r\nSTATUS:CONFIRMED',
        semester: '1152',
        courses: [{
            course_code: '1200',
            course_name: '程式設計,實作;測試\nFAKE:LINE',
            course_type: '專業必修(系所)',
            meetings: [{
                weekday: 2,
                periods: [3, 4, 6],
                weeks: [1, 2, 3],
                weeks_text: '第1~3週',
                classroom: 'F601;A',
            }],
        }],
    });
    const text = new TextDecoder().decode(icsBytes);
    assert.match(text, /^BEGIN:VCALENDAR/u);
    assert.match(text, /RRULE:FREQ=WEEKLY;COUNT=3/u);
    assert.match(text, /SUMMARY:程式設計\\,實作\\;測試 FAKE:LINE/u);
    assert.match(text, /DTSTART;TZID=Asia\/Taipei:\d{8}T101000/u);
    assert.match(text, /DTEND;TZID=Asia\/Taipei:\d{8}T120000/u);
    assert.match(text, /DTSTART;TZID=Asia\/Taipei:\d{8}T141000/u);
    assert.doesNotMatch(text, /\r\nFAKE:LINE/u);
});

test('parseWorkbookWeeks 與 parseTranscriptCsv 驗證格式與邊界值', () => {
    assert.deepEqual(parseWorkbookWeeks('全18週')?.length, 18);
    assert.deepEqual(parseWorkbookWeeks('第1~3,5週'), [1, 2, 3, 5]);
    assert.throws(() => parseWorkbookWeeks('第0~20週'), /數值須介於 1 至 18/u);

    const parsed = parseTranscriptCsv('學期,科目代碼,課程名稱,學分,修別,分類,成績,狀態\n1141,22140012501,人工智慧程式設計,3,必修,major_required,98,passed');
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].course_type, 'required');
    assert.equal(parsed[0].credits, 3);
});

test('simulateProgressWithPlan 正確計入未修預排課並排除已修重複科目', () => {
    const base = {
        hasRequirement: true,
        summary: {
            earned_total: 84,
            required_total: 128,
            remaining_total: 44,
            progress_percent: 65.6,
            earned_mandatory: 61,
            required_mandatory: 78,
            remaining_mandatory: 17,
            mandatory_percent: 78.2,
            earned_elective: 23,
            required_elective: 50,
            remaining_elective: 27,
            elective_percent: 46,
        },
        records: [
            { course_code: '22140012401', course_name: '程式設計', status: 'passed' },
        ],
    };
    const sim = simulateProgressWithPlan(base, [
        { course_code: '22140012401', course_name: '程式設計', credits: 3, course_type_code: '3', is_closed: false },
        { course_code: '22140099901', course_name: '系統分析與設計', credits: 3, course_type_code: '3', is_closed: false },
        { course_code: '22140088801', course_name: '雲端安全選修', credits: 2, course_type_code: '7', is_closed: false },
        { course_code: '22140077701', course_name: '已關課測試', credits: 2, course_type_code: '7', is_closed: true },
    ]);
    assert.equal(sim.addedTotal, 5);
    assert.equal(sim.addedCoursesCount, 2);
    assert.equal(sim.summary.earned_total, 89);
    assert.equal(sim.summary.earned_mandatory, 64);
    assert.equal(sim.summary.earned_elective, 25);
    assert.equal(sim.summary.remaining_total, 39);
});
