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
    source_serial?: string;
    main_teacher?: string;
    teachers?: string;
    enrollment_total?: number;
    enrollment_male?: number;
    enrollment_female?: number;
    remarks?: string;
    chinese_summary?: string;
    english_summary?: string;
    old_main_teacher_code?: string;
    old_subject_code?: string;
    old_schedule_code?: string;
    old_schedule_name?: string;
    old_teacher_codes?: string;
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
    teacher: string;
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
    getPublishedCourses(semester?: string, includeDetails?: boolean): Promise<CourseRecord[]>;
    getSemesterBundle?(semester: string, includeDetails?: boolean): Promise<{ courses: CourseRecord[]; catalogRevision: number }>;
    getSemesterDetails?(semester: string): Promise<{ details: Array<Record<string, unknown>>; catalogRevision: number }>;
    getCourseByIdOrKey(idOrKey: string): Promise<CourseRecord | null>;
    getCatalogOptions?(): Promise<CatalogOptionsPayload>;
}

const VALID_SORTS = new Set(['default', 'code_asc', 'name_asc', 'credits_desc', 'credits_asc']);
const COLLATOR = new Intl.Collator('zh-TW', { numeric: true });
const MAX_EXPORT_ROWS = 5000;
const WEEKS_IN_SEMESTER = 18;

function isFullSemesterWeeks(weeks: number[] | null): boolean {
    return Array.isArray(weeks)
        && weeks.length === WEEKS_IN_SEMESTER
        && weeks.every((w, idx) => w === idx + 1);
}

export function compactDetailsCourses(courses: CourseRecord[]): Array<Record<string, unknown>> {
    const optionalKeys = [
        'source_serial', 'chinese_summary', 'english_summary',
        'old_main_teacher_code', 'old_subject_code', 'old_schedule_code',
        'old_schedule_name', 'old_teacher_codes',
    ] as const;
    return courses.map(c => {
        const entry: Record<string, unknown> = { id: c.id };
        for (const key of optionalKeys) {
            const val = c[key];
            if (val) entry[key] = val;
        }
        return entry;
    });
}

