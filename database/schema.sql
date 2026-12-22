-- =============================================================================
-- 北護課程查詢系統 (classpro) - Database Schema, Triggers & Transactional RPCs
-- 適用：Supabase PostgreSQL 15+ / 16
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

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
-- 1. 共用觸發器函式
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_bump_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at := now();
    NEW.version := OLD.version + 1;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_increment_catalog_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE public.catalog_state
    SET revision = revision + 1,
        updated_at = now()
    WHERE id = 1;
    RETURN NULL;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. 系所表 (departments)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.departments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    department_code text NOT NULL UNIQUE CHECK (department_code ~ '^[0-9][0-9A-Z][0-9]{3}$'),
    department_name text NOT NULL CHECK (length(trim(department_name)) BETWEEN 1 AND 120),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_departments_name ON public.departments (department_name);

DROP TRIGGER IF EXISTS tr_departments_updated_at ON public.departments;
CREATE TRIGGER tr_departments_updated_at
    BEFORE UPDATE ON public.departments
    FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

-- -----------------------------------------------------------------------------
-- 3. 使用者個人資料表 (profiles)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
    id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email text NOT NULL UNIQUE CHECK (length(trim(email)) BETWEEN 3 AND 254),
    account_id text NULL CONSTRAINT chk_profiles_account_id_format CHECK (account_id IS NULL OR account_id ~ '^[A-Za-z0-9_.-]{4,32}$'),
    full_name text NOT NULL DEFAULT '' CHECK (length(full_name) <= 80),
    role text NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
    department_id uuid NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
    admission_year smallint NULL CHECK (admission_year IS NULL OR admission_year BETWEEN 90 AND 200),
    is_active boolean NOT NULL DEFAULT true,
    version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_account_id_ci
    ON public.profiles (lower(account_id))
    WHERE account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_profiles_role_active ON public.profiles (role, is_active);
CREATE INDEX IF NOT EXISTS idx_profiles_dept_year ON public.profiles (department_id, admission_year);

DROP TRIGGER IF EXISTS tr_profiles_bump_version ON public.profiles;
CREATE TRIGGER tr_profiles_bump_version
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

-- -----------------------------------------------------------------------------
-- 4. 科目標準身分與等價別名表 (course_subjects, course_subject_aliases)
--    用於畢業學分計算時精準去重重修課程，避免僅依課名誤判
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.course_subjects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    canonical_key text NOT NULL UNIQUE CHECK (length(trim(canonical_key)) BETWEEN 1 AND 160),
    course_code text NOT NULL CHECK (course_code ~ '^[A-Z0-9-]+$' AND length(course_code) <= 24),
    course_name text NOT NULL CHECK (length(trim(course_name)) BETWEEN 1 AND 120),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS tr_course_subjects_updated_at ON public.course_subjects;
CREATE TRIGGER tr_course_subjects_updated_at
    BEFORE UPDATE ON public.course_subjects
    FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

CREATE TABLE IF NOT EXISTS public.course_subject_aliases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    alias_key text NOT NULL UNIQUE CHECK (length(trim(alias_key)) BETWEEN 1 AND 160),
    subject_id uuid NOT NULL REFERENCES public.course_subjects(id) ON DELETE CASCADE,
    note text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_course_subject_aliases_subject ON public.course_subject_aliases (subject_id);

