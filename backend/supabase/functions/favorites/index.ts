import { requireStudent, type AuthContext } from '../_shared/auth.ts';
import { createEdgeHandler, extractSubPath, serveIfDeno } from '../_shared/edge-runner.ts';
import { HttpError, jsonOk } from '../_shared/http.ts';
import { createSupabaseAuthContext, getServiceClient } from '../_shared/supabase-adapter.ts';
import { requireUuid } from '../_shared/validation.ts';

export interface FavoritesStore {
    listFavorites(userId: string): Promise<Array<Record<string, unknown>>>;
    addFavorite(userId: string, courseId: string): Promise<{ course_id: string }>;
    removeFavorite(userId: string, courseId: string): Promise<{ removed: boolean }>;
}

function createSupabaseFavoritesStore(): FavoritesStore {
    return {
        async listFavorites(userId) {
            const client = getServiceClient();
            const { data, error } = await client
                .from('favorites')
                .select(`
                    id, course_id, created_at,
                    courses(id, course_key, semester, full_code, course_code, section, course_name, english_name,
                            credits, hours, course_type_code, course_type, grade, class_group, is_closed, is_archived,
                            source_serial, main_teacher, teachers, enrollment_total, enrollment_male, enrollment_female, remarks,
                            departments(department_code, department_name),
                            course_meetings(weekday, periods, periods_text, weeks, weeks_text, classroom))
                `)
                .eq('user_id', userId)
                .order('created_at', { ascending: false });
            if (error) throw error;
            return (data ?? []).map(row => {
                const c = row.courses as Record<string, unknown> | null;
                if (!c || c.is_archived) {
                    return {
                        id: row.id,
                        course_id: row.course_id,
                        created_at: row.created_at,
                        unavailable: true,
                        course: null,
                    };
                }
                const dept = c.departments as { department_code?: string; department_name?: string } | null;
                return {
                    id: row.id,
                    course_id: row.course_id,
                    created_at: row.created_at,
                    unavailable: false,
                    course: {
                        ...c,
                        credits: Number(c.credits),
                        hours: Number(c.hours),
                        main_teacher: String(c.main_teacher ?? ''),
                        teachers: String(c.teachers ?? ''),
                        enrollment_total: Number(c.enrollment_total ?? 0),
                        enrollment_male: Number(c.enrollment_male ?? 0),
                        enrollment_female: Number(c.enrollment_female ?? 0),
                        remarks: String(c.remarks ?? ''),
                        department_code: dept?.department_code ?? '',
                        department_name: dept?.department_name ?? '',
                        meetings: c.course_meetings ?? [],
                    },
                };
            });
        },
        async addFavorite(userId, courseId) {
            const client = getServiceClient();
            const { data: course, error: courseErr } = await client
                .from('courses')
                .select('id, is_archived')
                .eq('id', courseId)
                .maybeSingle();
            if (courseErr) throw courseErr;
            if (!course || course.is_archived) {
                throw new HttpError(404, 'COURSE_NOT_FOUND', '找不到可收藏的課程或課程已下架');
            }
            const { error } = await client
                .from('favorites')
                .upsert({ user_id: userId, course_id: courseId }, { onConflict: 'user_id,course_id' });
            if (error) throw error;
            return { course_id: courseId };
        },
        async removeFavorite(userId, courseId) {
            const client = getServiceClient();
            const { error } = await client
                .from('favorites')
                .delete()
                .eq('user_id', userId)
                .eq('course_id', courseId);
            if (error) throw error;
            return { removed: true };
        },
    };
}

export function createFavoritesHandler(
    store: FavoritesStore = createSupabaseFavoritesStore(),
    authCtx: AuthContext = createSupabaseAuthContext(),
) {
    return createEdgeHandler(async (req, requestId, corsHeaders) => {
        const profile = await requireStudent(req, authCtx);
        const path = extractSubPath(req, 'favorites');

        if ((path === '/' || path === '') && req.method === 'GET') {
            const items = await store.listFavorites(profile.id);
            return jsonOk(items, requestId, corsHeaders, { meta: { total: items.length } });
        }

        const match = /^\/([^/]+)$/u.exec(path);
        if (match) {
            const courseId = requireUuid(match[1], 'courseId');
            if (req.method === 'PUT') {
                const res = await store.addFavorite(profile.id, courseId);
                return jsonOk(res, requestId, corsHeaders);
            }
            if (req.method === 'DELETE') {
                const res = await store.removeFavorite(profile.id, courseId);
                return jsonOk(res, requestId, corsHeaders);
            }
        }

        throw new HttpError(405, 'METHOD_OR_ROUTE_NOT_ALLOWED', '不支援的請求方法或路徑');
    }, { rateLimitScope: 'favorites', maxRequestsPerMinute: 120 });
}

serveIfDeno(createFavoritesHandler());
