import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { convertCourseWorkbook } from './import-course-workbook.mjs';
import { loadLocalEnv, requiredEnv } from './lib/env.mjs';

const CHUNK_SIZE = 300;

function chunks(list, size = CHUNK_SIZE) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

function canonicalSubjectKey(code, name) {
    return `${code.toUpperCase()}:${name.trim().replace(/\s+/gu, ' ').toLowerCase()}`;
}

async function fetchAllMap(supabase, table, keyCol, valCol) {
    const map = new Map();
    let from = 0;
    const pageSize = 1000;
    while (true) {
        const { data, error } = await supabase
            .from(table)
            .select(`${keyCol}, ${valCol}`)
            .order(keyCol)
            .range(from, from + pageSize - 1);
        if (error) throw error;
        for (const row of data ?? []) map.set(row[keyCol], row[valCol]);
        if ((data ?? []).length < pageSize) break;
        from += pageSize;
    }
    return map;
}

export async function syncWorkbookToSupabase(workbookPath = '課程查詢.xlsx') {
    await loadLocalEnv();
    const supabaseUrl = requiredEnv('SUPABASE_URL');
    const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    const supabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
    });

    const bytes = await readFile(workbookPath);
    const doc = convertCourseWorkbook(bytes);

    // 1. 同步系所 (75 筆)
    const deptRows = Object.entries(doc.departments).map(([department_code, department_name]) => ({
        department_code,
        department_name,
        is_active: true,
    }));
    for (const batch of chunks(deptRows, 100)) {
        const { error } = await supabase.from('departments').upsert(batch, { onConflict: 'department_code' });
        if (error) throw error;
    }
    const deptMap = await fetchAllMap(supabase, 'departments', 'department_code', 'id');

    // 2. 同步標準科目 (course_subjects)
    const subjectByKey = new Map();
    for (const c of doc.courses) {
        const key = canonicalSubjectKey(c.code, c.name);
        if (!subjectByKey.has(key)) {
            subjectByKey.set(key, { canonical_key: key, course_code: c.code, course_name: c.name });
        }
    }
    for (const batch of chunks([...subjectByKey.values()], 400)) {
        const { error } = await supabase.from('course_subjects').upsert(batch, { onConflict: 'canonical_key' });
        if (error) throw error;
    }
    const subjectMap = await fetchAllMap(supabase, 'course_subjects', 'canonical_key', 'id');

    // 3. 同步課程主表 (8,875 班，含完整 32 欄教師／人數／備註／摘要／舊碼)
    const courseRows = doc.courses.map(c => ({
        course_key: c.id,
        semester: c.semester,
        full_code: c.fullCode,
        course_code: c.code,
        section: c.section,
        course_name: c.name,
        english_name: c.englishName,
        department_id: deptMap.get(c.departmentCode),
        subject_id: subjectMap.get(canonicalSubjectKey(c.code, c.name)),
        credits: c.credits,
        hours: c.hours,
        course_type_code: c.typeCode,
        course_type: c.type,
        grade: c.grade,
        class_group: c.classGroup,
        is_closed: Boolean(c.closed),
        is_archived: Boolean(c.archived),
        source_serial: c.sourceSerial ?? '',
        main_teacher: c.mainTeacher ?? '',
        teachers: c.teachers ?? '',
        enrollment_total: Number(c.enrollmentTotal ?? 0),
        enrollment_male: Number(c.enrollmentMale ?? 0),
        enrollment_female: Number(c.enrollmentFemale ?? 0),
        remarks: c.remarks ?? '',
        chinese_summary: c.chineseSummary ?? '',
        english_summary: c.englishSummary ?? '',
        old_main_teacher_code: c.oldMainTeacherCode ?? '',
        old_subject_code: c.oldSubjectCode ?? '',
        old_schedule_code: c.oldScheduleCode ?? '',
        old_schedule_name: c.oldScheduleName ?? '',
        old_teacher_codes: c.oldTeacherCodes ?? '',
    }));
    for (const batch of chunks(courseRows, CHUNK_SIZE)) {
        const { error } = await supabase.from('courses').upsert(batch, { onConflict: 'course_key' });
        if (error) throw error;
    }
    const courseIdMap = await fetchAllMap(supabase, 'courses', 'course_key', 'id');

    // 4. 同步上課時段 (course_meetings)
    for (const batchCourses of chunks(doc.courses, 200)) {
        const batchCourseIds = batchCourses.map(c => courseIdMap.get(c.id)).filter(Boolean);
        const { error: delErr } = await supabase.from('course_meetings').delete().in('course_id', batchCourseIds);
        if (delErr) throw delErr;

        const meetingRows = [];
        for (const c of batchCourses) {
            const cid = courseIdMap.get(c.id);
            for (const m of c.meetings) {
                meetingRows.push({
                    course_id: cid,
                    weekday: m.day,
                    periods: m.periods,
                    periods_text: m.periodsText,
                    weeks: m.weeks,
                    weeks_text: m.weeksText,
                    classroom: m.room,
                });
            }
        }
        if (meetingRows.length) {
            const { error: insErr } = await supabase.from('course_meetings').insert(meetingRows);
            if (insErr) throw insErr;
        }
    }

    return {
        incomingRows: doc.stats.incomingRows,
        departments: deptRows.length,
        subjects: subjectByKey.size,
        courses: courseRows.length,
    };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    try {
        const summary = await syncWorkbookToSupabase(process.argv[2] || '課程查詢.xlsx');
        console.log(`Supabase 課程匯入完成：原始 ${summary.incomingRows} 列 → ${summary.courses} 班、${summary.subjects} 門科目、${summary.departments} 個系所。`);
    } catch (error) {
        console.error('匯入失敗：', error.message || error);
        process.exitCode = 1;
    }
}
