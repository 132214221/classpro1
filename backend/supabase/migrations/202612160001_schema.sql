-- =============================================================================
-- 北護課程查詢系統 (classpro) - Database Schema Migration 0001
-- 適用：Supabase PostgreSQL 15+ / 16
-- 注意：本檔包含完整資料表、外鍵、索引、檢查約束與觸發器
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

CREATE TRIGGER tr_departments_updated_at
    BEFORE UPDATE ON public.departments
    FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

-- -----------------------------------------------------------------------------
-- 3. 使用者個人資料表 (profiles)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
    id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email text NOT NULL UNIQUE CHECK (length(trim(email)) BETWEEN 3 AND 254),
    full_name text NOT NULL DEFAULT '' CHECK (length(full_name) <= 80),
    role text NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
    department_id uuid NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
    admission_year smallint NULL CHECK (admission_year IS NULL OR admission_year BETWEEN 90 AND 200),
    is_active boolean NOT NULL DEFAULT true,
    version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_profiles_role_active ON public.profiles (role, is_active);
CREATE INDEX IF NOT EXISTS idx_profiles_dept_year ON public.profiles (department_id, admission_year);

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

CREATE TRIGGER tr_courses_bump_version
    BEFORE UPDATE ON public.courses
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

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

CREATE TRIGGER tr_course_meetings_validate
    BEFORE INSERT OR UPDATE ON public.course_meetings
    FOR EACH ROW EXECUTE FUNCTION public.tg_validate_meeting_arrays();

CREATE TRIGGER tr_course_meetings_updated_at
    BEFORE UPDATE ON public.course_meetings
    FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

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
-- 9. 學生修課申報表 (student_course_submissions)
--    學生自行填報之資料，須經管理員審核確認後方得寫入正式修課紀錄
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_course_submissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    course_id uuid NULL REFERENCES public.courses(id) ON DELETE SET NULL,
    course_name text NOT NULL CHECK (length(trim(course_name)) BETWEEN 1 AND 120),
    course_code text NOT NULL CHECK (course_code ~ '^[A-Z0-9-]+$' AND length(course_code) <= 24),
    semester text NOT NULL CHECK (semester ~ '^[0-9]{3}[12]$'),
    credits numeric(5,2) NOT NULL CHECK (credits >= 0 AND credits <= 30),
    course_type text NOT NULL CHECK (course_type IN ('required', 'elective')),
    course_category text NOT NULL DEFAULT 'major_elective'
        CHECK (course_category IN ('general_required', 'university_mandatory', 'department_mandatory', 'major_required', 'general_elective', 'major_elective', 'other')),
    grade text NOT NULL DEFAULT '' CHECK (length(grade) <= 20),
    claimed_status text NOT NULL DEFAULT 'passed' CHECK (claimed_status IN ('passed', 'failed')),
    student_note text NOT NULL DEFAULT '' CHECK (length(student_note) <= 400),
    review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected')),
    reviewed_by uuid NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    reviewed_at timestamptz NULL,
    review_note text NOT NULL DEFAULT '' CHECK (length(review_note) <= 400),
    supersedes_id uuid NULL REFERENCES public.student_course_submissions(id) ON DELETE SET NULL,
    version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chk_submission_review_consistency CHECK (
        (review_status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL)
        OR (review_status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_submissions_user_created ON public.student_course_submissions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_status_created ON public.student_course_submissions (review_status, created_at DESC);

CREATE TRIGGER tr_submissions_bump_version
    BEFORE UPDATE ON public.student_course_submissions
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

-- -----------------------------------------------------------------------------
-- 10. 正式歷年修課紀錄表 (completed_courses)
--     僅管理員新增、修改、作廢或經審核申報核可後建立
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
    source_submission_id uuid NULL UNIQUE REFERENCES public.student_course_submissions(id) ON DELETE RESTRICT,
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

CREATE TRIGGER tr_completed_courses_bump_version
    BEFORE UPDATE ON public.completed_courses
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

-- -----------------------------------------------------------------------------
-- 11. 畢業學分門檻表 (graduation_requirements)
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

CREATE TRIGGER tr_grad_req_bump_version
    BEFORE UPDATE ON public.graduation_requirements
    FOR EACH ROW EXECUTE FUNCTION public.tg_bump_version();

-- -----------------------------------------------------------------------------
-- 12. 系統審計日誌表 (audit_logs)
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
-- 13. 課程試算表批次匯入預覽暫存 (catalog_import_batches, catalog_import_rows)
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
