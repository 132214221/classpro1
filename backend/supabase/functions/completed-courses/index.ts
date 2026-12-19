import { requireAuth, type AuthContext } from '../_shared/auth.ts';
import { createEdgeHandler, extractSubPath, serveIfDeno } from '../_shared/edge-runner.ts';
import { HttpError, jsonOk } from '../_shared/http.ts';
import { createSupabaseAuthContext, getServiceClient } from '../_shared/supabase-adapter.ts';

export interface CompletedCoursesStore {
    listOfficialCompletedCourses(userId: string): Promise<Array<Record<string, unknown>>>;
}

function createSupabaseCompletedStore(): CompletedCoursesStore {
    return {
        async listOfficialCompletedCourses(userId) {
            const client = getServiceClient();
            const { data, error } = await client
                .from('completed_courses')
                .select(`
                    id, user_id, course_id, subject_id, course_code, course_name,
                    semester, attempt_key, credits, course_type, course_category,
                    grade, status, created_at, updated_at
                `)
                .eq('user_id', userId)
                .is('voided_at', null)
                .order('semester', { ascending: false })
                .order('course_code', { ascending: true });
            if (error) throw error;
            return (data ?? []).map(row => ({ ...row, credits: Number(row.credits) }));
        },
    };
}

export function createCompletedCoursesHandler(
    store: CompletedCoursesStore = createSupabaseCompletedStore(),
    authCtx: AuthContext = createSupabaseAuthContext(),
) {
    return createEdgeHandler(async (req, requestId, corsHeaders) => {
        const profile = await requireAuth(req, authCtx);
        const path = extractSubPath(req, 'completed-courses');

        if (path === '/' || path === '') {
            if (req.method === 'GET') {
                const items = await store.listOfficialCompletedCourses(profile.id);
                return jsonOk(items, requestId, corsHeaders, { meta: { total: items.length } });
            }
            throw new HttpError(403, 'STUDENT_READONLY_RECORDS', '正式歷年修課紀錄僅限管理員維護');
        }

        throw new HttpError(404, 'ROUTE_NOT_FOUND', '查無此修課紀錄路徑');
    }, { rateLimitScope: 'completed-courses', maxRequestsPerMinute: 120 });
}

serveIfDeno(createCompletedCoursesHandler());
