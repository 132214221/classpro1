import { requireAdmin, type AuthContext, type AuthProfile } from '../_shared/auth.ts';
import { createEdgeHandler, extractSubPath, serveIfDeno } from '../_shared/edge-runner.ts';
import { HttpError, jsonOk, readJsonBody } from '../_shared/http.ts';
import { createSupabaseAuthContext } from '../_shared/supabase-adapter.ts';
import { parseOptionalVersion, requireText, requireUuid } from '../_shared/validation.ts';
import {
    parseAdminCompletedCourseInput,
    parseAdminCourseInput,
    parseAdminCreateStudentInput,
    parseAdminStudentUpdateInput,
    parseGraduationRequirementInput,
} from './parsers.ts';
import { createSupabaseAdminStore, type AdminStore } from './supabase-store.ts';

function pagination(url: URL) {
    const pageRaw = Number(url.searchParams.get('page') ?? '1');
    const sizeRaw = Number(url.searchParams.get('pageSize') ?? '20');
    return {
        page: Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : 1,
        pageSize: Number.isInteger(sizeRaw) && sizeRaw >= 1 ? Math.min(sizeRaw, 100) : 20,
    };
}

async function handleCourseRoutes(
    req: Request,
    path: string,
    admin: AuthProfile,
    store: AdminStore,
    requestId: string,
    cors: Record<string, string>,
): Promise<Response | null> {
    const url = new URL(req.url);
    if (path === '/courses') {
        if (req.method === 'GET') {
            const { page, pageSize } = pagination(url);
            const res = await store.listCourses({
                q: url.searchParams.get('q') ?? '',
                semester: url.searchParams.get('semester') ?? '',
                state: url.searchParams.get('state') ?? '',
                page,
                pageSize,
            });
            return jsonOk(res.items, requestId, cors, { meta: { total: res.total, page, pageSize } });
        }
        if (req.method === 'POST') {
            const input = parseAdminCourseInput(await readJsonBody(req), true);
            const created = await store.upsertCourse(admin.id, null, input, requestId);
            return jsonOk(created, requestId, cors, { status: 201 });
        }
    }

    const courseMatch = /^\/courses\/([^/]+)$/u.exec(path);
    if (courseMatch && req.method === 'PATCH') {
        const courseId = requireUuid(courseMatch[1], 'courseId');
        const input = parseAdminCourseInput(await readJsonBody(req), false);
        return jsonOk(await store.upsertCourse(admin.id, courseId, input, requestId), requestId, cors);
    }

    const archiveMatch = /^\/courses\/([^/]+)\/(archive|restore)$/u.exec(path);
    if (archiveMatch && req.method === 'POST') {
        const courseId = requireUuid(archiveMatch[1], 'courseId');
        const body = await readJsonBody(req).catch(() => ({}));
        const version = parseOptionalVersion((body as Record<string, unknown>).version);
        const archived = archiveMatch[2] === 'archive';
        return jsonOk(await store.setCourseArchived(admin.id, courseId, archived, version, requestId), requestId, cors);
    }

    if (path === '/catalog/export' && req.method === 'GET') {
        return jsonOk(await store.exportCatalog(), requestId, cors);
    }

    if (path === '/imports' && req.method === 'POST') {
        const body = await readJsonBody(req, 2 * 1024 * 1024);
        if (!Array.isArray(body.rows)) {
            throw new HttpError(400, 'INVALID_IMPORT_ROWS', '匯入預覽需要 rows 陣列');
        }
        return jsonOk(await store.createImportPreview(admin.id, body.rows, requestId), requestId, cors, { status: 201 });
    }

    const importGetMatch = /^\/imports\/([^/]+)$/u.exec(path);
    if (importGetMatch && req.method === 'GET') {
        const batch = await store.getImportPreview(admin.id, requireUuid(importGetMatch[1], 'batchId'));
        if (!batch) throw new HttpError(404, 'BATCH_NOT_FOUND', '找不到指定匯入預覽批次');
        return jsonOk(batch, requestId, cors);
    }

    const importCommitMatch = /^\/imports\/([^/]+)\/commit$/u.exec(path);
    if (importCommitMatch && req.method === 'POST') {
        const batchId = requireUuid(importCommitMatch[1], 'batchId');
        return jsonOk(await store.commitImportPreview(admin.id, batchId, requestId), requestId, cors);
    }
    return null;
}

