import { requireAuth, type AuthContext } from '../_shared/auth.ts';
import { createEdgeHandler, extractSubPath, serveIfDeno } from '../_shared/edge-runner.ts';
import { HttpError, jsonOk } from '../_shared/http.ts';
import { createSupabaseAuthContext, getServiceClient } from '../_shared/supabase-adapter.ts';
import {
    DEPARTMENT_CODE_PATTERN,
    TERM_PATTERN,
    UUID_PATTERN,
    normalizeSearchText,
} from '../_shared/validation.ts';

export interface CourseMeetingRecord {
    id?: string;
    weekday: number;
    periods: number[];
    periods_text: string;
    weeks: number[] | null;
    weeks_text: string;
    classroom: string;
}

export interface CourseRecord {
    id: string;
    course_key: string;
    semester: string;
    full_code: string;
    course_code: string;
    section: string;
    course_name: string;
    english_name: string;
    department_id: string;
    department_code: string;
    department_name: string;
    credits: number;
    hours: number;
    course_type_code: string;
    course_type: string;
    grade: string;
    class_group: string;
    is_closed: boolean;
    is_archived: boolean;
    version: number;
    meetings: CourseMeetingRecord[];
}

export interface CourseFilterParams {
    semester: string;
    q: string;
    departmentCode: string;
    departmentName: string;
    types: string[];
    grades: string[];
    weekdays: number[];
    periods: number[];
    classGroup: string;
    room: string;
    code: string;
    category: string;
    sort: 'default' | 'code_asc' | 'name_asc' | 'credits_desc' | 'credits_asc';
    page: number;
    pageSize: number;
}

export interface CatalogOptionsPayload {
    catalogRevision: number;
    semesters: string[];
    departments: Array<{ id: string; department_code: string; department_name: string }>;
    types: Array<{ code: string; name: string }>;
    categories: string[];
    grades: string[];
    weekdays: number[];
    periods: number[];
}

export interface CoursesStore {
    getCatalogRevision(): Promise<number>;
    getDepartments(): Promise<Array<{ id: string; department_code: string; department_name: string }>>;
    getPublishedCourses(semester?: string): Promise<CourseRecord[]>;
    getCourseByIdOrKey(idOrKey: string): Promise<CourseRecord | null>;
    getCatalogOptions?(): Promise<CatalogOptionsPayload>;
}

const VALID_SORTS = new Set(['default', 'code_asc', 'name_asc', 'credits_desc', 'credits_asc']);
const COLLATOR = new Intl.Collator('zh-TW', { numeric: true });
const MAX_EXPORT_ROWS = 5000;

function parseListParam(url: URL, name: string): string[] {
    const all = url.searchParams.getAll(name)
        .flatMap(v => v.split(','))
        .map(v => normalizeSearchText(v))
        .filter(Boolean);
    return [...new Set(all)];
}

export function parseCourseQueryParams(url: URL): CourseFilterParams {
    const semester = (url.searchParams.get('semester') ?? '').trim();
    if (semester && !TERM_PATTERN.test(semester)) {
        throw new HttpError(422, 'INVALID_SEMESTER', '開課學期格式須為四位代碼（例如 1151）');
    }
    const departmentCode = (url.searchParams.get('departmentCode') ?? '').trim().toUpperCase();
    if (departmentCode && !DEPARTMENT_CODE_PATTERN.test(departmentCode)) {
        throw new HttpError(422, 'INVALID_DEPARTMENT_CODE', '系所代碼格式不符');
    }
    const weekdays = parseListParam(url, 'weekdays').map(v => {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 7) throw new HttpError(422, 'INVALID_WEEKDAY', '星期須為 1 至 7');
        return n;
    });
    const periods = parseListParam(url, 'periods').map(v => {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 14) throw new HttpError(422, 'INVALID_PERIOD', '節次須為 1 至 14');
        return n;
    });
    const sortRaw = (url.searchParams.get('sort') ?? 'default').trim();
    if (!VALID_SORTS.has(sortRaw)) {
        throw new HttpError(422, 'INVALID_SORT', '不支援的排序條件');
    }
    const pageRaw = Number(url.searchParams.get('page') ?? '1');
    const sizeRaw = Number(url.searchParams.get('pageSize') ?? '20');
    const page = Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
    const pageSize = Number.isInteger(sizeRaw) && sizeRaw >= 1 ? Math.min(sizeRaw, 100) : 20;

    return {
        semester,
        q: normalizeSearchText(url.searchParams.get('q') ?? url.searchParams.get('subjectName') ?? '').toLowerCase(),
        departmentCode,
        departmentName: normalizeSearchText(url.searchParams.get('departmentName') ?? '').toLowerCase(),
        types: parseListParam(url, 'types').map(v => v.toLowerCase()),
        grades: parseListParam(url, 'grades').map(v => v.toLowerCase()),
        weekdays,
        periods,
        classGroup: normalizeSearchText(url.searchParams.get('classGroup') ?? '').toLowerCase(),
        room: normalizeSearchText(url.searchParams.get('room') ?? '').toLowerCase(),
        code: normalizeSearchText(url.searchParams.get('code') ?? url.searchParams.get('courseCode') ?? '').toLowerCase(),
        category: normalizeSearchText(url.searchParams.get('category') ?? url.searchParams.get('typeName') ?? '').toLowerCase(),
        sort: sortRaw as CourseFilterParams['sort'],
        page,
        pageSize,
    };
}