-- -----------------------------------------------------------------------------
-- 5. 目錄版本狀態表 (catalog_state)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.catalog_state (
    id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.catalog_state (id, revision)
VALUES (1, 1)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 6. 課程主表 (courses) 與上課時段表 (course_meetings)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.courses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_key text NOT NULL UNIQUE,
    semester text NOT NULL CHECK (semester ~ '^[0-9]{3}[12]$'),
    full_code text NOT NULL CHECK (full_code ~ '^[A-Z0-9-]+$' AND length(full_code) <= 24),
    course_code text NOT NULL CHECK (course_code ~ '^[A-Z0-9-]+$' AND length(course_code) <= 24),
    section text NOT NULL DEFAULT '' CHECK (length(section) <= 24),
    course_name text NOT NULL CHECK (length(trim(course_name)) BETWEEN 1 AND 120),
    english_name text NOT NULL DEFAULT '' CHECK (length(english_name) <= 200),
    department_id uuid NOT NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
    subject_id uuid NOT NULL REFERENCES public.course_subjects(id) ON DELETE RESTRICT,
    credits numeric(5,2) NOT NULL CHECK (credits >= 0 AND credits <= 30),
    hours numeric(5,2) NOT NULL DEFAULT 0 CHECK (hours >= 0 AND hours <= 60),
    course_type_code text NOT NULL CHECK (length(trim(course_type_code)) BETWEEN 1 AND 24),
    course_type text NOT NULL CHECK (length(trim(course_type)) BETWEEN 1 AND 80),
    grade text NOT NULL CHECK (length(trim(grade)) BETWEEN 1 AND 24),
    class_group text NOT NULL CHECK (length(trim(class_group)) BETWEEN 1 AND 24),
    is_closed boolean NOT NULL DEFAULT false,
    is_archived boolean NOT NULL DEFAULT false,
    source_serial text NOT NULL DEFAULT '' CHECK (length(source_serial) <= 24),
    main_teacher text NOT NULL DEFAULT '' CHECK (length(main_teacher) <= 120),
    teachers text NOT NULL DEFAULT '' CHECK (length(teachers) <= 1000),
    enrollment_total integer NOT NULL DEFAULT 0 CHECK (enrollment_total >= 0),
    enrollment_male integer NOT NULL DEFAULT 0 CHECK (enrollment_male >= 0),
    enrollment_female integer NOT NULL DEFAULT 0 CHECK (enrollment_female >= 0),
    remarks text NOT NULL DEFAULT '' CHECK (length(remarks) <= 2000),
    chinese_summary text NOT NULL DEFAULT '' CHECK (length(chinese_summary) <= 8000),
    english_summary text NOT NULL DEFAULT '' CHECK (length(english_summary) <= 8000),
    old_main_teacher_code text NOT NULL DEFAULT '' CHECK (length(old_main_teacher_code) <= 40),
    old_subject_code text NOT NULL DEFAULT '' CHECK (length(old_subject_code) <= 40),
    old_schedule_code text NOT NULL DEFAULT '' CHECK (length(old_schedule_code) <= 40),
    old_schedule_name text NOT NULL DEFAULT '' CHECK (length(old_schedule_name) <= 80),
    old_teacher_codes text NOT NULL DEFAULT '' CHECK (length(old_teacher_codes) <= 1000),
    version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chk_courses_key_matches CHECK (course_key = semester || ':' || full_code),
    CONSTRAINT uq_courses_semester_full_code UNIQUE (semester, full_code),
    CONSTRAINT uq_courses_id_semester UNIQUE (id, semester)
);

CREATE INDEX IF NOT EXISTS idx_courses_query_main
    ON public.courses (semester, is_archived, department_id, course_type_code, grade);
