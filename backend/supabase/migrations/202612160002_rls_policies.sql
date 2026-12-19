-- =============================================================================
-- 北護課程查詢系統 (classpro) - RLS Policies & Privilege Guards Migration 0002
-- 適用：Supabase PostgreSQL 15+ / 16
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 確保 supabase auth / postgres 角色在本地測試或 Supabase 環境皆相容
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
    END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. 非遞迴權限檢查 Helper（僅查目前 auth.uid()，不可探測他人角色）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_current_is_active_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role = 'admin'
          AND p.is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.app_current_is_active_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.is_active = true
    );
$$;

REVOKE ALL ON FUNCTION public.app_current_is_active_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_current_is_active_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_current_is_active_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_current_is_active_user() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Profiles 特權欄位防護觸發器（防止一般使用者竄改 role / department / year）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_protect_profile_privileged_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_privileged_context boolean;
BEGIN
    v_privileged_context := (
        current_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
        OR current_setting('app.admin_context', true) = 'on'
    );

    IF NOT v_privileged_context THEN
        IF NEW.role IS DISTINCT FROM OLD.role THEN
            RAISE EXCEPTION '禁止修改使用者角色 (profiles.role)';
        END IF;
        IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
            RAISE EXCEPTION '禁止自行修改帳號啟用狀態';
        END IF;
        IF NEW.department_id IS DISTINCT FROM OLD.department_id THEN
            RAISE EXCEPTION '系所設定須由管理員或受信任程序確認';
        END IF;
        IF NEW.admission_year IS DISTINCT FROM OLD.admission_year THEN
            RAISE EXCEPTION '入學年度須由管理員或受信任程序確認';
        END IF;
        IF NEW.email IS DISTINCT FROM OLD.email THEN
            RAISE EXCEPTION '電子郵件不可直接修改';
        END IF;
        IF NEW.account_id IS DISTINCT FROM OLD.account_id THEN
            RAISE EXCEPTION '學號／帳號識別碼不可自行修改';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_profiles_protect_fields ON public.profiles;
CREATE TRIGGER tr_profiles_protect_fields
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.tg_protect_profile_privileged_fields();

-- -----------------------------------------------------------------------------
-- 4. 全面啟用並強制所有業務資料表之 Row Level Security (RLS)
-- -----------------------------------------------------------------------------
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.course_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_subjects FORCE ROW LEVEL SECURITY;

ALTER TABLE public.course_subject_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_subject_aliases FORCE ROW LEVEL SECURITY;

ALTER TABLE public.catalog_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_state FORCE ROW LEVEL SECURITY;

ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses FORCE ROW LEVEL SECURITY;

ALTER TABLE public.course_meetings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_meetings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.favorites FORCE ROW LEVEL SECURITY;

ALTER TABLE public.timetables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetables FORCE ROW LEVEL SECURITY;

ALTER TABLE public.timetable_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetable_courses FORCE ROW LEVEL SECURITY;

ALTER TABLE public.student_course_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_course_submissions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.completed_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.completed_courses FORCE ROW LEVEL SECURITY;

ALTER TABLE public.graduation_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.graduation_requirements FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.catalog_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_import_batches FORCE ROW LEVEL SECURITY;

ALTER TABLE public.catalog_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_import_rows FORCE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 5. 最小權限資料表 GRANT 設定
-- -----------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- 匿名與登入者僅可讀取公開目錄基礎表（仍受 RLS 過濾下架資料）
GRANT SELECT ON public.departments, public.courses, public.course_meetings TO anon, authenticated;

-- 登入者個人化權限
GRANT SELECT ON public.profiles, public.completed_courses, public.graduation_requirements TO authenticated;
GRANT UPDATE (full_name) ON public.profiles TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.favorites TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.timetables TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.timetable_courses TO authenticated;
GRANT SELECT, INSERT ON public.student_course_submissions TO authenticated;

-- 後端服務與管理員寫入仍受 RPC 與 Edge 檢查保護
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- -----------------------------------------------------------------------------
-- 6. 逐表 RLS Policy 定義
-- -----------------------------------------------------------------------------

-- departments: 公開讀取啟用系所；僅管理員可管理
CREATE POLICY departments_anon_read ON public.departments
    FOR SELECT TO anon
    USING (is_active = true);

CREATE POLICY departments_auth_read ON public.departments
    FOR SELECT TO authenticated
    USING (is_active = true OR public.app_current_is_active_admin());

CREATE POLICY departments_admin_all ON public.departments
    FOR ALL TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

-- profiles: 使用者只能讀寫自己的非特權欄位；管理員可讀取使用者列表
CREATE POLICY profiles_self_select ON public.profiles
    FOR SELECT TO authenticated
    USING (id = auth.uid() OR public.app_current_is_active_admin());

CREATE POLICY profiles_self_update ON public.profiles
    FOR UPDATE TO authenticated
    USING (id = auth.uid() AND is_active = true)
    WITH CHECK (id = auth.uid() AND is_active = true AND role = 'student');

CREATE POLICY profiles_admin_update ON public.profiles
    FOR UPDATE TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

-- courses & course_meetings: 公開僅能讀未下架課程；管理員可讀寫全部課程
CREATE POLICY courses_anon_select ON public.courses
    FOR SELECT TO anon
    USING (is_archived = false);

