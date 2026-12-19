-- =============================================================================
-- 北護課程查詢系統 (classpro) - Transactional RPCs & Auth Trigger Migration 0003
-- 適用：Supabase PostgreSQL 15+ / 16
-- 注意：所有權限與狀態寫入皆在單一交易內重驗身分與鎖定，不信任前端傳值
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Supabase Auth 新使用者觸發器（強制 role = 'student'）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
    v_full_name text;
    v_dept_id uuid := NULL;
    v_dept_code text;
    v_admission_year smallint := NULL;
    v_year_text text;
BEGIN
    v_full_name := left(trim(coalesce(NEW.raw_user_meta_data ->> 'full_name', '')), 80);
    v_dept_code := nullif(trim(coalesce(NEW.raw_user_meta_data ->> 'department_code', '')), '');
    v_year_text := nullif(trim(coalesce(NEW.raw_user_meta_data ->> 'admission_year', '')), '');

    IF v_dept_code IS NOT NULL THEN
        SELECT id INTO v_dept_id
        FROM public.departments
        WHERE department_code = v_dept_code AND is_active = true
        LIMIT 1;
    END IF;

    IF v_year_text ~ '^\d{2,3}$' THEN
        IF v_year_text::integer BETWEEN 90 AND 200 THEN
            v_admission_year := v_year_text::smallint;
        END IF;
    END IF;

    -- 無論註冊 metadata 帶入任何 role，一律強制設為 student
    INSERT INTO public.profiles (id, email, full_name, role, department_id, admission_year, is_active)
    VALUES (
        NEW.id,
        coalesce(NEW.email, ''),
        v_full_name,
        'student',
        v_dept_id,
        v_admission_year,
        true
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'auth' AND table_name = 'users'
    ) THEN
        DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
        CREATE TRIGGER on_auth_user_created
            AFTER INSERT ON auth.users
            FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
    END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. 審計日誌寫入 Helper
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_write_audit_log(
    p_actor_id uuid,
    p_actor_role text,
    p_action text,
    p_target_table text,
    p_target_id text,
    p_request_id uuid DEFAULT NULL,
    p_outcome text DEFAULT 'success',
    p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    INSERT INTO public.audit_logs (
        actor_id, actor_role, action, target_table, target_id, request_id, outcome, details
    ) VALUES (
        p_actor_id, p_actor_role, p_action, p_target_table, p_target_id, p_request_id, p_outcome, coalesce(p_details, '{}'::jsonb)
    );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. 科目身分自動解析／建立 Helper
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_course_subject(
    p_course_code text,
    p_course_name text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_norm_code text := upper(trim(p_course_code));
    v_norm_name text := regexp_replace(trim(p_course_name), '\s+', ' ', 'g');
    v_canonical text := v_norm_code || ':' || lower(v_norm_name);
    v_subject_id uuid;
BEGIN
    SELECT a.subject_id INTO v_subject_id
    FROM public.course_subject_aliases a
    WHERE a.alias_key = v_canonical
    LIMIT 1;

    IF v_subject_id IS NOT NULL THEN
        RETURN v_subject_id;
    END IF;

    INSERT INTO public.course_subjects (canonical_key, course_code, course_name)
    VALUES (v_canonical, v_norm_code, v_norm_name)
    ON CONFLICT (canonical_key) DO UPDATE
        SET course_name = EXCLUDED.course_name
    RETURNING id INTO v_subject_id;

    RETURN v_subject_id;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. 課表加課交易 RPC（含學期檢查、關課／下架檢查、後端時段與週次衝堂檢查）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_add_timetable_course(
    p_user_id uuid,
    p_timetable_id uuid,
    p_course_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_active boolean;
    v_timetable public.timetables%ROWTYPE;
    v_course public.courses%ROWTYPE;
    v_conflict_name text;
    v_conflict_day smallint;
    v_conflict_periods smallint[];
    v_conflict_weeks smallint[];
BEGIN
    SELECT is_active INTO v_user_active
    FROM public.profiles
    WHERE id = p_user_id;

    IF v_user_active IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'AUTH_INACTIVE: 帳號未啟用或不存在' USING ERRCODE = 'P0001';
    END IF;

    -- 先鎖定目標課程避免與課程編輯並發競爭，再鎖定課表
    SELECT * INTO v_course
    FROM public.courses
    WHERE id = p_course_id
    FOR SHARE;

    IF NOT FOUND OR v_course.is_archived THEN
        RAISE EXCEPTION 'COURSE_NOT_FOUND: 找不到可加入的課程' USING ERRCODE = 'P0001';
    END IF;

    IF v_course.is_closed THEN
        RAISE EXCEPTION 'COURSE_CLOSED: 科目已關課，不能加入預排' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_timetable
    FROM public.timetables
    WHERE id = p_timetable_id AND user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TIMETABLE_NOT_FOUND: 找不到預排課表或無存取權限' USING ERRCODE = 'P0001';
    END IF;

    IF v_timetable.semester <> v_course.semester THEN
        RAISE EXCEPTION 'SEMESTER_MISMATCH: 只能加入相同學期的課程' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.timetable_courses tc
        WHERE tc.timetable_id = p_timetable_id AND tc.course_id = p_course_id
    ) THEN
        RAISE EXCEPTION 'DUPLICATE_COURSE: 這門課已在目前預排課表中' USING ERRCODE = 'P0001';
    END IF;

    -- 衝堂檢查：同星期、節次陣列交集、且週次有重疊（任一方 weeks IS NULL 視為可能全學期重疊）
    SELECT
        other_c.course_name,
        m_new.weekday,
        ARRAY(SELECT unnest(m_new.periods) INTERSECT SELECT unnest(m_old.periods) ORDER BY 1),
        CASE
            WHEN m_new.weeks IS NULL OR m_old.weeks IS NULL THEN NULL
            ELSE ARRAY(SELECT unnest(m_new.weeks) INTERSECT SELECT unnest(m_old.weeks) ORDER BY 1)
        END
    INTO v_conflict_name, v_conflict_day, v_conflict_periods, v_conflict_weeks
    FROM public.timetable_courses tc
    JOIN public.courses other_c ON other_c.id = tc.course_id
    JOIN public.course_meetings m_old ON m_old.course_id = other_c.id
    JOIN public.course_meetings m_new ON m_new.course_id = p_course_id
    WHERE tc.timetable_id = p_timetable_id
      AND m_new.weekday = m_old.weekday
      AND m_new.periods && m_old.periods
      AND (
          m_new.weeks IS NULL
          OR m_old.weeks IS NULL
          OR m_new.weeks && m_old.weeks
      )
    LIMIT 1;

    IF v_conflict_name IS NOT NULL THEN
        RAISE EXCEPTION 'TIMETABLE_CONFLICT: 時段重疊：「%」與「%」無法加入同一課表', v_course.course_name, v_conflict_name
            USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.timetable_courses (timetable_id, course_id, semester)
    VALUES (p_timetable_id, p_course_id, v_timetable.semester);

    UPDATE public.timetables
    SET updated_at = now()
    WHERE id = p_timetable_id;

    RETURN jsonb_build_object(
        'timetable_id', p_timetable_id,
        'course_id', p_course_id,
        'semester', v_timetable.semester
    );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. 管理員審核學生修課申報交易 RPC（核可時原子寫入 completed_courses 與 audit_logs）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_review_submission(
    p_admin_id uuid,
    p_submission_id uuid,
    p_decision text,
    p_review_note text DEFAULT '',
    p_expected_version bigint DEFAULT NULL,
    p_course_code text DEFAULT NULL,
    p_course_name text DEFAULT NULL,
    p_credits numeric DEFAULT NULL,
    p_course_type text DEFAULT NULL,
    p_course_category text DEFAULT NULL,
    p_grade text DEFAULT NULL,
    p_status text DEFAULT NULL,
    p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin public.profiles%ROWTYPE;
    v_sub public.student_course_submissions%ROWTYPE;
    v_subject_id uuid;
    v_completed_id uuid := NULL;
    v_final_code text;
    v_final_name text;
    v_final_credits numeric(5,2);
    v_final_type text;
    v_final_category text;
    v_final_grade text;
    v_final_status text;
BEGIN
    PERFORM set_config('app.admin_context', 'on', true);

    SELECT * INTO v_admin
    FROM public.profiles
    WHERE id = p_admin_id;

    IF NOT FOUND OR v_admin.role <> 'admin' OR NOT v_admin.is_active THEN
        RAISE EXCEPTION 'FORBIDDEN: 僅啟用中之管理員可審核修課申報' USING ERRCODE = 'P0001';
    END IF;

    IF p_decision NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION 'INVALID_DECISION: 審核結果須為 approved 或 rejected' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_sub
    FROM public.student_course_submissions
    WHERE id = p_submission_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'SUBMISSION_NOT_FOUND: 找不到該筆修課申報資料' USING ERRCODE = 'P0001';
    END IF;

    IF p_expected_version IS NOT NULL AND v_sub.version <> p_expected_version THEN
        RAISE EXCEPTION 'VERSION_CONFLICT: 申報資料已被其他操作更新，請重新整理後再試' USING ERRCODE = 'P0001';
    END IF;

    IF v_sub.review_status <> 'pending' THEN
        RAISE EXCEPTION 'ALREADY_REVIEWED: 此筆申報已完成審核，不可重複處理' USING ERRCODE = 'P0001';
    END IF;

    IF p_decision = 'rejected' AND length(trim(coalesce(p_review_note, ''))) = 0 THEN
        RAISE EXCEPTION 'REVIEW_NOTE_REQUIRED: 退回申報時必須填寫原因說明' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.student_course_submissions
    SET review_status = p_decision,
        reviewed_by = p_admin_id,
        reviewed_at = now(),
        review_note = trim(coalesce(p_review_note, ''))
    WHERE id = p_submission_id;

    IF p_decision = 'approved' THEN
        v_final_code := upper(trim(coalesce(p_course_code, v_sub.course_code)));
        v_final_name := trim(coalesce(p_course_name, v_sub.course_name));
        v_final_credits := coalesce(p_credits, v_sub.credits);
        v_final_type := coalesce(p_course_type, v_sub.course_type);
        v_final_category := coalesce(p_course_category, v_sub.course_category);
        v_final_grade := trim(coalesce(p_grade, v_sub.grade));
        v_final_status := coalesce(p_status, v_sub.claimed_status);

        v_subject_id := public.resolve_course_subject(v_final_code, v_final_name);

        INSERT INTO public.completed_courses (
            user_id, course_id, subject_id, course_code, course_name,
            semester, attempt_key, credits, course_type, course_category,
            grade, status, verified_by, source_submission_id
        ) VALUES (
            v_sub.user_id, v_sub.course_id, v_subject_id, v_final_code, v_final_name,
            v_sub.semester, 'regular', v_final_credits, v_final_type, v_final_category,
            v_final_grade, v_final_status, p_admin_id, v_sub.id
        )
        RETURNING id INTO v_completed_id;
    END IF;

    PERFORM public.rpc_write_audit_log(
        p_admin_id,
        'admin',
        'submission.' || p_decision,
        'student_course_submissions',
        p_submission_id::text,
        p_request_id,
        'success',
        jsonb_build_object('student_id', v_sub.user_id, 'completed_course_id', v_completed_id)
    );

    RETURN jsonb_build_object(
        'submission_id', p_submission_id,
        'review_status', p_decision,
        'completed_course_id', v_completed_id
    );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. 限制所有敏感 RPC 僅限 service_role 呼叫
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.rpc_write_audit_log(uuid, text, text, text, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_course_subject(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_add_timetable_course(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_review_submission(uuid, uuid, text, text, bigint, text, text, numeric, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_write_audit_log(uuid, text, text, text, text, uuid, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_course_subject(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_add_timetable_course(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_review_submission(uuid, uuid, text, text, bigint, text, text, numeric, text, text, text, text, uuid) TO service_role;