CREATE INDEX IF NOT EXISTS idx_courses_code ON public.courses (course_code);
CREATE INDEX IF NOT EXISTS idx_courses_full_code ON public.courses (full_code);
CREATE INDEX IF NOT EXISTS idx_courses_subject_id ON public.courses (subject_id);
CREATE INDEX IF NOT EXISTS idx_courses_name_trgm ON public.courses USING gin (course_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_courses_english_trgm ON public.courses USING gin (english_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_courses_full_code_trgm ON public.courses USING gin (full_code gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_courses_course_code_trgm ON public.courses USING gin (course_code gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_courses_main_teacher_trgm ON public.courses USING gin (main_teacher gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_courses_teachers_trgm ON public.courses USING gin (teachers gin_trgm_ops);

DROP TRIGGER IF EXISTS tr_courses_bump_version ON public.courses;
CREATE TRIGGER tr_courses_bump_version
    BEFORE UPDATE ON public.courses
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

DROP TRIGGER IF EXISTS tr_courses_catalog_bump ON public.courses;
CREATE TRIGGER tr_courses_catalog_bump
    AFTER INSERT OR UPDATE OR DELETE ON public.courses
    FOR EACH STATEMENT EXECUTE FUNCTION public.tg_increment_catalog_state();

CREATE TABLE IF NOT EXISTS public.course_meetings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
    weekday smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
    periods smallint[] NOT NULL CHECK (cardinality(periods) > 0),
    periods_text text NOT NULL DEFAULT '' CHECK (length(periods_text) <= 80),
    weeks smallint[] NULL,
    weeks_text text NOT NULL DEFAULT '' CHECK (length(weeks_text) <= 120),
    classroom text NOT NULL DEFAULT '' CHECK (length(classroom) <= 128),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_course_meeting_slot UNIQUE NULLS NOT DISTINCT (course_id, weekday, periods, weeks, classroom)
);

CREATE INDEX IF NOT EXISTS idx_course_meetings_course ON public.course_meetings (course_id);
CREATE INDEX IF NOT EXISTS idx_course_meetings_weekday ON public.course_meetings (weekday);
CREATE INDEX IF NOT EXISTS idx_course_meetings_periods ON public.course_meetings USING gin (periods);
CREATE INDEX IF NOT EXISTS idx_course_meetings_room_trgm ON public.course_meetings USING gin (classroom gin_trgm_ops);

CREATE OR REPLACE FUNCTION public.tg_validate_meeting_arrays()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    p smallint;
    w smallint;
BEGIN
    FOREACH p IN ARRAY NEW.periods LOOP
        IF p < 1 OR p > 14 THEN
            RAISE EXCEPTION '上課節次必須介於 1 至 14 之間';
        END IF;
    END LOOP;

    IF NEW.weeks IS NOT NULL THEN
        IF cardinality(NEW.weeks) = 0 THEN
            RAISE EXCEPTION '週次陣列不可為空（未知週次請使用 NULL）';
        END IF;
        FOREACH w IN ARRAY NEW.weeks LOOP
            IF w < 1 OR w > 18 THEN
                RAISE EXCEPTION '上課週次必須介於 1 至 18 之間';
            END IF;
        END LOOP;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_course_meetings_validate ON public.course_meetings;
CREATE TRIGGER tr_course_meetings_validate
    BEFORE INSERT OR UPDATE ON public.course_meetings
    FOR EACH ROW EXECUTE FUNCTION public.tg_validate_meeting_arrays();

DROP TRIGGER IF EXISTS tr_course_meetings_updated_at ON public.course_meetings;
CREATE TRIGGER tr_course_meetings_updated_at
    BEFORE UPDATE ON public.course_meetings
    FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

DROP TRIGGER IF EXISTS tr_course_meetings_catalog_bump ON public.course_meetings;
CREATE TRIGGER tr_course_meetings_catalog_bump
    AFTER INSERT OR UPDATE OR DELETE ON public.course_meetings
    FOR EACH STATEMENT EXECUTE FUNCTION public.tg_increment_catalog_state();

-- -----------------------------------------------------------------------------
-- 7. 學生收藏課程表 (favorites)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.favorites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_favorites_user_course UNIQUE (user_id, course_id)
);

CREATE INDEX IF NOT EXISTS idx_favorites_user_created ON public.favorites (user_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 8. 個人預排課表 (timetables) 與課表課程關聯 (timetable_courses)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.timetables (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
    semester text NOT NULL CHECK (semester ~ '^[0-9]{3}[12]$'),
    version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_timetables_id_semester UNIQUE (id, semester)
);

CREATE INDEX IF NOT EXISTS idx_timetables_user_updated ON public.timetables (user_id, updated_at DESC);

DROP TRIGGER IF EXISTS tr_timetables_bump_version ON public.timetables;
CREATE TRIGGER tr_timetables_bump_version
    BEFORE UPDATE ON public.timetables
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

CREATE TABLE IF NOT EXISTS public.timetable_courses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    timetable_id uuid NOT NULL,
    course_id uuid NOT NULL,
    semester text NOT NULL CHECK (semester ~ '^[0-9]{3}[12]$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_timetable_course UNIQUE (timetable_id, course_id),
    CONSTRAINT fk_tc_timetable_semester FOREIGN KEY (timetable_id, semester)
        REFERENCES public.timetables(id, semester) ON DELETE CASCADE,
    CONSTRAINT fk_tc_course_semester FOREIGN KEY (course_id, semester)
        REFERENCES public.courses(id, semester) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_timetable_courses_course ON public.timetable_courses (course_id);

-- -----------------------------------------------------------------------------
-- 9. 正式歷年修課紀錄表 (completed_courses)
--    僅管理員新增、修改或作廢（學生端唯讀）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.completed_courses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    course_id uuid NULL REFERENCES public.courses(id) ON DELETE SET NULL,
    subject_id uuid NOT NULL REFERENCES public.course_subjects(id) ON DELETE RESTRICT,
    course_code text NOT NULL CHECK (course_code ~ '^[A-Z0-9-]+$' AND length(course_code) <= 24),
    course_name text NOT NULL CHECK (length(trim(course_name)) BETWEEN 1 AND 120),
    semester text NOT NULL CHECK (semester ~ '^[0-9]{3}[12]$'),
    attempt_key text NOT NULL DEFAULT 'regular' CHECK (length(trim(attempt_key)) BETWEEN 1 AND 40),
    credits numeric(5,2) NOT NULL CHECK (credits >= 0 AND credits <= 30),
    course_type text NOT NULL CHECK (course_type IN ('required', 'elective')),
    course_category text NOT NULL DEFAULT 'major_elective'
        CHECK (course_category IN ('general_required', 'university_mandatory', 'department_mandatory', 'major_required', 'general_elective', 'major_elective', 'other')),
    grade text NOT NULL DEFAULT '' CHECK (length(grade) <= 20),
    status text NOT NULL CHECK (status IN ('passed', 'failed')),
    verified_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    voided_at timestamptz NULL,
    voided_by uuid NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    void_reason text NOT NULL DEFAULT '' CHECK (length(void_reason) <= 300),
    version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_completed_active_attempt
    ON public.completed_courses (user_id, semester, subject_id, attempt_key)
    WHERE voided_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_completed_user_active
    ON public.completed_courses (user_id, semester)
    WHERE voided_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_completed_subject ON public.completed_courses (user_id, subject_id);

DROP TRIGGER IF EXISTS tr_completed_courses_bump_version ON public.completed_courses;
CREATE TRIGGER tr_completed_courses_bump_version
    BEFORE UPDATE ON public.completed_courses
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

-- -----------------------------------------------------------------------------
-- 10. 畢業學分門檻表 (graduation_requirements)
--     依系所 + 入學年度設定不同門檻，不寫死 128 學分，支援通識/校定/系定/專業選修擴充
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.graduation_requirements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    department_id uuid NOT NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
    admission_year smallint NOT NULL CHECK (admission_year BETWEEN 90 AND 200),
    required_total numeric(5,2) NOT NULL CHECK (required_total > 0 AND required_total <= 300),
    required_mandatory numeric(5,2) NOT NULL CHECK (required_mandatory >= 0 AND required_mandatory <= 300),
    required_elective numeric(5,2) NOT NULL CHECK (required_elective >= 0 AND required_elective <= 300),
    required_general numeric(5,2) NULL CHECK (required_general IS NULL OR required_general >= 0),
    required_university_mandatory numeric(5,2) NULL CHECK (required_university_mandatory IS NULL OR required_university_mandatory >= 0),
    required_department_mandatory numeric(5,2) NULL CHECK (required_department_mandatory IS NULL OR required_department_mandatory >= 0),
    required_professional_elective numeric(5,2) NULL CHECK (required_professional_elective IS NULL OR required_professional_elective >= 0),
    retake_policy text NOT NULL DEFAULT 'highest_credits_latest'
        CHECK (retake_policy IN ('highest_credits_latest', 'latest_passed', 'first_passed')),
    extra_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
    rule_note text NOT NULL DEFAULT '' CHECK (length(rule_note) <= 500),
    is_active boolean NOT NULL DEFAULT true,
    version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_grad_req_dept_year UNIQUE (department_id, admission_year),
    CONSTRAINT chk_grad_req_sum CHECK (required_mandatory + required_elective <= required_total)
);

CREATE INDEX IF NOT EXISTS idx_grad_req_lookup
    ON public.graduation_requirements (department_id, admission_year, is_active);

DROP TRIGGER IF EXISTS tr_grad_req_bump_version ON public.graduation_requirements;
CREATE TRIGGER tr_grad_req_bump_version
    BEFORE UPDATE ON public.graduation_requirements
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

-- -----------------------------------------------------------------------------
-- 11. 系統審計日誌表 (audit_logs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id uuid NULL,
    actor_role text NULL,
    action text NOT NULL CHECK (length(trim(action)) BETWEEN 1 AND 80),
    target_table text NOT NULL CHECK (length(trim(target_table)) BETWEEN 1 AND 80),
    target_id text NOT NULL CHECK (length(trim(target_id)) BETWEEN 1 AND 120),
    request_id uuid NULL,
    outcome text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'denied', 'failed')),
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON public.audit_logs (target_table, target_id);

-- -----------------------------------------------------------------------------
-- 12. 課程試算表批次匯入預覽暫存 (catalog_import_batches, catalog_import_rows)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.catalog_import_batches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'committed', 'expired', 'failed')),
    base_revision bigint NOT NULL,
    total_rows integer NOT NULL CHECK (total_rows >= 0),
    insert_count integer NOT NULL DEFAULT 0 CHECK (insert_count >= 0),
    update_count integer NOT NULL DEFAULT 0 CHECK (update_count >= 0),
    skip_count integer NOT NULL DEFAULT 0 CHECK (skip_count >= 0),
    error_count integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
    content_hash text NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_import_batches_owner ON public.catalog_import_batches (created_by, created_at DESC);

CREATE TABLE IF NOT EXISTS public.catalog_import_rows (
    batch_id uuid NOT NULL REFERENCES public.catalog_import_batches(id) ON DELETE CASCADE,
    row_no integer NOT NULL CHECK (row_no >= 1),
    action text NOT NULL CHECK (action IN ('insert', 'update', 'skip', 'error')),
    course_key text NOT NULL DEFAULT '',
    payload jsonb NULL,
    error_code text NULL,
    error_message text NULL,
    PRIMARY KEY (batch_id, row_no)
);

-- =============================================================================
-- Transactional RPCs & Auth Trigger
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
    v_account_id text := NULL;
    v_dept_id uuid := NULL;
    v_dept_code text;
    v_admission_year smallint := NULL;
    v_year_text text;
BEGIN
    v_full_name := left(trim(coalesce(NEW.raw_user_meta_data ->> 'full_name', '')), 80);
    v_account_id := nullif(trim(coalesce(NEW.raw_user_meta_data ->> 'account_id', '')), '');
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
    INSERT INTO public.profiles (id, email, account_id, full_name, role, department_id, admission_year, is_active)
    VALUES (
        NEW.id,
        coalesce(NEW.email, ''),
        v_account_id,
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
    v_user_role text;
    v_timetable public.timetables%ROWTYPE;
    v_course public.courses%ROWTYPE;
    v_conflict_name text;
    v_conflict_day smallint;
    v_conflict_periods smallint[];
    v_conflict_weeks smallint[];
BEGIN
    SELECT is_active, role INTO v_user_active, v_user_role
    FROM public.profiles
    WHERE id = p_user_id;

    IF v_user_active IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'AUTH_INACTIVE: 帳號未啟用或不存在' USING ERRCODE = 'P0001';
    END IF;

    IF v_user_role IS DISTINCT FROM 'student' THEN
        RAISE EXCEPTION 'STUDENT_REQUIRED: 預排課表功能僅限學生帳號使用' USING ERRCODE = 'P0001';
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
-- 5. 限制所有敏感 RPC 僅限 service_role 呼叫
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.rpc_write_audit_log(uuid, text, text, text, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_course_subject(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_add_timetable_course(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_write_audit_log(uuid, text, text, text, text, uuid, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_course_subject(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_add_timetable_course(uuid, uuid, uuid) TO service_role;

-- =============================================================================
-- Admin Transactional RPCs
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
    p_request_id uuid DEFAULT NULL,
    p_details jsonb DEFAULT '{}'::jsonb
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
    v_det jsonb := coalesce(p_details, '{}'::jsonb);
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
            grade, class_group, is_closed, is_archived,
            source_serial, main_teacher, teachers,
            enrollment_total, enrollment_male, enrollment_female,
            remarks, chinese_summary, english_summary,
            old_main_teacher_code, old_subject_code, old_schedule_code, old_schedule_name, old_teacher_codes
        ) VALUES (
            trim(p_semester) || ':' || upper(trim(p_full_code)),
            trim(p_semester), upper(trim(p_full_code)), upper(trim(p_course_code)),
            trim(coalesce(p_section, '')), trim(p_course_name), trim(coalesce(p_english_name, '')),
            p_department_id, v_subject_id, p_credits, coalesce(p_hours, 0),
            trim(p_course_type_code), trim(p_course_type), trim(p_grade), trim(p_class_group),
            coalesce(p_is_closed, false), false,
            trim(coalesce(v_det ->> 'source_serial', '')),
            trim(coalesce(v_det ->> 'main_teacher', '')),
            trim(coalesce(v_det ->> 'teachers', '')),
            greatest(0, coalesce(nullif(v_det ->> 'enrollment_total', '')::integer, 0)),
            greatest(0, coalesce(nullif(v_det ->> 'enrollment_male', '')::integer, 0)),
            greatest(0, coalesce(nullif(v_det ->> 'enrollment_female', '')::integer, 0)),
            trim(coalesce(v_det ->> 'remarks', '')),
            trim(coalesce(v_det ->> 'chinese_summary', '')),
            trim(coalesce(v_det ->> 'english_summary', '')),
            trim(coalesce(v_det ->> 'old_main_teacher_code', '')),
            trim(coalesce(v_det ->> 'old_subject_code', '')),
            trim(coalesce(v_det ->> 'old_schedule_code', '')),
            trim(coalesce(v_det ->> 'old_schedule_name', '')),
            trim(coalesce(v_det ->> 'old_teacher_codes', ''))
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
            is_closed = coalesce(p_is_closed, false),
            source_serial = CASE WHEN v_det ? 'source_serial' THEN trim(coalesce(v_det ->> 'source_serial', '')) ELSE source_serial END,
            main_teacher = CASE WHEN v_det ? 'main_teacher' THEN trim(coalesce(v_det ->> 'main_teacher', '')) ELSE main_teacher END,
            teachers = CASE WHEN v_det ? 'teachers' THEN trim(coalesce(v_det ->> 'teachers', '')) ELSE teachers END,
            enrollment_total = CASE WHEN v_det ? 'enrollment_total' THEN greatest(0, coalesce(nullif(v_det ->> 'enrollment_total', '')::integer, 0)) ELSE enrollment_total END,
            enrollment_male = CASE WHEN v_det ? 'enrollment_male' THEN greatest(0, coalesce(nullif(v_det ->> 'enrollment_male', '')::integer, 0)) ELSE enrollment_male END,
            enrollment_female = CASE WHEN v_det ? 'enrollment_female' THEN greatest(0, coalesce(nullif(v_det ->> 'enrollment_female', '')::integer, 0)) ELSE enrollment_female END,
            remarks = CASE WHEN v_det ? 'remarks' THEN trim(coalesce(v_det ->> 'remarks', '')) ELSE remarks END,
            chinese_summary = CASE WHEN v_det ? 'chinese_summary' THEN trim(coalesce(v_det ->> 'chinese_summary', '')) ELSE chinese_summary END,
            english_summary = CASE WHEN v_det ? 'english_summary' THEN trim(coalesce(v_det ->> 'english_summary', '')) ELSE english_summary END,
            old_main_teacher_code = CASE WHEN v_det ? 'old_main_teacher_code' THEN trim(coalesce(v_det ->> 'old_main_teacher_code', '')) ELSE old_main_teacher_code END,
            old_subject_code = CASE WHEN v_det ? 'old_subject_code' THEN trim(coalesce(v_det ->> 'old_subject_code', '')) ELSE old_subject_code END,
            old_schedule_code = CASE WHEN v_det ? 'old_schedule_code' THEN trim(coalesce(v_det ->> 'old_schedule_code', '')) ELSE old_schedule_code END,
            old_schedule_name = CASE WHEN v_det ? 'old_schedule_name' THEN trim(coalesce(v_det ->> 'old_schedule_name', '')) ELSE old_schedule_name END,
            old_teacher_codes = CASE WHEN v_det ? 'old_teacher_codes' THEN trim(coalesce(v_det ->> 'old_teacher_codes', '')) ELSE old_teacher_codes END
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
    v_details jsonb;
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
        v_details := jsonb_strip_nulls(jsonb_build_object(
            'source_serial', v_payload ->> 'sourceSerial',
            'main_teacher', v_payload ->> 'mainTeacher',
            'teachers', v_payload ->> 'teachers',
            'enrollment_total', v_payload -> 'enrollmentTotal',
            'enrollment_male', v_payload -> 'enrollmentMale',
            'enrollment_female', v_payload -> 'enrollmentFemale',
            'remarks', v_payload ->> 'remarks',
            'chinese_summary', v_payload ->> 'chineseSummary',
            'english_summary', v_payload ->> 'englishSummary',
            'old_main_teacher_code', v_payload ->> 'oldMainTeacherCode',
            'old_subject_code', v_payload ->> 'oldSubjectCode',
            'old_schedule_code', v_payload ->> 'oldScheduleCode',
            'old_schedule_name', v_payload ->> 'oldScheduleName',
            'old_teacher_codes', v_payload ->> 'oldTeacherCodes'
        ));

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
            p_request_id := p_request_id,
            p_details := v_details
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
    p_admission_year smallint DEFAULT NULL,
    p_account_id text DEFAULT NULL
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
        account_id = coalesce(nullif(trim(p_account_id), ''), account_id),
        is_active = true
    WHERE id = p_user_id
    RETURNING * INTO v_profile;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'PROFILE_NOT_FOUND: 找不到該使用者的 Profile' USING ERRCODE = 'P0001';
    END IF;

    RETURN jsonb_build_object(
        'id', v_profile.id,
        'account_id', v_profile.account_id,
        'role', v_profile.role,
        'department_id', v_profile.department_id,
        'admission_year', v_profile.admission_year
    );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. 限制所有 Admin / 維運 RPC 僅限 service_role 呼叫
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.rpc_provision_demo_profile(uuid, text, text, text, smallint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_provision_demo_profile(uuid, text, text, text, smallint, text) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_update_student_profile(uuid, uuid, text, uuid, boolean, smallint, boolean, boolean, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_upsert_course(uuid, uuid, text, text, text, text, text, text, uuid, numeric, numeric, text, text, text, text, boolean, jsonb, bigint, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_set_course_archived(uuid, uuid, boolean, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_upsert_completed_course(uuid, uuid, uuid, uuid, text, text, text, text, numeric, text, text, text, text, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_void_completed_course(uuid, uuid, text, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_commit_import_batch(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_admin_update_student_profile(uuid, uuid, text, uuid, boolean, smallint, boolean, boolean, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_upsert_course(uuid, uuid, text, text, text, text, text, text, uuid, numeric, numeric, text, text, text, text, boolean, jsonb, bigint, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_set_course_archived(uuid, uuid, boolean, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_upsert_completed_course(uuid, uuid, uuid, uuid, text, text, text, text, numeric, text, text, text, text, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_void_completed_course(uuid, uuid, text, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_commit_import_batch(uuid, uuid, uuid) TO service_role;

-- =============================================================================
-- 高速目錄查詢 RPC
-- 目的：將原本多次分頁往返改為單一資料庫聚合與回傳，大幅降低網頁等待時間
-- =============================================================================

CREATE OR REPLACE FUNCTION public.rpc_get_catalog_options()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'catalogRevision', coalesce((SELECT revision FROM public.catalog_state WHERE id = 1), 1),
        'semesters', coalesce((
            SELECT jsonb_agg(s ORDER BY s DESC)
            FROM (SELECT DISTINCT semester AS s FROM public.courses WHERE is_archived = false) t
        ), '[]'::jsonb),
        'departments', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'id', d.id,
                'department_code', d.department_code,
                'department_name', d.department_name
            ) ORDER BY d.department_code)
            FROM public.departments d
            WHERE d.is_active = true
        ), '[]'::jsonb),
        'types', coalesce((
            SELECT jsonb_agg(jsonb_build_object('code', tc, 'name', tn) ORDER BY tc)
            FROM (
                SELECT DISTINCT course_type_code AS tc, course_type AS tn
                FROM public.courses
                WHERE is_archived = false
            ) t
        ), '[]'::jsonb),
        'categories', coalesce((
            SELECT jsonb_agg(ct ORDER BY ct)
            FROM (SELECT DISTINCT course_type AS ct FROM public.courses WHERE is_archived = false) t
        ), '[]'::jsonb),
        'grades', coalesce((
            SELECT jsonb_agg(g ORDER BY g)
            FROM (SELECT DISTINCT grade AS g FROM public.courses WHERE is_archived = false) t
        ), '[]'::jsonb),
        'weekdays', coalesce((
            SELECT jsonb_agg(w ORDER BY w)
            FROM (
                SELECT DISTINCT m.weekday AS w
                FROM public.course_meetings m
                JOIN public.courses c ON c.id = m.course_id
                WHERE c.is_archived = false
            ) t
        ), '[]'::jsonb),
        'periods', coalesce((
            SELECT jsonb_agg(p ORDER BY p)
            FROM (
                SELECT DISTINCT unnest(m.periods) AS p
                FROM public.course_meetings m
                JOIN public.courses c ON c.id = m.course_id
                WHERE c.is_archived = false
            ) t
        ), '[]'::jsonb)
    );
$$;

CREATE OR REPLACE FUNCTION public.rpc_get_semester_courses(
    p_semester text DEFAULT NULL,
    p_include_details boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT coalesce(jsonb_agg(row_json ORDER BY course_key), '[]'::jsonb)
    FROM (
        SELECT
            c.course_key,
            jsonb_build_object(
                'id', c.id,
                'course_key', c.course_key,
                'semester', c.semester,
                'full_code', c.full_code,
                'course_code', c.course_code,
                'section', c.section,
                'course_name', c.course_name,
                'english_name', c.english_name,
                'department_id', c.department_id,
                'department_code', d.department_code,
                'department_name', d.department_name,
                'credits', c.credits,
                'hours', c.hours,
                'course_type_code', c.course_type_code,
                'course_type', c.course_type,
                'grade', c.grade,
                'class_group', c.class_group,
                'is_closed', c.is_closed,
                'is_archived', c.is_archived,
                'version', c.version,
                'main_teacher', c.main_teacher,
                'teachers', c.teachers,
                'enrollment_total', c.enrollment_total,
                'enrollment_male', c.enrollment_male,
                'enrollment_female', c.enrollment_female,
                'remarks', c.remarks,
                'meetings', coalesce((
                    SELECT jsonb_agg(jsonb_build_object(
                        'id', m.id,
                        'weekday', m.weekday,
                        'periods', m.periods,
                        'periods_text', m.periods_text,
                        'weeks', m.weeks,
                        'weeks_text', m.weeks_text,
                        'classroom', m.classroom
                    ) ORDER BY m.weekday, m.periods)
                    FROM public.course_meetings m
                    WHERE m.course_id = c.id
                ), '[]'::jsonb)
            ) || CASE
                WHEN p_include_details THEN jsonb_build_object(
                    'source_serial', c.source_serial,
                    'chinese_summary', c.chinese_summary,
                    'english_summary', c.english_summary,
                    'old_main_teacher_code', c.old_main_teacher_code,
                    'old_subject_code', c.old_subject_code,
                    'old_schedule_code', c.old_schedule_code,
                    'old_schedule_name', c.old_schedule_name,
                    'old_teacher_codes', c.old_teacher_codes
                )
                ELSE '{}'::jsonb
            END AS row_json
        FROM public.courses c
        JOIN public.departments d ON d.id = c.department_id
        WHERE c.is_archived = false
          AND (p_semester IS NULL OR p_semester = '' OR c.semester = p_semester)
    ) sub;
$$;

REVOKE ALL ON FUNCTION public.rpc_get_catalog_options() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_get_semester_courses(text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_catalog_options() TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_get_semester_courses(text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_get_semester_course_details(p_semester text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', c.id,
        'source_serial', nullif(c.source_serial, ''),
        'chinese_summary', nullif(c.chinese_summary, ''),
        'english_summary', nullif(c.english_summary, ''),
        'old_main_teacher_code', nullif(c.old_main_teacher_code, ''),
        'old_subject_code', nullif(c.old_subject_code, ''),
        'old_schedule_code', nullif(c.old_schedule_code, ''),
        'old_schedule_name', nullif(c.old_schedule_name, ''),
        'old_teacher_codes', nullif(c.old_teacher_codes, '')
    )) ORDER BY c.course_key), '[]'::jsonb)
    FROM public.courses c
    WHERE c.is_archived = false
      AND c.semester = p_semester;
$$;

REVOKE ALL ON FUNCTION public.rpc_get_semester_course_details(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_semester_course_details(text) TO service_role;