function matchesMeetings(meetings: CourseMeetingRecord[], params: CourseFilterParams): boolean {
    if (!params.weekdays.length && !params.periods.length && !params.room) return true;
    const daySet = new Set(params.weekdays);
    const periodSet = new Set(params.periods);
    return meetings.some(m => {
        if (daySet.size && !daySet.has(m.weekday)) return false;
        if (periodSet.size && !m.periods.some(p => periodSet.has(p))) return false;
        if (params.room && !normalizeSearchText(m.classroom).toLowerCase().includes(params.room)) return false;
        return true;
    });
}

export function filterAndSortCourses(courses: CourseRecord[], params: CourseFilterParams): CourseRecord[] {
    const typeSet = new Set(params.types);
    const gradeSet = new Set(params.grades);

    const matched = courses.filter(c => {
        if (c.is_archived) return false;
        if (params.semester && c.semester !== params.semester) return false;
        if (params.departmentCode && c.department_code !== params.departmentCode) return false;
        if (params.departmentName && normalizeSearchText(c.department_name).toLowerCase() !== params.departmentName) return false;
        if (typeSet.size && !typeSet.has(normalizeSearchText(c.course_type_code).toLowerCase())) return false;
        if (gradeSet.size && !gradeSet.has(normalizeSearchText(c.grade).toLowerCase())) return false;
        if (params.category && normalizeSearchText(c.course_type).toLowerCase() !== params.category) return false;
        if (params.classGroup && !normalizeSearchText(c.class_group).toLowerCase().includes(params.classGroup)) return false;
        if (params.q) {
            const zh = normalizeSearchText(c.course_name).toLowerCase();
            const en = normalizeSearchText(c.english_name).toLowerCase();
            if (!zh.includes(params.q) && !en.includes(params.q)) return false;
        }
        if (params.code) {
            const core = normalizeSearchText(c.course_code).toLowerCase();
            const full = normalizeSearchText(c.full_code).toLowerCase();
            if (!core.includes(params.code) && !full.includes(params.code)) return false;
        }
        return matchesMeetings(c.meetings, params);
    });

    return [...matched].sort((a, b) => {
        switch (params.sort) {
            case 'code_asc':
                return a.course_code.localeCompare(b.course_code) || a.id.localeCompare(b.id);
            case 'name_asc':
                return COLLATOR.compare(a.course_name, b.course_name) || a.id.localeCompare(b.id);
            case 'credits_desc':
                return (b.credits - a.credits) || a.course_key.localeCompare(b.course_key);
            case 'credits_asc':
                return (a.credits - b.credits) || a.course_key.localeCompare(b.course_key);
            default:
                return a.course_key.localeCompare(b.course_key);
        }
    });
}

function buildOptionsFromCourses(
    catalogRevision: number,
    departments: Array<{ id: string; department_code: string; department_name: string }>,
    courses: Array<{ semester: string; course_type_code: string; course_type: string; grade: string }>,
    meetings: Array<{ weekday: number; periods: number[] }>,
): CatalogOptionsPayload {
    const semesters = [...new Set(courses.map(c => c.semester))].sort().reverse();
    const typesMap = new Map<string, string>();
    const categories = new Set<string>();
    const grades = new Set<string>();
    for (const c of courses) {
        typesMap.set(c.course_type_code, c.course_type);
        categories.add(c.course_type);
        grades.add(c.grade);
    }
    const weekdays = new Set<number>();
    const periods = new Set<number>();
    for (const m of meetings) {
        weekdays.add(Number(m.weekday));
        for (const p of m.periods ?? []) periods.add(Number(p));
    }
    return {
        catalogRevision,
        semesters,
        departments,
        types: [...typesMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([code, name]) => ({ code, name })),
        categories: [...categories].sort(COLLATOR.compare),
        grades: [...grades].sort(COLLATOR.compare),
        weekdays: [...weekdays].sort((a, b) => a - b),
        periods: [...periods].sort((a, b) => a - b),
    };
}

