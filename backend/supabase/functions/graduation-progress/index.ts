import { requireAuth, type AuthContext, type AuthProfile } from '../_shared/auth.ts';
import { createEdgeHandler, extractSubPath, serveIfDeno } from '../_shared/edge-runner.ts';
import {
    calculateGraduationProgress,
    type CompletedCourseRow,
    type GraduationRequirementRow,
} from '../_shared/graduation-calc.ts';
import { HttpError, jsonOk, readJsonBody } from '../_shared/http.ts';
import { createSupabaseAuthContext, getServiceClient } from '../_shared/supabase-adapter.ts';
import { assertNoUnknownKeys, requireText } from '../_shared/validation.ts';

export interface GraduationProgressStore {
    getDepartmentById(departmentId: string): Promise<{ id: string; department_code: string; department_name: string } | null>;
    getActiveRequirement(departmentId: string, admissionYear: number): Promise<GraduationRequirementRow | null>;
    getActiveCompletedCourses(userId: string): Promise<CompletedCourseRow[]>;
    updateProfileFullName(userId: string, fullName: string): Promise<AuthProfile>;
}

const SAFE_PROFILE_UPDATE_KEYS = new Set(['full_name']);
const PRIVILEGED_PROFILE_KEYS = new Set(['role', 'is_active', 'department_id', 'admission_year', 'email', 'id']);

function createSupabaseGraduationStore(): GraduationProgressStore {
    return {
        async getDepartmentById(departmentId) {
            const client = getServiceClient();
            const { data, error } = await client
                .from('departments')
                .select('id, department_code, department_name')
                .eq('id', departmentId)
                .maybeSingle();
            if (error) throw error;
            return data;
        },
        async getActiveRequirement(departmentId, admissionYear) {
            const client = getServiceClient();
            const { data, error } = await client
                .from('graduation_requirements')
                .select('*')
                .eq('department_id', departmentId)
                .eq('admission_year', admissionYear)
                .eq('is_active', true)
                .maybeSingle();
            if (error) throw error;
            return data as GraduationRequirementRow | null;
        },
        async getActiveCompletedCourses(userId) {
            const client = getServiceClient();
            const { data, error } = await client
                .from('completed_courses')
                .select('*')
                .eq('user_id', userId)
                .is('voided_at', null)
                .order('semester', { ascending: false });
            if (error) throw error;
            return (data ?? []) as CompletedCourseRow[];
        },
        async updateProfileFullName(userId, fullName) {
            const client = getServiceClient();
            const { data, error } = await client
                .from('profiles')
                .update({ full_name: fullName })
                .eq('id', userId)
                .select('id, email, full_name, role, department_id, admission_year, is_active, version')
                .single();
            if (error) throw error;
            return data as AuthProfile;
        },
    };
}

export function createGraduationProgressHandler(
    store: GraduationProgressStore = createSupabaseGraduationStore(),
    authCtx: AuthContext = createSupabaseAuthContext(),
) {
    return createEdgeHandler(async (req, requestId, corsHeaders) => {
        const profile = await requireAuth(req, authCtx);
        const path = extractSubPath(req, 'graduation-progress');

        if (path === '/me') {
            if (req.method === 'GET') {
                const department = profile.department_id
                    ? await store.getDepartmentById(profile.department_id)
                    : null;
                return jsonOk({
                    ...profile,
                    department,
                }, requestId, corsHeaders);
            }
            if (req.method === 'PATCH') {
                const body = await readJsonBody(req);
                for (const key of Object.keys(body)) {
                    if (PRIVILEGED_PROFILE_KEYS.has(key)) {
                        throw new HttpError(403, 'PRIVILEGED_FIELD_FORBIDDEN', `禁止自行修改特權欄位：${key}`);
                    }
                }
                assertNoUnknownKeys(body, SAFE_PROFILE_UPDATE_KEYS, '更新個人資料');
                const fullName = requireText(body.full_name, '姓名', 1, 80);
                const updated = await store.updateProfileFullName(profile.id, fullName);
                return jsonOk(updated, requestId, corsHeaders);
            }
        }

        if ((path === '/' || path === '') && req.method === 'GET') {
            const [department, requirement, completedCourses] = await Promise.all([
                profile.department_id ? store.getDepartmentById(profile.department_id) : Promise.resolve(null),
                profile.department_id && profile.admission_year
                    ? store.getActiveRequirement(profile.department_id, profile.admission_year)
                    : Promise.resolve(null),
                store.getActiveCompletedCourses(profile.id),
            ]);

            const progress = calculateGraduationProgress({
                departmentId: profile.department_id,
                admissionYear: profile.admission_year,
                requirement,
                completedCourses,
            });

            return jsonOk({
                profile: {
                    id: profile.id,
                    full_name: profile.full_name,
                    department_id: profile.department_id,
                    department_code: department?.department_code ?? null,
                    department_name: department?.department_name ?? null,
                    admission_year: profile.admission_year,
                },
                ...progress,
            }, requestId, corsHeaders);
        }

        throw new HttpError(404, 'ROUTE_NOT_FOUND', '查無此畢業進度端點');
    }, { rateLimitScope: 'graduation-progress', maxRequestsPerMinute: 120 });
}

serveIfDeno(createGraduationProgressHandler());
