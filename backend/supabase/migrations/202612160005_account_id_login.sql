-- =============================================================================
-- 北護課程查詢系統 (classpro) - 學號／管理員帳號登入支援 Migration 0005
-- =============================================================================

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS account_id text NULL;

ALTER TABLE public.profiles
    DROP CONSTRAINT IF EXISTS chk_profiles_account_id_format;

ALTER TABLE public.profiles
    ADD CONSTRAINT chk_profiles_account_id_format
    CHECK (account_id IS NULL OR account_id ~ '^[A-Za-z0-9_.-]{4,32}$');

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_account_id_ci
    ON public.profiles (lower(account_id))
    WHERE account_id IS NOT NULL;

-- 保護 account_id 不可由一般使用者登入後自行竄改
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

-- 更新註冊觸發器：寫入學生學號 account_id（仍強制 role = 'student'）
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

-- 重建示範帳號設定 RPC 以支援 account_id
DROP FUNCTION IF EXISTS public.rpc_provision_demo_profile(uuid, text, text, text, smallint);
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

REVOKE ALL ON FUNCTION public.rpc_provision_demo_profile(uuid, text, text, text, smallint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_provision_demo_profile(uuid, text, text, text, smallint, text) TO service_role;