function createSupabaseCoursesStore(): CoursesStore {
    let optionsCache: { revision: number; expiresAt: number; payload: CatalogOptionsPayload } | null = null;
    const semesterCache = new Map<string, { revision: number; expiresAt: number; courses: CourseRecord[] }>();
    const CACHE_TTL_MS = 30_000;

    const normalizeRow = (row: Record<string, unknown>): CourseRecord => {
        const dept = row.departments as { department_code?: string; department_name?: string } | null;
        const rawMeetings = Array.isArray(row.course_meetings) ? row.course_meetings : (Array.isArray(row.meetings) ? row.meetings : []);
        return {
            id: String(row.id),
            course_key: String(row.course_key),
            semester: String(row.semester),
            full_code: String(row.full_code),
            course_code: String(row.course_code),
            section: String(row.section ?? ''),
            course_name: String(row.course_name),
            english_name: String(row.english_name ?? ''),
            department_id: String(row.department_id),
            department_code: String(row.department_code ?? dept?.department_code ?? ''),
            department_name: String(row.department_name ?? dept?.department_name ?? ''),
            credits: Number(row.credits),
            hours: Number(row.hours),
            course_type_code: String(row.course_type_code),
            course_type: String(row.course_type),
            grade: String(row.grade),
            class_group: String(row.class_group),
            is_closed: Boolean(row.is_closed),
            is_archived: Boolean(row.is_archived),
            version: Number(row.version ?? 1),
            meetings: rawMeetings.map((m: Record<string, unknown>) => ({
                id: String(m.id ?? ''),
                weekday: Number(m.weekday),
                periods: Array.isArray(m.periods) ? m.periods.map(Number) : [],
                periods_text: String(m.periods_text ?? ''),
                weeks: Array.isArray(m.weeks) ? m.weeks.map(Number) : null,
                weeks_text: String(m.weeks_text ?? ''),
                classroom: String(m.classroom ?? ''),
            })),
        };
    };

    const selectColumns = `
        id, course_key, semester, full_code, course_code, section, course_name, english_name,
        department_id, credits, hours, course_type_code, course_type, grade, class_group,
        is_closed, is_archived, version,
        departments!inner(department_code, department_name),
        course_meetings(id, weekday, periods, periods_text, weeks, weeks_text, classroom)
    `;

    const getRevision = async () => {
        const client = getServiceClient();
        const { data, error } = await client.from('catalog_state').select('revision').eq('id', 1).single();
        if (error) throw error;
        return Number(data.revision);
    };

    const getDepts = async () => {
        const client = getServiceClient();
        const { data, error } = await client
            .from('departments')
            .select('id, department_code, department_name')
            .eq('is_active', true)
            .order('department_code');
        if (error) throw error;
        return data ?? [];
    };

    return {
        getCatalogRevision: getRevision,
        getDepartments: getDepts,
        async getCatalogOptions() {
            const now = Date.now();
            if (optionsCache && optionsCache.expiresAt > now) {
                return optionsCache.payload;
            }
            const client = getServiceClient();
            const { data, error } = await client.rpc('rpc_get_catalog_options');
            if (error) throw error;
            const payload = data as CatalogOptionsPayload;
            optionsCache = { revision: payload.catalogRevision, expiresAt: now + CACHE_TTL_MS, payload };
            return payload;
        },
        async getPublishedCourses(semester?: string) {
            const key = semester || 'ALL';
            const now = Date.now();
            const cached = semesterCache.get(key);
            if (cached && cached.expiresAt > now) {
                return cached.courses;
            }
            const client = getServiceClient();
            const [{ data: revData, error: revErr }, { data, error }] = await Promise.all([
                client.from('catalog_state').select('revision').eq('id', 1).single(),
                client.rpc('rpc_get_semester_courses', { p_semester: semester || null }),
            ]);
            if (revErr) throw revErr;
            if (error) throw error;
            const revision = Number(revData.revision);
            const rows = (Array.isArray(data) ? data : []).map(r => normalizeRow(r as Record<string, unknown>));
            semesterCache.set(key, { revision, expiresAt: now + CACHE_TTL_MS, courses: rows });
            return rows;
        },
        async getCourseByIdOrKey(idOrKey: string) {
            const client = getServiceClient();
            const col = UUID_PATTERN.test(idOrKey) ? 'id' : 'course_key';
            const { data, error } = await client
                .from('courses')
                .select(selectColumns)
                .eq(col, idOrKey)
                .eq('is_archived', false)
                .maybeSingle();
            if (error) throw error;
            return data ? normalizeRow(data as Record<string, unknown>) : null;
        },
    };
}