async function handleStudentAndAcademicRoutes(
    req: Request,
    path: string,
    admin: AuthProfile,
    store: AdminStore,
    requestId: string,
    cors: Record<string, string>,
): Promise<Response | null> {
    const url = new URL(req.url);
    if ((path === '/users' || path === '/students') && req.method === 'GET') {
        const { page, pageSize } = pagination(url);
        const role = path === '/students' ? 'student' : (url.searchParams.get('role') ?? '');
        const res = await store.listUsers({ q: url.searchParams.get('q') ?? '', role, page, pageSize });
        return jsonOk(res.items, requestId, cors, { meta: { total: res.total, page, pageSize } });
    }

    if (path === '/students' && req.method === 'POST') {
        const input = parseAdminCreateStudentInput(await readJsonBody(req));
        return jsonOk(await store.createStudentAccount(admin.id, input, requestId), requestId, cors, { status: 201 });
    }

    const studentPatch = /^\/students\/([^/]+)$/u.exec(path);
    if (studentPatch && req.method === 'PATCH') {
        const userId = requireUuid(studentPatch[1], 'studentId');
        const input = parseAdminStudentUpdateInput(await readJsonBody(req));
        return jsonOk(await store.updateStudentProfile(admin.id, userId, input, requestId), requestId, cors);
    }

    const studentCompleted = /^\/students\/([^/]+)\/completed-courses$/u.exec(path);
    if (studentCompleted) {
        const studentId = requireUuid(studentCompleted[1], 'studentId');
        if (req.method === 'GET') {
            return jsonOk(await store.listStudentCompletedCourses(studentId), requestId, cors);
        }
        if (req.method === 'POST') {
            const input = parseAdminCompletedCourseInput(await readJsonBody(req), true);
            return jsonOk(
                await store.upsertCompletedCourse(admin.id, null, studentId, input, requestId),
                requestId,
                cors,
                { status: 201 },
            );
        }
    }

    const completedMatch = /^\/completed-courses\/([^/]+)$/u.exec(path);
    if (completedMatch) {
        const recordId = requireUuid(completedMatch[1], 'recordId');
        if (req.method === 'PATCH') {
            const input = parseAdminCompletedCourseInput(await readJsonBody(req), false);
            return jsonOk(
                await store.upsertCompletedCourse(admin.id, recordId, null, input, requestId),
                requestId,
                cors,
            );
        }
        if (req.method === 'DELETE') {
            const body = await readJsonBody(req);
            const reason = requireText(body.void_reason, '作廢／刪除原因', 1, 300);
            const version = parseOptionalVersion(body.version);
            return jsonOk(
                await store.voidCompletedCourse(admin.id, recordId, reason, version, requestId),
                requestId,
                cors,
            );
        }
    }

    if (path === '/graduation-requirements') {
        if (req.method === 'GET') {
            const deptId = url.searchParams.get('departmentId')?.trim();
            return jsonOk(
                await store.listGraduationRequirements(deptId ? requireUuid(deptId, 'departmentId') : undefined),
                requestId,
                cors,
            );
        }
        if (req.method === 'POST') {
            const input = parseGraduationRequirementInput(await readJsonBody(req), true);
            return jsonOk(
                await store.upsertGraduationRequirement(admin.id, null, input, requestId),
                requestId,
                cors,
                { status: 201 },
            );
        }
    }

    const reqPatch = /^\/graduation-requirements\/([^/]+)$/u.exec(path);
    if (reqPatch && req.method === 'PATCH') {
        const reqId = requireUuid(reqPatch[1], 'requirementId');
        const input = parseGraduationRequirementInput(await readJsonBody(req), false);
        return jsonOk(await store.upsertGraduationRequirement(admin.id, reqId, input, requestId), requestId, cors);
    }

    if (path === '/audit-logs' && req.method === 'GET') {
        const { page, pageSize } = pagination(url);
        const res = await store.listAuditLogs(page, pageSize);
        return jsonOk(res.items, requestId, cors, { meta: { total: res.total, page, pageSize } });
    }
    return null;
}

export function createAdminHandler(
    store: AdminStore = createSupabaseAdminStore(),
    authCtx: AuthContext = createSupabaseAuthContext(),
) {
    return createEdgeHandler(async (req, requestId, corsHeaders) => {
        const path = extractSubPath(req, 'admin');
        const admin = await requireAdmin(req, authCtx, `admin:${req.method}:${path}`, requestId, {
            live: req.method !== 'GET',
        });

        const courseRes = await handleCourseRoutes(req, path, admin, store, requestId, corsHeaders);
        if (courseRes) return courseRes;

        const academicRes = await handleStudentAndAcademicRoutes(req, path, admin, store, requestId, corsHeaders);
        if (academicRes) return academicRes;

        throw new HttpError(404, 'ROUTE_NOT_FOUND', '查無此管理後台 API 路徑');
    }, { rateLimitScope: 'admin', maxRequestsPerMinute: 120 });
}

serveIfDeno(createAdminHandler());
