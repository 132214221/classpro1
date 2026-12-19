-- =============================================================================
-- 北護課程查詢系統 (classpro) - 高速目錄查詢 RPC Migration 0006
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

CREATE OR REPLACE FUNCTION public.rpc_get_semester_courses(p_semester text DEFAULT NULL)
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
            ) AS row_json
        FROM public.courses c
        JOIN public.departments d ON d.id = c.department_id
        WHERE c.is_archived = false
          AND (p_semester IS NULL OR p_semester = '' OR c.semester = p_semester)
    ) sub;
$$;

REVOKE ALL ON FUNCTION public.rpc_get_catalog_options() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_get_semester_courses(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_catalog_options() TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_get_semester_courses(text) TO service_role;
