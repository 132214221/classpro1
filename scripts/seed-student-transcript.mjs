import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadLocalEnv, requiredEnv } from './lib/env.mjs';

export const STUDENT_TRANSCRIPT_ROWS = [
    // 113 學年第 1 學期 (實得 18 學分)
    { semester: '1131', course_type: 'required', course_category: 'other', course_code: '44010521', course_name: '操行', credits: 0, grade: '85' },
    { semester: '1131', course_type: 'required', course_category: 'general_required', course_code: '22140021301', course_name: '資訊素養與網路運用', credits: 2, grade: '82' },
    { semester: '1131', course_type: 'required', course_category: 'general_required', course_code: '22140174601', course_name: '體育-基本運動素養', credits: 0, grade: '86' },
    { semester: '1131', course_type: 'required', course_category: 'general_required', course_code: '21140105701', course_name: '英文二', credits: 2, grade: '86' },
    { semester: '1131', course_type: 'required', course_category: 'general_required', course_code: '21140105801', course_name: '英語聽講練習二', credits: 1, grade: '89' },
    { semester: '1131', course_type: 'required', course_category: 'general_required', course_code: '21140000001', course_name: '國文一', credits: 2, grade: '70' },
    { semester: '1131', course_type: 'required', course_category: 'general_required', course_code: '22140002801', course_name: '世界文明史', credits: 2, grade: '89' },
    { semester: '1131', course_type: 'required', course_category: 'major_required', course_code: '22140005901', course_name: '企業概論', credits: 3, grade: '78' },
    { semester: '1131', course_type: 'required', course_category: 'major_required', course_code: '22140012401', course_name: '程式設計', credits: 3, grade: '97' },
    { semester: '1131', course_type: 'required', course_category: 'major_required', course_code: '22140007501', course_name: '微積分', credits: 3, grade: '75' },

    // 113 學年第 2 學期 (實得 19 學分)
    { semester: '1132', course_type: 'required', course_category: 'other', course_code: '44010522', course_name: '操行', credits: 0, grade: '85' },
    { semester: '1132', course_type: 'required', course_category: 'general_required', course_code: '22140002101', course_name: '環境教育', credits: 2, grade: '74' },
    { semester: '1132', course_type: 'required', course_category: 'general_required', course_code: '11120173901', course_name: '體育-跑步訓練', credits: 0, grade: '88' },
    { semester: '1132', course_type: 'required', course_category: 'general_required', course_code: '22140171901', course_name: '體育-籃球2', credits: 0, grade: '90' },
    { semester: '1132', course_type: 'required', course_category: 'general_required', course_code: '21140105901', course_name: '英語聽講練習三', credits: 1, grade: '93' },
    { semester: '1132', course_type: 'required', course_category: 'general_required', course_code: '31140000101', course_name: '國文二', credits: 2, grade: '85' },
    { semester: '1132', course_type: 'required', course_category: 'general_required', course_code: '21140022401', course_name: '進階英文', credits: 2, grade: '90' },
    { semester: '1132', course_type: 'required', course_category: 'major_required', course_code: '22140006001', course_name: '資訊管理概論', credits: 3, grade: '89' },
    { semester: '1132', course_type: 'required', course_category: 'major_required', course_code: '22140004701', course_name: '統計學', credits: 2, grade: '92' },
    { semester: '1132', course_type: 'required', course_category: 'major_required', course_code: '22140120001', course_name: '程式設計案例與應用', credits: 3, grade: '87' },
    { semester: '1132', course_type: 'required', course_category: 'major_required', course_code: '22140162101', course_name: '健康科技導論', credits: 2, grade: '84' },
    { semester: '1132', course_type: 'required', course_category: 'major_required', course_code: '22140011801', course_name: '多媒體製作與應用', credits: 2, grade: '92' },
    { semester: '1132', course_type: 'required', course_category: 'major_required', course_code: '22140003301', course_name: '服務學習', credits: 0, grade: '95' },

    // 114 學年第 1 學期 (實得 22 學分)
    { semester: '1141', course_type: 'required', course_category: 'other', course_code: '44020521', course_name: '操行', credits: 0, grade: '85' },
    { semester: '1141', course_type: 'required', course_category: 'general_required', course_code: '21140106101', course_name: '職場英文', credits: 2, grade: '91' },
    { semester: '1141', course_type: 'required', course_category: 'general_required', course_code: '21140172601', course_name: '體育-匹克球', credits: 0, grade: '82' },
    { semester: '1141', course_type: 'required', course_category: 'major_required', course_code: '22140012501', course_name: '人工智慧程式設計', credits: 3, grade: '98' },
    { semester: '1141', course_type: 'required', course_category: 'major_required', course_code: '22140152301', course_name: '進階統計學應用', credits: 2, grade: '99' },
    { semester: '1141', course_type: 'required', course_category: 'major_required', course_code: '22140004501', course_name: '會計學', credits: 3, grade: '83' },
    { semester: '1141', course_type: 'required', course_category: 'major_required', course_code: '22140006101', course_name: '醫療資訊概論', credits: 3, grade: '91' },
    { semester: '1141', course_type: 'elective', course_category: 'major_elective', course_code: '22140002201', course_name: '電腦軟體整合應用', credits: 2, grade: '84' },
    { semester: '1141', course_type: 'elective', course_category: 'general_elective', course_code: '22140160601', course_name: '全民國防', credits: 2, grade: '74' },
    { semester: '1141', course_type: 'elective', course_category: 'major_elective', course_code: '22140119601', course_name: '程式設計邏輯', credits: 3, grade: '96' },
    { semester: '1141', course_type: 'elective', course_category: 'major_elective', course_code: '23140133301', course_name: '銀髮族健康休閒規劃', credits: 2, grade: '70' },

    // 114 學年第 2 學期 (實得 25 學分)
    { semester: '1142', course_type: 'required', course_category: 'other', course_code: '44020522', course_name: '操行', credits: 0, grade: '85' },
    { semester: '1142', course_type: 'required', course_category: 'general_required', course_code: '22140002401', course_name: '法律倫理與生活', credits: 2, grade: '95' },
    { semester: '1142', course_type: 'required', course_category: 'major_required', course_code: '22140013301', course_name: '資料庫管理系統', credits: 3, grade: '90' },
    { semester: '1142', course_type: 'required', course_category: 'major_required', course_code: '22140014501', course_name: '資料結構', credits: 3, grade: '94' },
    { semester: '1142', course_type: 'required', course_category: 'major_required', course_code: '22140008001', course_name: '作業系統', credits: 3, grade: '98' },
    { semester: '1142', course_type: 'elective', course_category: 'general_elective', course_code: '11330029101', course_name: '生命教育', credits: 2, grade: '90' },
    { semester: '1142', course_type: 'elective', course_category: 'general_elective', course_code: '22140022201', course_name: '防衛動員', credits: 2, grade: '81' },
    { semester: '1142', course_type: 'elective', course_category: 'major_elective', course_code: '13140158201', course_name: '長照政策與行銷概論', credits: 2, grade: '76' },
    { semester: '1142', course_type: 'elective', course_category: 'major_elective', course_code: '23140133201', course_name: '特殊族群健康休閒規劃', credits: 2, grade: '87' },
    { semester: '1142', course_type: 'elective', course_category: 'major_elective', course_code: '22140041901', course_name: '提示工程與商務應用', credits: 3, grade: '98' },
    { semester: '1142', course_type: 'elective', course_category: 'major_elective', course_code: '22140013101', course_name: '網路程式設計', credits: 3, grade: '98' },
];