export function createCoursesHandler(
    store: CoursesStore = createSupabaseCoursesStore(),
    authCtx: AuthContext = createSupabaseAuthContext(),
) {
    return createEdgeHandler(async (req, requestId, corsHeaders) => {
        if (req.method !== 'GET') {
            throw new HttpError(405, 'METHOD_NOT_ALLOWED', '課程查詢端點僅支援 GET 請求');
        }
        // 本系統採正式登入制，未登入禁止查詢課程資料
        await requireAuth(req, authCtx);

        const url = new URL(req.url);
        const path = extractSubPath(req, 'courses');

        if (path === '/options') {
            if (store.getCatalogOptions) {
                const payload = await store.getCatalogOptions();
                return jsonOk(payload, requestId, corsHeaders);
            }
            const [catalogRevision, departments, courses] = await Promise.all([
                store.getCatalogRevision(),
                store.getDepartments(),
                store.getPublishedCourses(),
            ]);
            const meetings = courses.flatMap(c => c.meetings);
            return jsonOk(
                buildOptionsFromCourses(catalogRevision, departments, courses, meetings),
                requestId,
                corsHeaders,
            );
        }

        if (path === '/bundle') {
            const semester = (url.searchParams.get('semester') ?? '').trim();
            if (!TERM_PATTERN.test(semester)) {
                throw new HttpError(422, 'INVALID_SEMESTER', '載入學期快取須指定有效學期代碼');
            }
            const courses = await store.getPublishedCourses(semester);
            const catalogRevision = await store.getCatalogRevision().catch(() => 1);
            return jsonOk(courses, requestId, corsHeaders, {
                meta: { semester, total: courses.length, catalogRevision },
            });
        }

        if (path === '/export') {
            const params = parseCourseQueryParams(url);
            const [catalogRevision, rawCourses] = await Promise.all([
                store.getCatalogRevision(),
                store.getPublishedCourses(params.semester || undefined),
            ]);
            const filtered = filterAndSortCourses(rawCourses, params);
            if (filtered.length > MAX_EXPORT_ROWS) {
                throw new HttpError(
                    422,
                    'EXPORT_LIMIT_EXCEEDED',
                    `符合條件的課程共 ${filtered.length} 筆，超過單次匯出上限（${MAX_EXPORT_ROWS} 筆），請縮小查詢範圍後再匯出`,
                );
            }
            return jsonOk(filtered, requestId, corsHeaders, {
                meta: { total: filtered.length, catalogRevision },
            });
        }

        if (path === '/' || path === '') {
            const params = parseCourseQueryParams(url);
            const [catalogRevision, rawCourses] = await Promise.all([
                store.getCatalogRevision(),
                store.getPublishedCourses(params.semester || undefined),
            ]);
            const filtered = filterAndSortCourses(rawCourses, params);
            const total = filtered.length;
            const totalPages = Math.max(1, Math.ceil(total / params.pageSize));
            const safePage = Math.min(params.page, totalPages);
            const start = (safePage - 1) * params.pageSize;
            const items = filtered.slice(start, start + params.pageSize);
            return jsonOk(items, requestId, corsHeaders, {
                meta: {
                    total,
                    page: safePage,
                    pageSize: params.pageSize,
                    totalPages,
                    catalogRevision,
                },
            });
        }

        const idMatch = /^\/([^/]+)$/u.exec(path);
        if (idMatch) {
            const idOrKey = decodeURIComponent(idMatch[1]);
            const course = await store.getCourseByIdOrKey(idOrKey);
            if (!course) {
                throw new HttpError(404, 'COURSE_NOT_FOUND', '找不到該門課程或已下架');
            }
            return jsonOk(course, requestId, corsHeaders);
        }

        throw new HttpError(404, 'ROUTE_NOT_FOUND', '查無此 API 路徑');
    }, { rateLimitScope: 'courses', maxRequestsPerMinute: 240 });
}

serveIfDeno(createCoursesHandler());