CREATE POLICY courses_auth_select ON public.courses
    FOR SELECT TO authenticated
    USING (is_archived = false OR public.app_current_is_active_admin());

CREATE POLICY courses_admin_write ON public.courses
    FOR ALL TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

CREATE POLICY meetings_anon_select ON public.course_meetings
    FOR SELECT TO anon
    USING (
        EXISTS (
            SELECT 1 FROM public.courses c
            WHERE c.id = course_id
              AND c.is_archived = false
        )
    );

CREATE POLICY meetings_auth_select ON public.course_meetings
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.courses c
            WHERE c.id = course_id
              AND (c.is_archived = false OR public.app_current_is_active_admin())
        )
    );

CREATE POLICY meetings_admin_write ON public.course_meetings
    FOR ALL TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

-- course_subjects / aliases / catalog_state: 僅管理員可存取
CREATE POLICY subjects_admin_only ON public.course_subjects
    FOR ALL TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

CREATE POLICY aliases_admin_only ON public.course_subject_aliases
    FOR ALL TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

CREATE POLICY catalog_state_admin_only ON public.catalog_state
    FOR SELECT TO authenticated
    USING (public.app_current_is_active_admin());

-- favorites: 學生僅能管理自己的收藏（管理員不可巡覽他人收藏）
CREATE POLICY favorites_owner_all ON public.favorites
    FOR ALL TO authenticated
    USING (user_id = auth.uid() AND public.app_current_is_active_user())
    WITH CHECK (user_id = auth.uid() AND public.app_current_is_active_user());

-- timetables & timetable_courses: 學生僅能管理自己的課表（管理員不可巡覽他人課表）
CREATE POLICY timetables_owner_all ON public.timetables
    FOR ALL TO authenticated
    USING (user_id = auth.uid() AND public.app_current_is_active_user())
    WITH CHECK (user_id = auth.uid() AND public.app_current_is_active_user());

CREATE POLICY timetable_courses_owner_all ON public.timetable_courses
    FOR ALL TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.timetables t
            WHERE t.id = timetable_id
              AND t.user_id = auth.uid()
              AND public.app_current_is_active_user()
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.timetables t
            WHERE t.id = timetable_id
              AND t.user_id = auth.uid()
              AND public.app_current_is_active_user()
        )
    );

-- student_course_submissions: 學生僅能看自己的申報，並僅能新增 pending 狀態之申報；審核僅管理員
CREATE POLICY submissions_student_select ON public.student_course_submissions
    FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR public.app_current_is_active_admin());

CREATE POLICY submissions_student_insert ON public.student_course_submissions
    FOR INSERT TO authenticated
    WITH CHECK (
        user_id = auth.uid()
        AND public.app_current_is_active_user()
        AND review_status = 'pending'
        AND reviewed_by IS NULL
        AND reviewed_at IS NULL
    );

CREATE POLICY submissions_admin_update ON public.student_course_submissions
    FOR UPDATE TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

-- completed_courses: 學生只能讀取自己未作廢的正式修課紀錄；僅管理員可增改作廢
CREATE POLICY completed_student_select ON public.completed_courses
    FOR SELECT TO authenticated
    USING (
        (user_id = auth.uid() AND voided_at IS NULL AND public.app_current_is_active_user())
        OR public.app_current_is_active_admin()
    );

CREATE POLICY completed_admin_write ON public.completed_courses
    FOR ALL TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

-- graduation_requirements: 學生僅能讀自己已確認系所與入學年度之有效規則；僅管理員可管理
CREATE POLICY grad_req_student_read ON public.graduation_requirements
    FOR SELECT TO authenticated
    USING (
        public.app_current_is_active_admin()
        OR (
            is_active = true
            AND EXISTS (
                SELECT 1 FROM public.profiles p
                WHERE p.id = auth.uid()
                  AND p.is_active = true
                  AND p.department_id = graduation_requirements.department_id
                  AND p.admission_year = graduation_requirements.admission_year
            )
        )
    );

CREATE POLICY grad_req_admin_write ON public.graduation_requirements
    FOR ALL TO authenticated
    USING (public.app_current_is_active_admin())
    WITH CHECK (public.app_current_is_active_admin());

-- audit_logs: 僅管理員可檢視，寫入僅透過受限 RPC / service_role
CREATE POLICY audit_logs_admin_read ON public.audit_logs
    FOR SELECT TO authenticated
    USING (public.app_current_is_active_admin());

-- catalog_import_batches & rows: 僅建立該批次之管理員本人可存取
CREATE POLICY import_batches_owner_admin ON public.catalog_import_batches
    FOR ALL TO authenticated
    USING (created_by = auth.uid() AND public.app_current_is_active_admin())
    WITH CHECK (created_by = auth.uid() AND public.app_current_is_active_admin());

CREATE POLICY import_rows_owner_admin ON public.catalog_import_rows
    FOR ALL TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.catalog_import_batches b
            WHERE b.id = batch_id
              AND b.created_by = auth.uid()
              AND public.app_current_is_active_admin()
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.catalog_import_batches b
            WHERE b.id = batch_id
              AND b.created_by = auth.uid()
              AND public.app_current_is_active_admin()
        )
    );
