-- =============================================================================
-- 北護課程查詢系統 (classpro) - Admin Transactional RPCs Migration 0004
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 管理員確認／更新學生學籍與啟用狀態（不得修改 role）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_admin_update_student_profile(
    p_admin_id uuid,
    p_target_user_id uuid,
    p_full_name text DEFAULT NULL,
    p_department_id uuid DEFAULT NULL,
    p_clear_department boolean DEFAULT false,
    p_admission_year smallint DEFAULT NULL,
    p_clear_admission_year boolean DEFAULT false,
    p_is_active boolean DEFAULT NULL,
    p_expected_version bigint DEFAULT NULL,
    p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin public.profiles%ROWTYPE;
    v_target public.profiles%ROWTYPE;
BEGIN
    PERFORM set_config('app.admin_context', 'on', true);

    SELECT * INTO v_admin FROM public.profiles WHERE id = p_admin_id;
    IF NOT FOUND OR v_admin.role <> 'admin' OR NOT v_admin.is_active THEN
        RAISE EXCEPTION 'FORBIDDEN: 僅啟用中之管理員可執行此操作' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_target FROM public.profiles WHERE id = p_target_user_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'USER_NOT_FOUND: 找不到指定使用者' USING ERRCODE = 'P0001';
    END IF;

    IF p_expected_version IS NOT NULL AND v_target.version <> p_expected_version THEN
        RAISE EXCEPTION 'VERSION_CONFLICT: 使用者資料已被更新，請重新整理後再試' USING ERRCODE = 'P0001';
    END IF;

    IF v_target.id = p_admin_id AND p_is_active = false THEN
        RAISE EXCEPTION 'SELF_DEACTIVATE_FORBIDDEN: 不可停用目前登入的管理員帳號' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.profiles
    SET full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
        department_id = CASE
            WHEN p_clear_department THEN NULL
            WHEN p_department_id IS NOT NULL THEN p_department_id
            ELSE department_id
        END,
        admission_year = CASE
            WHEN p_clear_admission_year THEN NULL
            WHEN p_admission_year IS NOT NULL THEN p_admission_year
            ELSE admission_year
        END,
        is_active = coalesce(p_is_active, is_active)
    WHERE id = p_target_user_id
    RETURNING * INTO v_target;

    PERFORM public.rpc_write_audit_log(
        p_admin_id, 'admin', 'profile.admin_update', 'profiles', p_target_user_id::text, p_request_id, 'success',
        jsonb_build_object('department_id', v_target.department_id, 'admission_year', v_target.admission_year, 'is_active', v_target.is_active)
    );

    RETURN jsonb_build_object(
        'id', v_target.id,
        'full_name', v_target.full_name,
        'role', v_target.role,
        'department_id', v_target.department_id,
        'admission_year', v_target.admission_year,
        'is_active', v_target.is_active,
        'version', v_target.version
    );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. 管理員新增／編輯課程與時段（原子更新 courses + course_meetings）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_admin_upsert_course(
    p_admin_id uuid,
    p_course_id uuid DEFAULT NULL,
    p_semester text DEFAULT NULL,
    p_full_code text DEFAULT NULL,
    p_course_code text DEFAULT NULL,
    p_section text DEFAULT '',
    p_course_name text DEFAULT NULL,
    p_english_name text DEFAULT '',
    p_department_id uuid DEFAULT NULL,
    p_credits numeric DEFAULT NULL,
    p_hours numeric DEFAULT 0,
    p_course_type_code text DEFAULT NULL,
    p_course_type text DEFAULT NULL,
    p_grade text DEFAULT NULL,
    p_class_group text DEFAULT NULL,
    p_is_closed boolean DEFAULT false,
    p_meetings jsonb DEFAULT '[]'::jsonb,
    p_expected_version bigint DEFAULT NULL,
    p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin public.profiles%ROWTYPE;
    v_course public.courses%ROWTYPE;
    v_subject_id uuid;
    v_item jsonb;
    v_periods smallint[];
    v_weeks smallint[];
    v_action text;
BEGIN
    SELECT * INTO v_admin FROM public.profiles WHERE id = p_admin_id;
    IF NOT FOUND OR v_admin.role <> 'admin' OR NOT v_admin.is_active THEN
        RAISE EXCEPTION 'FORBIDDEN: 僅啟用中之管理員可管理課程' USING ERRCODE = 'P0001';
    END IF;

    IF p_course_id IS NULL THEN
        v_action := 'course.create';
        v_subject_id := public.resolve_course_subject(p_course_code, p_course_name);
        INSERT INTO public.courses (
            course_key, semester, full_code, course_code, section, course_name, english_name,
            department_id, subject_id, credits, hours, course_type_code, course_type,
            grade, class_group, is_closed, is_archived
        ) VALUES (
            trim(p_semester) || ':' || upper(trim(p_full_code)),
            trim(p_semester), upper(trim(p_full_code)), upper(trim(p_course_code)),
            trim(coalesce(p_section, '')), trim(p_course_name), trim(coalesce(p_english_name, '')),
            p_department_id, v_subject_id, p_credits, coalesce(p_hours, 0),
            trim(p_course_type_code), trim(p_course_type), trim(p_grade), trim(p_class_group),
            coalesce(p_is_closed, false), false
        )
        RETURNING * INTO v_course;
    ELSE
        v_action := 'course.update';
        SELECT * INTO v_course FROM public.courses WHERE id = p_course_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'COURSE_NOT_FOUND: 找不到要更新的課程' USING ERRCODE = 'P0001';
        END IF;
        IF p_expected_version IS NOT NULL AND v_course.version <> p_expected_version THEN
            RAISE EXCEPTION 'VERSION_CONFLICT: 課程資料已被更新，請重新載入後再試' USING ERRCODE = 'P0001';
        END IF;

        v_subject_id := public.resolve_course_subject(p_course_code, p_course_name);

        UPDATE public.courses
        SET course_code = upper(trim(p_course_code)),
            section = trim(coalesce(p_section, '')),
            course_name = trim(p_course_name),
            english_name = trim(coalesce(p_english_name, '')),
            department_id = p_department_id,
            subject_id = v_subject_id,
            credits = p_credits,
            hours = coalesce(p_hours, 0),
            course_type_code = trim(p_course_type_code),
            course_type = trim(p_course_type),
            grade = trim(p_grade),
            class_group = trim(p_class_group),
            is_closed = coalesce(p_is_closed, false)
        WHERE id = p_course_id
        RETURNING * INTO v_course;

        DELETE FROM public.course_meetings WHERE course_id = p_course_id;
    END IF;

    IF jsonb_typeof(coalesce(p_meetings, '[]'::jsonb)) <> 'array' THEN
        RAISE EXCEPTION 'INVALID_MEETINGS: 上課時段格式必須為陣列' USING ERRCODE = 'P0001';
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(coalesce(p_meetings, '[]'::jsonb)) LOOP
        SELECT ARRAY(SELECT (x)::smallint FROM jsonb_array_elements_text(v_item -> 'periods') AS x)
        INTO v_periods;

        IF v_item -> 'weeks' IS NULL OR jsonb_typeof(v_item -> 'weeks') = 'null' THEN
            v_weeks := NULL;
        ELSE
            SELECT ARRAY(SELECT (x)::smallint FROM jsonb_array_elements_text(v_item -> 'weeks') AS x)
            INTO v_weeks;
        END IF;

        INSERT INTO public.course_meetings (
            course_id, weekday, periods, periods_text, weeks, weeks_text, classroom
        ) VALUES (
            v_course.id,
            (v_item ->> 'weekday')::smallint,
            v_periods,
            coalesce(v_item ->> 'periods_text', array_to_string(v_periods, ',')),
            v_weeks,
            coalesce(v_item ->> 'weeks_text', ''),
            trim(coalesce(v_item ->> 'classroom', ''))
        );
    END LOOP;

    PERFORM public.rpc_write_audit_log(
        p_admin_id, 'admin', v_action, 'courses', v_course.id::text, p_request_id, 'success',
        jsonb_build_object('course_key', v_course.course_key)
    );

    RETURN jsonb_build_object('id', v_course.id, 'course_key', v_course.course_key, 'version', v_course.version);
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. 管理員下架／復原課程
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_admin_set_course_archived(
    p_admin_id uuid,
    p_course_id uuid,
    p_archived boolean,
    p_expected_version bigint DEFAULT NULL,
    p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin public.profiles%ROWTYPE;
    v_course public.courses%ROWTYPE;
BEGIN
    SELECT * INTO v_admin FROM public.profiles WHERE id = p_admin_id;
    IF NOT FOUND OR v_admin.role <> 'admin' OR NOT v_admin.is_active THEN
        RAISE EXCEPTION 'FORBIDDEN: 僅啟用中之管理員可下架或復原課程' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_course FROM public.courses WHERE id = p_course_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'COURSE_NOT_FOUND: 找不到指定課程' USING ERRCODE = 'P0001';
    END IF;

    IF p_expected_version IS NOT NULL AND v_course.version <> p_expected_version THEN
        RAISE EXCEPTION 'VERSION_CONFLICT: 課程資料已被更新，請重新整理後再試' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.courses
    SET is_archived = p_archived
    WHERE id = p_course_id
    RETURNING * INTO v_course;

    PERFORM public.rpc_write_audit_log(
        p_admin_id, 'admin',
        CASE WHEN p_archived THEN 'course.archive' ELSE 'course.restore' END,
        'courses', v_course.id::text, p_request_id, 'success',
        jsonb_build_object('course_key', v_course.course_key)
    );

    RETURN jsonb_build_object('id', v_course.id, 'is_archived', v_course.is_archived, 'version', v_course.version);
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. 管理員新增／修改／作廢正式歷年修課紀錄
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_admin_upsert_completed_course(
    p_admin_id uuid,
    p_record_id uuid DEFAULT NULL,
    p_student_id uuid DEFAULT NULL,
    p_course_id uuid DEFAULT NULL,
    p_course_code text DEFAULT NULL,
    p_course_name text DEFAULT NULL,
    p_semester text DEFAULT NULL,
    p_attempt_key text DEFAULT 'regular',
    p_credits numeric DEFAULT NULL,
    p_course_type text DEFAULT NULL,
    p_course_category text DEFAULT 'major_elective',
    p_grade text DEFAULT '',
    p_status text DEFAULT NULL,
    p_expected_version bigint DEFAULT NULL,
    p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin public.profiles%ROWTYPE;
    v_rec public.completed_courses%ROWTYPE;
    v_subject_id uuid;
BEGIN
    SELECT * INTO v_admin FROM public.profiles WHERE id = p_admin_id;
    IF NOT FOUND OR v_admin.role <> 'admin' OR NOT v_admin.is_active THEN
        RAISE EXCEPTION 'FORBIDDEN: 僅啟用中之管理員可維護正式修課紀錄' USING ERRCODE = 'P0001';
    END IF;

    IF p_record_id IS NULL THEN
        IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_student_id) THEN
            RAISE EXCEPTION 'STUDENT_NOT_FOUND: 找不到指定學生' USING ERRCODE = 'P0001';
        END IF;

        v_subject_id := public.resolve_course_subject(p_course_code, p_course_name);

        INSERT INTO public.completed_courses (
            user_id, course_id, subject_id, course_code, course_name,
            semester, attempt_key, credits, course_type, course_category,
            grade, status, verified_by
        ) VALUES (
            p_student_id, p_course_id, v_subject_id, upper(trim(p_course_code)), trim(p_course_name),
            trim(p_semester), trim(coalesce(p_attempt_key, 'regular')), p_credits, p_course_type, p_course_category,
            trim(coalesce(p_grade, '')), p_status, p_admin_id
        )
        RETURNING * INTO v_rec;

        PERFORM public.rpc_write_audit_log(
            p_admin_id, 'admin', 'completed_course.create', 'completed_courses', v_rec.id::text, p_request_id, 'success',
            jsonb_build_object('student_id', v_rec.user_id, 'course_code', v_rec.course_code, 'semester', v_rec.semester)
        );
    ELSE
        SELECT * INTO v_rec FROM public.completed_courses WHERE id = p_record_id FOR UPDATE;
        IF NOT FOUND OR v_rec.voided_at IS NOT NULL THEN
            RAISE EXCEPTION 'RECORD_NOT_FOUND: 找不到可編輯的正式修課紀錄' USING ERRCODE = 'P0001';
        END IF;
        IF p_expected_version IS NOT NULL AND v_rec.version <> p_expected_version THEN
            RAISE EXCEPTION 'VERSION_CONFLICT: 修課紀錄已被更新，請重新整理後再試' USING ERRCODE = 'P0001';
        END IF;

        v_subject_id := public.resolve_course_subject(p_course_code, p_course_name);

        UPDATE public.completed_courses
        SET course_id = p_course_id,
            subject_id = v_subject_id,
            course_code = upper(trim(p_course_code)),
            course_name = trim(p_course_name),
            semester = trim(p_semester),
            attempt_key = trim(coalesce(p_attempt_key, v_rec.attempt_key)),
            credits = p_credits,
            course_type = p_course_type,
            course_category = p_course_category,
            grade = trim(coalesce(p_grade, '')),
            status = p_status,
            verified_by = p_admin_id
        WHERE id = p_record_id
        RETURNING * INTO v_rec;

        PERFORM public.rpc_write_audit_log(
            p_admin_id, 'admin', 'completed_course.update', 'completed_courses', v_rec.id::text, p_request_id, 'success',
            jsonb_build_object('student_id', v_rec.user_id, 'status', v_rec.status, 'credits', v_rec.credits)
        );
    END IF;

    RETURN jsonb_build_object('id', v_rec.id, 'version', v_rec.version);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_void_completed_course(
    p_admin_id uuid,
    p_record_id uuid,
    p_void_reason text,
    p_expected_version bigint DEFAULT NULL,
    p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin public.profiles%ROWTYPE;
    v_rec public.completed_courses%ROWTYPE;
BEGIN
    SELECT * INTO v_admin FROM public.profiles WHERE id = p_admin_id;
    IF NOT FOUND OR v_admin.role <> 'admin' OR NOT v_admin.is_active THEN
        RAISE EXCEPTION 'FORBIDDEN: 僅啟用中之管理員可刪除／作廢修課紀錄' USING ERRCODE = 'P0001';
    END IF;

    IF length(trim(coalesce(p_void_reason, ''))) = 0 THEN
        RAISE EXCEPTION 'VOID_REASON_REQUIRED: 刪除錯誤修課紀錄時須填寫原因' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_rec FROM public.completed_courses WHERE id = p_record_id FOR UPDATE;
    IF NOT FOUND OR v_rec.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'RECORD_NOT_FOUND: 找不到指定的正式修課紀錄' USING ERRCODE = 'P0001';
    END IF;
    IF p_expected_version IS NOT NULL AND v_rec.version <> p_expected_version THEN
        RAISE EXCEPTION 'VERSION_CONFLICT: 修課紀錄已被更新，請重新整理後再試' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.completed_courses
    SET voided_at = now(),
        voided_by = p_admin_id,
        void_reason = trim(p_void_reason)
    WHERE id = p_record_id
    RETURNING * INTO v_rec;

    PERFORM public.rpc_write_audit_log(
        p_admin_id, 'admin', 'completed_course.void', 'completed_courses', v_rec.id::text, p_request_id, 'success',
        jsonb_build_object('student_id', v_rec.user_id, 'reason', v_rec.void_reason)
    );

    RETURN jsonb_build_object('id', v_rec.id, 'voided_at', v_rec.voided_at);
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. 管理員批次匯入預覽提交交易 RPC
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_commit_import_batch(
    p_admin_id uuid,
    p_batch_id uuid,
    p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin public.profiles%ROWTYPE;
    v_batch public.catalog_import_batches%ROWTYPE;
    v_state_rev bigint;
    v_row public.catalog_import_rows%ROWTYPE;
    v_payload jsonb;
    v_dept_id uuid;
    v_existing_id uuid;
    v_applied integer := 0;
BEGIN
    SELECT * INTO v_admin FROM public.profiles WHERE id = p_admin_id;
    IF NOT FOUND OR v_admin.role <> 'admin' OR NOT v_admin.is_active THEN
        RAISE EXCEPTION 'FORBIDDEN: 僅啟用中之管理員可提交批次匯入' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_batch FROM public.catalog_import_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR v_batch.created_by <> p_admin_id THEN
        RAISE EXCEPTION 'BATCH_NOT_FOUND: 找不到匯入預覽批次或非建立者本人' USING ERRCODE = 'P0001';
    END IF;
    IF v_batch.status <> 'preview' THEN
        RAISE EXCEPTION 'BATCH_NOT_PREVIEW: 此匯入批次已處理或已失效' USING ERRCODE = 'P0001';
    END IF;
    IF v_batch.expires_at < now() THEN
        UPDATE public.catalog_import_batches SET status = 'expired' WHERE id = p_batch_id;
        RAISE EXCEPTION 'BATCH_EXPIRED: 匯入預覽已逾時，請重新上傳預覽' USING ERRCODE = 'P0001';
    END IF;
    IF v_batch.error_count > 0 THEN
        RAISE EXCEPTION 'BATCH_HAS_ERRORS: 匯入預覽仍有錯誤列，請修正後再提交' USING ERRCODE = 'P0001';
    END IF;

    SELECT revision INTO v_state_rev FROM public.catalog_state WHERE id = 1 FOR SHARE;
    IF v_state_rev <> v_batch.base_revision THEN
        RAISE EXCEPTION 'CATALOG_REVISION_CHANGED: 課程目錄於預覽期間已有變動，請重新預覽再提交' USING ERRCODE = 'P0001';
    END IF;

    FOR v_row IN
        SELECT * FROM public.catalog_import_rows
        WHERE batch_id = p_batch_id AND action IN ('insert', 'update')
        ORDER BY row_no
    LOOP
        v_payload := v_row.payload;

        INSERT INTO public.departments (department_code, department_name)
        VALUES (v_payload ->> 'departmentCode', v_payload ->> 'departmentName')
        ON CONFLICT (department_code) DO UPDATE
            SET department_name = EXCLUDED.department_name
        RETURNING id INTO v_dept_id;

        SELECT id INTO v_existing_id FROM public.courses WHERE course_key = v_row.course_key;

        PERFORM public.rpc_admin_upsert_course(
            p_admin_id := p_admin_id,
            p_course_id := v_existing_id,
            p_semester := v_payload ->> 'semester',
            p_full_code := v_payload ->> 'fullCode',
            p_course_code := v_payload ->> 'code',
            p_section := coalesce(v_payload ->> 'section', ''),
            p_course_name := v_payload ->> 'name',
            p_english_name := coalesce(v_payload ->> 'englishName', ''),
            p_department_id := v_dept_id,
            p_credits := (v_payload ->> 'credits')::numeric,
            p_hours := coalesce((v_payload ->> 'hours')::numeric, 0),
            p_course_type_code := v_payload ->> 'typeCode',
            p_course_type := v_payload ->> 'type',
            p_grade := v_payload ->> 'grade',
            p_class_group := v_payload ->> 'classGroup',
            p_is_closed := coalesce((v_payload ->> 'closed')::boolean, false),
            p_meetings := coalesce(v_payload -> 'meetings', '[]'::jsonb),
            p_expected_version := NULL,
            p_request_id := p_request_id
        );
        v_applied := v_applied + 1;
    END LOOP;

    UPDATE public.catalog_import_batches SET status = 'committed' WHERE id = p_batch_id;

    PERFORM public.rpc_write_audit_log(
        p_admin_id, 'admin', 'catalog_import.commit', 'catalog_import_batches', p_batch_id::text, p_request_id, 'success',
        jsonb_build_object('applied_count', v_applied, 'insert_count', v_batch.insert_count, 'update_count', v_batch.update_count)
    );

    RETURN jsonb_build_object('batch_id', p_batch_id, 'applied_count', v_applied, 'status', 'committed');
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. 維運專用示範帳號 Profile 設定 RPC（嚴禁由前端或公開 Edge API 呼叫）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_provision_demo_profile(
    p_user_id uuid,
    p_full_name text,
    p_role text,
    p_department_code text DEFAULT NULL,
    p_admission_year smallint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_dept_id uuid := NULL;
    v_profile public.profiles%ROWTYPE;
BEGIN
    IF current_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
        RAISE EXCEPTION 'FORBIDDEN: 僅受信任後端維運程序可呼叫此函式' USING ERRCODE = 'P0001';
    END IF;
    IF p_role NOT IN ('student', 'admin') THEN
        RAISE EXCEPTION 'INVALID_ROLE: 角色須為 student 或 admin' USING ERRCODE = 'P0001';
    END IF;

    PERFORM set_config('app.admin_context', 'on', true);

    IF p_department_code IS NOT NULL AND length(trim(p_department_code)) > 0 THEN
        SELECT id INTO v_dept_id
        FROM public.departments
        WHERE department_code = trim(p_department_code)
        LIMIT 1;
    END IF;

    UPDATE public.profiles
    SET full_name = left(trim(coalesce(p_full_name, '')), 80),
        role = p_role,
        department_id = v_dept_id,
        admission_year = p_admission_year,
        is_active = true
    WHERE id = p_user_id
    RETURNING * INTO v_profile;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'PROFILE_NOT_FOUND: 找不到該使用者的 Profile' USING ERRCODE = 'P0001';
    END IF;

    RETURN jsonb_build_object(
        'id', v_profile.id,
        'role', v_profile.role,
        'department_id', v_profile.department_id,
        'admission_year', v_profile.admission_year
    );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. 限制所有 Admin / 維運 RPC 僅限 service_role 呼叫
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.rpc_provision_demo_profile(uuid, text, text, text, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_provision_demo_profile(uuid, text, text, text, smallint) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_update_student_profile(uuid, uuid, text, uuid, boolean, smallint, boolean, boolean, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_upsert_course(uuid, uuid, text, text, text, text, text, text, uuid, numeric, numeric, text, text, text, text, boolean, jsonb, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_set_course_archived(uuid, uuid, boolean, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_upsert_completed_course(uuid, uuid, uuid, uuid, text, text, text, text, numeric, text, text, text, text, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_void_completed_course(uuid, uuid, text, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_commit_import_batch(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_admin_update_student_profile(uuid, uuid, text, uuid, boolean, smallint, boolean, boolean, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_upsert_course(uuid, uuid, text, text, text, text, text, text, uuid, numeric, numeric, text, text, text, text, boolean, jsonb, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_set_course_archived(uuid, uuid, boolean, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_upsert_completed_course(uuid, uuid, uuid, uuid, text, text, text, text, numeric, text, text, text, text, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_void_completed_course(uuid, uuid, text, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_commit_import_batch(uuid, uuid, uuid) TO service_role;
