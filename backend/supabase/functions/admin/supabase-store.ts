import type { AuthProfile } from '../_shared/auth.ts';
import { HttpError } from '../_shared/http.ts';
import { getServiceClient } from '../_shared/supabase-adapter.ts';
import { escapeLikePattern, normalizeSearchText } from '../_shared/validation.ts';
import { classifyImportBatch } from '../_shared/workbook-import.ts';

export interface AdminStore {
    listCourses(filters: { q: string; semester: string; state: string; page: number; pageSize: number }): Promise<{ items: Array<Record<string, unknown>>; total: number }>;
    upsertCourse(adminId: string, courseId: string | null, input: Record<string, unknown>, requestId: string): Promise<Record<string, unknown>>;
    setCourseArchived(adminId: string, courseId: string, archived: boolean, version: number | null, requestId: string): Promise<Record<string, unknown>>;
    exportCatalog(): Promise<Record<string, unknown>>;
    createImportPreview(adminId: string, rows: unknown[], requestId: string): Promise<Record<string, unknown>>;
    getImportPreview(adminId: string, batchId: string): Promise<Record<string, unknown> | null>;
    commitImportPreview(adminId: string, batchId: string, requestId: string): Promise<Record<string, unknown>>;
    listUsers(filters: { q: string; role: string; page: number; pageSize: number }): Promise<{ items: Array<Record<string, unknown>>; total: number }>;
    createStudentAccount(adminId: string, input: { account_id: string; full_name: string; password: string; department_code: string | null; admission_year: number | null; email: string }, requestId: string): Promise<Record<string, unknown>>;
    updateStudentProfile(adminId: string, userId: string, input: Record<string, unknown>, requestId: string): Promise<Record<string, unknown>>;
    listStudentCompletedCourses(studentId: string): Promise<Array<Record<string, unknown>>>;
    upsertCompletedCourse(adminId: string, recordId: string | null, studentId: string | null, input: Record<string, unknown>, requestId: string): Promise<Record<string, unknown>>;
    voidCompletedCourse(adminId: string, recordId: string, reason: string, version: number | null, requestId: string): Promise<Record<string, unknown>>;
    listGraduationRequirements(departmentId?: string): Promise<Array<Record<string, unknown>>>;
    upsertGraduationRequirement(adminId: string, reqId: string | null, input: Record<string, unknown>, requestId: string): Promise<Record<string, unknown>>;
    listAuditLogs(page: number, pageSize: number): Promise<{ items: Array<Record<string, unknown>>; total: number }>;
}