export function compactBundleCourses(courses: CourseRecord[]) {
    return courses.map(c => ({
        id: c.id,
        semester: c.semester,
        full_code: c.full_code,
        course_code: c.course_code,
        section: c.section,
        course_name: c.course_name,
        english_name: c.english_name,
        department_code: c.department_code,
        credits: c.credits,
        hours: c.hours,
        course_type_code: c.course_type_code,
        course_type: c.course_type,
        grade: c.grade,
        class_group: c.class_group,
        is_closed: c.is_closed,
        main_teacher: c.main_teacher ?? '',
        teachers: c.teachers ?? '',
        enrollment_total: Number(c.enrollment_total ?? 0),
        enrollment_male: Number(c.enrollment_male ?? 0),
        enrollment_female: Number(c.enrollment_female ?? 0),
        remarks: c.remarks ?? '',
        meetings: c.meetings.map(m => ({
            weekday: m.weekday,
            periods: m.periods,
            periods_text: m.periods_text,
            weeks: isFullSemesterWeeks(m.weeks) ? 'all' : m.weeks,
            weeks_text: m.weeks_text,
            classroom: m.classroom,
        })),
    }));
}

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
        teacher: normalizeSearchText(url.searchParams.get('teacher') ?? '').toLowerCase(),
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
        if (params.teacher) {
            const mt = normalizeSearchText(c.main_teacher ?? '').toLowerCase();
            const ts = normalizeSearchText(c.teachers ?? '').toLowerCase();
            if (!mt.includes(params.teacher) && !ts.includes(params.teacher)) return false;
        }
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
    let optionsCache: { revision: number; checkedAt: number; expiresAt: number; payload: CatalogOptionsPayload } | null = null;
    const semesterCache = new Map<string, { revision: number; checkedAt: number; expiresAt: number; courses: CourseRecord[] }>();
    const detailsCache = new Map<string, { revision: number; checkedAt: number; expiresAt: number; details: Array<Record<string, unknown>>; byId: Map<string, Record<string, unknown>> }>();
    const CACHE_TTL_MS = 5 * 60_000;
    const REV_RECHECK_MS = 15_000;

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
            main_teacher: String(row.main_teacher ?? ''),
            teachers: String(row.teachers ?? ''),
            enrollment_total: Number(row.enrollment_total ?? 0),
            enrollment_male: Number(row.enrollment_male ?? 0),
            enrollment_female: Number(row.enrollment_female ?? 0),
            remarks: String(row.remarks ?? ''),
            ...(row.source_serial !== undefined ? { source_serial: String(row.source_serial ?? '') } : {}),
            ...(row.chinese_summary !== undefined ? { chinese_summary: String(row.chinese_summary ?? '') } : {}),
            ...(row.english_summary !== undefined ? { english_summary: String(row.english_summary ?? '') } : {}),
            ...(row.old_main_teacher_code !== undefined ? { old_main_teacher_code: String(row.old_main_teacher_code ?? '') } : {}),
            ...(row.old_subject_code !== undefined ? { old_subject_code: String(row.old_subject_code ?? '') } : {}),
            ...(row.old_schedule_code !== undefined ? { old_schedule_code: String(row.old_schedule_code ?? '') } : {}),
            ...(row.old_schedule_name !== undefined ? { old_schedule_name: String(row.old_schedule_name ?? '') } : {}),
            ...(row.old_teacher_codes !== undefined ? { old_teacher_codes: String(row.old_teacher_codes ?? '') } : {}),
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
        source_serial, main_teacher, teachers, enrollment_total, enrollment_male, enrollment_female,
        remarks, chinese_summary, english_summary,
        old_main_teacher_code, old_subject_code, old_schedule_code, old_schedule_name, old_teacher_codes,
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

    const isCacheFresh = async <T extends { revision: number; checkedAt: number; expiresAt: number }>(entry: T | undefined | null): Promise<boolean> => {
        const now = Date.now();
        if (!entry || entry.expiresAt <= now) return false;
        if ((now - entry.checkedAt) < REV_RECHECK_MS) return true;
        const liveRev = await getRevision().catch(() => entry.revision);
        if (liveRev === entry.revision) {
            entry.checkedAt = now;
            return true;
        }
        return false;
    };

    const normalizeDetailRow = (raw: Record<string, unknown>): Record<string, unknown> => ({
        id: String(raw.id),
        ...(raw.source_serial ? { source_serial: String(raw.source_serial) } : {}),
        ...(raw.chinese_summary ? { chinese_summary: String(raw.chinese_summary) } : {}),
        ...(raw.english_summary ? { english_summary: String(raw.english_summary) } : {}),
        ...(raw.old_main_teacher_code ? { old_main_teacher_code: String(raw.old_main_teacher_code) } : {}),
        ...(raw.old_subject_code ? { old_subject_code: String(raw.old_subject_code) } : {}),
        ...(raw.old_schedule_code ? { old_schedule_code: String(raw.old_schedule_code) } : {}),
        ...(raw.old_schedule_name ? { old_schedule_name: String(raw.old_schedule_name) } : {}),
        ...(raw.old_teacher_codes ? { old_teacher_codes: String(raw.old_teacher_codes) } : {}),
    });

    return {
        getCatalogRevision: getRevision,
        getDepartments: getDepts,
        async getCatalogOptions() {
            if (await isCacheFresh(optionsCache)) {
                return optionsCache!.payload;
            }
            const client = getServiceClient();
            const { data, error } = await client.rpc('rpc_get_catalog_options');
            if (error) throw error;
            const now = Date.now();
            const payload = data as CatalogOptionsPayload;
            optionsCache = { revision: payload.catalogRevision, checkedAt: now, expiresAt: now + CACHE_TTL_MS, payload };
            return payload;
        },
        async getSemesterBundle(semester: string, includeDetails = false) {
            const cacheKey = `${semester}:${includeDetails ? 'full' : 'lite'}`;
            const cached = semesterCache.get(cacheKey);
            if (await isCacheFresh(cached)) {
                return { courses: cached!.courses, catalogRevision: cached!.revision };
            }
            const client = getServiceClient();
            const [{ data: revData, error: revErr }, rpcRes] = await Promise.all([
                client.from('catalog_state').select('revision').eq('id', 1).single(),
                client.rpc('rpc_get_semester_courses', {
                    p_semester: semester || null,
                    p_include_details: includeDetails,
                }),
            ]);
            if (revErr) throw revErr;
            if (rpcRes.error) throw rpcRes.error;
            const rawList = rpcRes.data;
            const now = Date.now();
            const revision = Number(revData.revision);
            const rows = (Array.isArray(rawList) ? rawList : []).map(r => normalizeRow(r as Record<string, unknown>));
            semesterCache.set(cacheKey, { revision, checkedAt: now, expiresAt: now + CACHE_TTL_MS, courses: rows });
            return { courses: rows, catalogRevision: revision };
        },
        async getSemesterDetails(semester: string) {
            const cached = detailsCache.get(semester);
            if (await isCacheFresh(cached)) {
                return { details: cached!.details, catalogRevision: cached!.revision };
            }
            const fullCached = semesterCache.get(`${semester}:full`);
            if (await isCacheFresh(fullCached)) {
                const details = compactDetailsCourses(fullCached!.courses);
                const byId = new Map(details.map(d => [String(d.id), d]));
                detailsCache.set(semester, { revision: fullCached!.revision, checkedAt: Date.now(), expiresAt: Date.now() + CACHE_TTL_MS, details, byId });
                return { details, catalogRevision: fullCached!.revision };
            }

            const client = getServiceClient();
            const [revision, rpcRes] = await Promise.all([
                getRevision(),
                client.rpc('rpc_get_semester_course_details', { p_semester: semester }),
            ]);

            if (rpcRes.error) throw rpcRes.error;
            const details = (Array.isArray(rpcRes.data) ? rpcRes.data : [])
                .map(r => normalizeDetailRow(r as Record<string, unknown>));
            const finalRev = revision;
            const byId = new Map(details.map(d => [String(d.id), d]));
            const now = Date.now();
            detailsCache.set(semester, { revision: finalRev, checkedAt: now, expiresAt: now + CACHE_TTL_MS, details, byId });
            return { details, catalogRevision: finalRev };
        },
        async getPublishedCourses(semester?: string, includeDetails = true) {
            const bundle = await this.getSemesterBundle!(semester || '', includeDetails);
            return bundle.courses;
        },
        async getCourseByIdOrKey(idOrKey: string) {
            const isUuid = UUID_PATTERN.test(idOrKey);
            const now = Date.now();
            if (isUuid) {
                for (const [key, entry] of semesterCache.entries()) {
                    if (entry.expiresAt <= now) continue;
                    const hit = entry.courses.find(c => c.id === idOrKey);
                    if (!hit) continue;
                    if (key.endsWith(':full')) return hit;
                    const det = detailsCache.get(hit.semester);
                    if (det && det.expiresAt > now) {
                        const d = det.byId.get(idOrKey);
                        return {
                            ...hit,
                            source_serial: String(d?.source_serial ?? ''),
                            chinese_summary: String(d?.chinese_summary ?? ''),
                            english_summary: String(d?.english_summary ?? ''),
                            old_main_teacher_code: String(d?.old_main_teacher_code ?? ''),
                            old_subject_code: String(d?.old_subject_code ?? ''),
                            old_schedule_code: String(d?.old_schedule_code ?? ''),
                            old_schedule_name: String(d?.old_schedule_name ?? ''),
                            old_teacher_codes: String(d?.old_teacher_codes ?? ''),
                        };
                    }
                }
            }
            const client = getServiceClient();
            const col = isUuid ? 'id' : 'course_key';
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
            const includeLatest = url.searchParams.get('includeLatestBundle') === '1';
            let payload: CatalogOptionsPayload;
            if (store.getCatalogOptions) {
                payload = await store.getCatalogOptions();
            } else {
                const [catalogRevision, departments, courses] = await Promise.all([
                    store.getCatalogRevision(),
                    store.getDepartments(),
                    store.getPublishedCourses(undefined, false),
                ]);
                const meetings = courses.flatMap(c => c.meetings);
                payload = buildOptionsFromCourses(catalogRevision, departments, courses, meetings);
            }
            if (includeLatest && payload.semesters?.length) {
                const latestSem = payload.semesters[0];
                const bundle = store.getSemesterBundle
                    ? await store.getSemesterBundle(latestSem, false)
                    : { courses: await store.getPublishedCourses(latestSem, false), catalogRevision: payload.catalogRevision };
                return jsonOk({
                    ...payload,
                    latestBundle: {
                        semester: latestSem,
                        compact: true,
                        courses: compactBundleCourses(bundle.courses),
                    },
                }, requestId, corsHeaders);
            }
            return jsonOk(payload, requestId, corsHeaders);
        }

        if (path === '/bundle') {
            const semester = (url.searchParams.get('semester') ?? '').trim();
            if (!TERM_PATTERN.test(semester)) {
                throw new HttpError(422, 'INVALID_SEMESTER', '載入學期快取須指定有效學期代碼');
            }
            const detailsOnly = url.searchParams.get('detailsOnly') === '1';
            if (detailsOnly) {
                const payload = store.getSemesterDetails
                    ? await store.getSemesterDetails(semester)
                    : {
                        details: compactDetailsCourses(
                            store.getSemesterBundle
                                ? (await store.getSemesterBundle(semester, true)).courses
                                : await store.getPublishedCourses(semester, true),
                        ),
                        catalogRevision: await store.getCatalogRevision().catch(() => 1),
                    };
                return jsonOk(payload.details, requestId, corsHeaders, {
                    meta: { semester, total: payload.details.length, catalogRevision: payload.catalogRevision, detailsOnly: true },
                });
            }
            const compact = url.searchParams.get('compact') === '1';
            const details = url.searchParams.get('details') === '1';
            const bundle = store.getSemesterBundle
                ? await store.getSemesterBundle(semester, details)
                : {
                    courses: await store.getPublishedCourses(semester, details),
                    catalogRevision: await store.getCatalogRevision().catch(() => 1),
                };
            return jsonOk(compact ? compactBundleCourses(bundle.courses) : bundle.courses, requestId, corsHeaders, {
                meta: { semester, total: bundle.courses.length, catalogRevision: bundle.catalogRevision, compact },
            });
        }

        if (path === '/export') {
            const params = parseCourseQueryParams(url);
            const [catalogRevision, rawCourses] = await Promise.all([
                store.getCatalogRevision(),
                store.getPublishedCourses(params.semester || undefined, true),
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
                store.getPublishedCourses(params.semester || undefined, false),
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