export async function seedStudentTranscript({
    studentAccountId,
    adminAccountId,
} = {}) {
    await loadLocalEnv();
    const resolvedStudentId = (studentAccountId || process.env.STUDENT_ACCOUNT_ID || process.env.DEMO_STUDENT_ACCOUNT_ID || '').trim();
    const resolvedAdminId = (adminAccountId || process.env.ADMIN_ACCOUNT_ID || process.env.DEMO_ADMIN_ACCOUNT_ID || '').trim();
    if (!resolvedStudentId || !resolvedAdminId) {
        throw new Error('缺少學生或管理員帳號參數，請設定 STUDENT_ACCOUNT_ID（或 DEMO_STUDENT_ACCOUNT_ID）與 ADMIN_ACCOUNT_ID（或 DEMO_ADMIN_ACCOUNT_ID）。');
    }

    const supabase = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), {
        auth: { autoRefreshToken: false, persistSession: false },
    });

    const [{ data: stu, error: stuErr }, { data: adm, error: admErr }] = await Promise.all([
        supabase.from('profiles').select('id, account_id').eq('account_id', resolvedStudentId).single(),
        supabase.from('profiles').select('id, account_id').eq('account_id', resolvedAdminId).single(),
    ]);
    if (stuErr || !stu) throw new Error(`找不到學生帳號：${resolvedStudentId}`);
    if (admErr || !adm) throw new Error(`找不到管理員帳號：${resolvedAdminId}`);

    // 先取得目前該生未作廢的紀錄，避免重跑重複或衝突
    const { data: existingRows, error: exErr } = await supabase
        .from('completed_courses')
        .select('id, semester, course_code, version')
        .eq('user_id', stu.id)
        .is('voided_at', null);
    if (exErr) throw exErr;

    const existingMap = new Map((existingRows ?? []).map(r => [`${r.semester}:${r.course_code}`, r]));

    let inserted = 0;
    let updated = 0;
    for (const row of STUDENT_TRANSCRIPT_ROWS) {
        const key = `${row.semester}:${row.course_code}`;
        const existing = existingMap.get(key);
        const { error } = await supabase.rpc('rpc_admin_upsert_completed_course', {
            p_admin_id: adm.id,
            p_record_id: existing?.id ?? null,
            p_student_id: existing ? null : stu.id,
            p_course_id: null,
            p_course_code: row.course_code,
            p_course_name: row.course_name,
            p_semester: row.semester,
            p_attempt_key: 'regular',
            p_credits: row.credits,
            p_course_type: row.course_type,
            p_course_category: row.course_category,
            p_grade: row.grade,
            p_status: 'passed',
            p_expected_version: existing?.version ?? null,
            p_request_id: null,
        });
        if (error) throw error;
        if (existing) updated += 1;
        else inserted += 1;
    }

    return { studentAccountId: resolvedStudentId, total: STUDENT_TRANSCRIPT_ROWS.length, inserted, updated };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    try {
        const res = await seedStudentTranscript();
        console.log(`已匯入學生 ${res.studentAccountId} 正式修課紀錄：共 ${res.total} 筆（新增 ${res.inserted}、更新 ${res.updated}）。`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