export function createSupabaseAdminStore(): AdminStore {
    return {
        async listCourses({ q, semester, state, page, pageSize }) {
            const client = getServiceClient();
            let query = client
                .from('courses')
                .select(`
                    id, course_key, semester, full_code, course_code, section, course_name, english_name,
                    department_id, credits, hours, course_type_code, course_type, grade, class_group,
                    is_closed, is_archived, version, updated_at,
                    source_serial, main_teacher, teachers, enrollment_total, enrollment_male, enrollment_female,
                    remarks, chinese_summary, english_summary,
                    old_main_teacher_code, old_subject_code, old_schedule_code, old_schedule_name, old_teacher_codes,
                    departments(department_code, department_name),
                    course_meetings(id, weekday, periods, periods_text, weeks, weeks_text, classroom)
                `, { count: 'exact' });
            if (semester) query = query.eq('semester', semester);
            if (state === 'archived') query = query.eq('is_archived', true);
            else if (state === 'listed') query = query.eq('is_archived', false);
            if (q) {
                const escaped = escapeLikePattern(normalizeSearchText(q));
                query = query.or(
                    `course_name.ilike.%${escaped}%,english_name.ilike.%${escaped}%,full_code.ilike.%${escaped}%,course_code.ilike.%${escaped}%,main_teacher.ilike.%${escaped}%,teachers.ilike.%${escaped}%`,
                );
            }
            const start = (page - 1) * pageSize;
            const { data, count, error } = await query
                .order('semester', { ascending: false })
                .order('full_code', { ascending: true })
                .range(start, start + pageSize - 1);
            if (error) throw error;
            return {
                items: (data ?? []).map(row => ({
                    ...row,
                    credits: Number(row.credits),
                    hours: Number(row.hours),
                })),
                total: Number(count ?? 0),
            };
        },

        async upsertCourse(adminId, courseId, input, requestId) {
            const client = getServiceClient();
            const { data, error } = await client.rpc('rpc_admin_upsert_course', {
                p_admin_id: adminId,
                p_course_id: courseId,
                p_semester: input.semester ?? null,
                p_full_code: input.full_code ?? null,
                p_course_code: input.course_code,
                p_section: input.section,
                p_course_name: input.course_name,
                p_english_name: input.english_name,
                p_department_id: input.department_id,
                p_credits: input.credits,
                p_hours: input.hours,
                p_course_type_code: input.course_type_code,
                p_course_type: input.course_type,
                p_grade: input.grade,
                p_class_group: input.class_group,
                p_is_closed: input.is_closed,
                p_meetings: input.meetings,
                p_expected_version: input.version ?? null,
                p_request_id: requestId,
                p_details: input.details ?? {},
            });
            if (error) throw error;
            return (data ?? {}) as Record<string, unknown>;
        },

        async setCourseArchived(adminId, courseId, archived, version, requestId) {
            const client = getServiceClient();
            const { data, error } = await client.rpc('rpc_admin_set_course_archived', {
                p_admin_id: adminId,
                p_course_id: courseId,
                p_archived: archived,
                p_expected_version: version,
                p_request_id: requestId,
            });
            if (error) throw error;
            return (data ?? {}) as Record<string, unknown>;
        },

        async exportCatalog() {
            const client = getServiceClient();
            const { data: depts, error: deptErr } = await client
                .from('departments')
                .select('department_code, department_name')
                .order('department_code');
            if (deptErr) throw deptErr;
            const departments = Object.fromEntries((depts ?? []).map(d => [d.department_code, d.department_name]));

            const allCourses: Array<Record<string, unknown>> = [];
            let from = 0;
            while (true) {
                const { data, error } = await client
                    .from('courses')
                    .select(`
                        course_key, semester, full_code, course_code, section, course_name, english_name,
                        credits, hours, course_type_code, course_type, grade, class_group, is_closed, is_archived,
                        source_serial, main_teacher, teachers, enrollment_total, enrollment_male, enrollment_female,
                        remarks, chinese_summary, english_summary,
                        old_main_teacher_code, old_subject_code, old_schedule_code, old_schedule_name, old_teacher_codes,
                        departments(department_code),
                        course_meetings(weekday, periods, periods_text, weeks, weeks_text, classroom)
                    `)
                    .order('course_key')
                    .range(from, from + 999);
                if (error) throw error;
                for (const c of data ?? []) {
                    const dept = c.departments as { department_code?: string } | null;
                    const meetings = Array.isArray(c.course_meetings) ? c.course_meetings : [];
                    allCourses.push({
                        id: c.course_key,
                        semester: c.semester,
                        fullCode: c.full_code,
                        departmentCode: dept?.department_code ?? '',
                        code: c.course_code,
                        section: c.section,
                        grade: c.grade,
                        classGroup: c.class_group,
                        name: c.course_name,
                        englishName: c.english_name,
                        typeCode: c.course_type_code,
                        type: c.course_type,
                        credits: Number(c.credits),
                        hours: Number(c.hours),
                        closed: c.is_closed,
                        archived: c.is_archived,
                        sourceSerial: c.source_serial ?? '',
                        mainTeacher: c.main_teacher ?? '',
                        teachers: c.teachers ?? '',
                        enrollmentTotal: Number(c.enrollment_total ?? 0),
                        enrollmentMale: Number(c.enrollment_male ?? 0),
                        enrollmentFemale: Number(c.enrollment_female ?? 0),
                        remarks: c.remarks ?? '',
                        chineseSummary: c.chinese_summary ?? '',
                        englishSummary: c.english_summary ?? '',
                        oldMainTeacherCode: c.old_main_teacher_code ?? '',
                        oldSubjectCode: c.old_subject_code ?? '',
                        oldScheduleCode: c.old_schedule_code ?? '',
                        oldScheduleName: c.old_schedule_name ?? '',
                        oldTeacherCodes: c.old_teacher_codes ?? '',
                        meetings: meetings.map((m: Record<string, unknown>) => ({
                            day: m.weekday,
                            periods: m.periods,
                            periodsText: m.periods_text,
                            weeks: m.weeks,
                            weeksText: m.weeks_text,
                            room: m.classroom,
                        })),
                    });
                }
                if ((data ?? []).length < 1000) break;
                from += 1000;
            }
            return { version: 1, exportedAt: new Date().toISOString(), departments, courses: allCourses };
        },

        async createImportPreview(adminId, rows, requestId) {
            const client = getServiceClient();
            const candidateKeys = [...new Set(
                rows
                    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && !Array.isArray(r)))
                    .map(r => `${String(r.semester ?? '').trim()}:${String(r.fullCode ?? '').trim().toUpperCase()}`)
                    .filter(k => k.length > 2 && !k.startsWith(':') && !k.endsWith(':')),
            )];
            const [{ data: stateRow }, { data: deptRows }, courseKeyRes] = await Promise.all([
                client.from('catalog_state').select('revision').eq('id', 1).single(),
                client.from('departments').select('department_code, department_name'),
                candidateKeys.length
                    ? client.from('courses').select('course_key').in('course_key', candidateKeys)
                    : Promise.resolve({ data: [] as Array<{ course_key: string }>, error: null }),
            ]);
            if (courseKeyRes.error) throw courseKeyRes.error;
            const existingCourseKeys = new Set((courseKeyRes.data ?? []).map(r => String(r.course_key)));
            const existingDepts = new Map((deptRows ?? []).map(d => [String(d.department_code), String(d.department_name)]));

            const { classified, summary } = classifyImportBatch({
                rows,
                existingCourseKeys,
                existingDepartments: existingDepts,
            });

            const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rows)));
            const contentHash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');

            const { data: batch, error: batchErr } = await client
                .from('catalog_import_batches')
                .insert({
                    created_by: adminId,
                    status: 'preview',
                    base_revision: Number(stateRow?.revision ?? 1),
                    total_rows: summary.total,
                    insert_count: summary.insert,
                    update_count: summary.update,
                    skip_count: summary.skip,
                    error_count: summary.error,
                    content_hash: contentHash,
                    expires_at: expiresAt,
                })
                .select('*')
                .single();
            if (batchErr) throw batchErr;

            const rowPayloads = classified.map(item => ({
                batch_id: batch.id,
                row_no: item.rowNo,
                action: item.action,
                course_key: item.courseKey,
                payload: item.payload,
                error_code: item.errorCode,
                error_message: item.errorMessage,
            }));
            const { error: rowsErr } = await client.from('catalog_import_rows').insert(rowPayloads);
            if (rowsErr) throw rowsErr;

            await client.rpc('rpc_write_audit_log', {
                p_actor_id: adminId,
                p_actor_role: 'admin',
                p_action: 'catalog_import.preview',
                p_target_table: 'catalog_import_batches',
                p_target_id: batch.id,
                p_request_id: requestId,
                p_outcome: 'success',
                p_details: summary,
            });

            return { batch, summary, rows: classified };
        },

        async getImportPreview(adminId, batchId) {
            const client = getServiceClient();
            const { data: batch, error } = await client
                .from('catalog_import_batches')
                .select('*')
                .eq('id', batchId)
                .eq('created_by', adminId)
                .maybeSingle();
            if (error) throw error;
            if (!batch) return null;
            const { data: rows, error: rowsErr } = await client
                .from('catalog_import_rows')
                .select('row_no, action, course_key, error_code, error_message')
                .eq('batch_id', batchId)
                .order('row_no');
            if (rowsErr) throw rowsErr;
            return { batch, rows: rows ?? [] };
        },

        async commitImportPreview(adminId, batchId, requestId) {
            const client = getServiceClient();
            const { data, error } = await client.rpc('rpc_commit_import_batch', {
                p_admin_id: adminId,
                p_batch_id: batchId,
                p_request_id: requestId,
            });
            if (error) throw error;
            return (data ?? {}) as Record<string, unknown>;
        },

        async listUsers({ q, role, page, pageSize }) {
            const client = getServiceClient();
            let query = client
                .from('profiles')
                .select(`
                    id, account_id, email, full_name, role, department_id, admission_year, is_active, version, created_at,
                    departments(department_code, department_name)
                `, { count: 'exact' });
            if (role === 'student' || role === 'admin') query = query.eq('role', role);
            if (q) {
                const escaped = escapeLikePattern(normalizeSearchText(q));
                query = query.or(`email.ilike.%${escaped}%,full_name.ilike.%${escaped}%,account_id.ilike.%${escaped}%`);
            }
            const start = (page - 1) * pageSize;
            const { data, count, error } = await query
                .order('created_at', { ascending: false })
                .range(start, start + pageSize - 1);
            if (error) throw error;
            return { items: data ?? [], total: Number(count ?? 0) };
        },

        async createStudentAccount(adminId, input, requestId) {
            const client = getServiceClient();
            const { data: dup } = await client
                .from('profiles')
                .select('id')
                .ilike('account_id', escapeLikePattern(input.account_id))
                .maybeSingle();
            if (dup) throw new HttpError(409, 'DUPLICATE_ACCOUNT_ID', '此學號已存在');

            const { data: created, error } = await client.auth.admin.createUser({
                email: input.email,
                password: input.password,
                email_confirm: true,
                user_metadata: {
                    account_id: input.account_id,
                    full_name: input.full_name,
                    department_code: input.department_code ?? undefined,
                    admission_year: input.admission_year ?? undefined,
                },
            });
            if (error || !created?.user) {
                throw new HttpError(422, 'CREATE_STUDENT_FAILED', error?.message || '建立學生帳號失敗');
            }
            const { data: prof, error: profErr } = await client.rpc('rpc_provision_demo_profile', {
                p_user_id: created.user.id,
                p_full_name: input.full_name,
                p_role: 'student',
                p_department_code: input.department_code,
                p_admission_year: input.admission_year,
                p_account_id: input.account_id,
            });
            if (profErr) throw profErr;

            await client.rpc('rpc_write_audit_log', {
                p_actor_id: adminId,
                p_actor_role: 'admin',
                p_action: 'student.create',
                p_target_table: 'profiles',
                p_target_id: created.user.id,
                p_request_id: requestId,
                p_outcome: 'success',
                p_details: { account_id: input.account_id },
            });
            return (prof ?? {}) as Record<string, unknown>;
        },

        async updateStudentProfile(adminId, userId, input, requestId) {
            const client = getServiceClient();
            const { data, error } = await client.rpc('rpc_admin_update_student_profile', {
                p_admin_id: adminId,
                p_target_user_id: userId,
                p_full_name: input.full_name,
                p_department_id: input.department_id,
                p_clear_department: input.clear_department,
                p_admission_year: input.admission_year,
                p_clear_admission_year: input.clear_admission_year,
                p_is_active: input.is_active,
                p_expected_version: input.version,
                p_request_id: requestId,
            });
            if (error) throw error;
            return (data ?? {}) as Record<string, unknown>;
        },

        async listStudentCompletedCourses(studentId) {
            const client = getServiceClient();
            const { data, error } = await client
                .from('completed_courses')
                .select('*')
                .eq('user_id', studentId)
                .is('voided_at', null)
                .order('semester', { ascending: false })
                .order('course_code', { ascending: true });
            if (error) throw error;
            return (data ?? []).map(r => ({ ...r, credits: Number(r.credits) }));
        },

        async upsertCompletedCourse(adminId, recordId, studentId, input, requestId) {
            const client = getServiceClient();
            const { data, error } = await client.rpc('rpc_admin_upsert_completed_course', {
                p_admin_id: adminId,
                p_record_id: recordId,
                p_student_id: studentId,
                p_course_id: input.course_id,
                p_course_code: input.course_code,
                p_course_name: input.course_name,
                p_semester: input.semester,
                p_attempt_key: input.attempt_key,
                p_credits: input.credits,
                p_course_type: input.course_type,
                p_course_category: input.course_category,
                p_grade: input.grade,
                p_status: input.status,
                p_expected_version: input.version,
                p_request_id: requestId,
            });
            if (error) throw error;
            return (data ?? {}) as Record<string, unknown>;
        },

        async voidCompletedCourse(adminId, recordId, reason, version, requestId) {
            const client = getServiceClient();
            const { data, error } = await client.rpc('rpc_admin_void_completed_course', {
                p_admin_id: adminId,
                p_record_id: recordId,
                p_void_reason: reason,
                p_expected_version: version,
                p_request_id: requestId,
            });
            if (error) throw error;
            return (data ?? {}) as Record<string, unknown>;
        },

        async listGraduationRequirements(departmentId) {
            const client = getServiceClient();
            let query = client
                .from('graduation_requirements')
                .select('*, departments(department_code, department_name)')
                .order('admission_year', { ascending: false });
            if (departmentId) query = query.eq('department_id', departmentId);
            const { data, error } = await query;
            if (error) throw error;
            return data ?? [];
        },

        async upsertGraduationRequirement(adminId, reqId, input, requestId) {
            const client = getServiceClient();
            const fields = {
                required_total: input.required_total,
                required_mandatory: input.required_mandatory,
                required_elective: input.required_elective,
                required_general: input.required_general,
                required_university_mandatory: input.required_university_mandatory,
                required_department_mandatory: input.required_department_mandatory,
                required_professional_elective: input.required_professional_elective,
                retake_policy: input.retake_policy,
                rule_note: input.rule_note,
                is_active: input.is_active,
            };
            let result;
            if (!reqId) {
                const { data, error } = await client
                    .from('graduation_requirements')
                    .insert({
                        department_id: input.department_id,
                        admission_year: input.admission_year,
                        ...fields,
                    })
                    .select('*')
                    .single();
                if (error) throw error;
                result = data;
            } else {
                let query = client.from('graduation_requirements').update(fields).eq('id', reqId);
                if (input.version !== null) query = query.eq('version', input.version);
                const { data, error } = await query.select('*').maybeSingle();
                if (error) throw error;
                if (!data) throw new HttpError(409, 'VERSION_CONFLICT', '門檻設定不存在或已被他人更新');
                result = data;
            }

            await client.rpc('rpc_write_audit_log', {
                p_actor_id: adminId,
                p_actor_role: 'admin',
                p_action: reqId ? 'graduation_requirement.update' : 'graduation_requirement.create',
                p_target_table: 'graduation_requirements',
                p_target_id: String(result.id),
                p_request_id: requestId,
                p_outcome: 'success',
                p_details: { department_id: result.department_id, admission_year: result.admission_year },
            });
            return result;
        },

        async listAuditLogs(page, pageSize) {
            const client = getServiceClient();
            const start = (page - 1) * pageSize;
            const { data, count, error } = await client
                .from('audit_logs')
                .select('*', { count: 'exact' })
                .order('created_at', { ascending: false })
                .range(start, start + pageSize - 1);
            if (error) throw error;
            return { items: data ?? [], total: Number(count ?? 0) };
        },
    };
}
