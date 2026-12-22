import { WEEKS_PER_SEMESTER, normalizeText } from '../core/course-schema.mjs';
import { apiRequest } from './api-client.mjs';

const OPTIONS_CACHE_KEY = 'classpro:catalog:options:v5';
const BUNDLE_CACHE_PREFIX = 'classpro:catalog:bundle:v5:';
const DETAILS_CACHE_PREFIX = 'classpro:catalog:details:v1:';
const OPTIONS_TTL_MS = 60_000;
const FULL_WEEKS = Array.from({ length: WEEKS_PER_SEMESTER }, (_, idx) => idx + 1);

let memOptions = null;
let memOptionsFetchedAt = 0;
let inflightOptions = null;
const memSemesterBundles = new Map();
const memSemesterDetails = new Map();
const memSemesterFullDetails = new Map();
const inflightBundles = new Map();
const inflightDetails = new Map();

function buildSearchIndex(c) {
    const rooms = (c.meetings ?? []).map(m => normalizeText(m.classroom)).filter(Boolean);
    return {
        name: normalizeText(c.course_name),
        en: normalizeText(c.english_name),
        code: normalizeText(c.course_code),
        fullCode: normalizeText(c.full_code),
        group: normalizeText(c.class_group),
        teacher: `${normalizeText(c.main_teacher)} ${normalizeText(c.teachers)}`.trim(),
        remarks: normalizeText(c.remarks),
        rooms,
    };
}

function normalizeDetailRecord(raw) {
    return {
        id: raw.id,
        source_serial: raw.source_serial ?? '',
        chinese_summary: raw.chinese_summary ?? '',
        english_summary: raw.english_summary ?? '',
        old_main_teacher_code: raw.old_main_teacher_code ?? '',
        old_subject_code: raw.old_subject_code ?? '',
        old_schedule_code: raw.old_schedule_code ?? '',
        old_schedule_name: raw.old_schedule_name ?? '',
        old_teacher_codes: raw.old_teacher_codes ?? '',
    };
}

function applyDetailToCourse(course, detail) {
    if (!course || !detail) return course;
    if (detail.source_serial !== undefined) course.source_serial = detail.source_serial;
    course.chinese_summary = detail.chinese_summary ?? '';
    course.english_summary = detail.english_summary ?? '';
    course.old_main_teacher_code = detail.old_main_teacher_code ?? '';
    course.old_subject_code = detail.old_subject_code ?? '';
    course.old_schedule_code = detail.old_schedule_code ?? '';
    course.old_schedule_name = detail.old_schedule_name ?? '';
    course.old_teacher_codes = detail.old_teacher_codes ?? '';
    return course;
}

function mergeDetailsIntoBundle(semester, revision, detailMap) {
    if (!detailMap?.size) return;
    const bundle = memSemesterBundles.get(semester);
    if (!bundle || (revision && bundle.revision !== revision)) return;
    for (const c of bundle.courses) {
        const d = detailMap.get(c.id);
        if (d) applyDetailToCourse(c, d);
        else if (c.chinese_summary === undefined) {
            applyDetailToCourse(c, normalizeDetailRecord({ id: c.id }));
        }
    }
}

function clearBundleStorageOnly() {
    memSemesterBundles.clear();
    memSemesterDetails.clear();
    memSemesterFullDetails.clear();
    try {
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
            const k = sessionStorage.key(i);
            if (k && (k.startsWith(BUNDLE_CACHE_PREFIX) || k.startsWith(DETAILS_CACHE_PREFIX))) {
                sessionStorage.removeItem(k);
            }
        }
    } catch {
        // ignore storage errors
    }
}

export function expandCompactCourses(rows, departments = []) {
    const deptMap = new Map(departments.map(d => [d.department_code, d.department_name]));
    return (rows ?? []).map(c => {
        const expanded = {
            ...c,
            course_key: c.course_key || `${c.semester}:${c.full_code}`,
            department_name: c.department_name || deptMap.get(c.department_code) || '',
            main_teacher: c.main_teacher ?? '',
            teachers: c.teachers ?? '',
            enrollment_total: Number(c.enrollment_total ?? 0),
            enrollment_male: Number(c.enrollment_male ?? 0),
            enrollment_female: Number(c.enrollment_female ?? 0),
            remarks: c.remarks ?? '',
            is_archived: Boolean(c.is_archived),
            meetings: (c.meetings ?? []).map(m => ({
                ...m,
                weeks: m.weeks === 'all' ? [...FULL_WEEKS] : m.weeks,
            })),
        };
        expanded._search = buildSearchIndex(expanded);
        return expanded;
    });
}

function readBundleStorage(semester, revision) {
    try {
        const raw = sessionStorage.getItem(`${BUNDLE_CACHE_PREFIX}${semester}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.courses)) return null;
        if (revision && parsed.revision !== revision) return null;
        for (const c of parsed.courses) {
            if (!c._search) c._search = buildSearchIndex(c);
        }
        return parsed;
    } catch {
        return null;
    }
}

function writeBundleStorage(semester, revision, courses) {
    try {
        const lite = courses.map(({ _search, ...rest }) => rest);
        sessionStorage.setItem(`${BUNDLE_CACHE_PREFIX}${semester}`, JSON.stringify({ revision, courses: lite }));
    } catch {
        // ignore storage quota limit on large semesters
    }
}

function readDetailsStorage(semester, revision) {
    try {
        const raw = sessionStorage.getItem(`${DETAILS_CACHE_PREFIX}${semester}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.items)) return null;
        if (revision && parsed.revision !== revision) return null;
        const map = new Map(parsed.items.map(item => [item.id, normalizeDetailRecord(item)]));
        return { revision: parsed.revision, map };
    } catch {
        return null;
    }
}

function writeDetailsStorage(semester, revision, items) {
    try {
        sessionStorage.setItem(`${DETAILS_CACHE_PREFIX}${semester}`, JSON.stringify({ revision, items }));
    } catch {
        // ignore storage quota limit on large semesters
    }
}

export function clearCatalogCache() {
    memOptions = null;
    memOptionsFetchedAt = 0;
    inflightOptions = null;
    inflightBundles.clear();
    inflightDetails.clear();
    try {
        sessionStorage.removeItem(OPTIONS_CACHE_KEY);
    } catch {
        // ignore storage errors
    }
    clearBundleStorageOnly();
}

export function getCachedCatalogOptions({ allowStale = false } = {}) {
    const now = Date.now();
    if (memOptions && (allowStale || (now - memOptionsFetchedAt) < OPTIONS_TTL_MS)) {
        return memOptions;
    }
    try {
        const raw = sessionStorage.getItem(OPTIONS_CACHE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed?.data && (allowStale || (now - Number(parsed.fetchedAt ?? 0)) < OPTIONS_TTL_MS)) {
                memOptions = parsed.data;
                memOptionsFetchedAt = Number(parsed.fetchedAt ?? now);
                return memOptions;
            }
        }
    } catch {
        // ignore
    }
    return null;
}

export async function fetchCatalogOptions(signal, { force = false, includeLatestBundle = false } = {}) {
    if (!force) {
        const cached = getCachedCatalogOptions();
        if (cached) return cached;
    }
    if (inflightOptions && !force) return inflightOptions;

    const prevRevision = memOptions?.catalogRevision ?? null;
    inflightOptions = (async () => {
        try {
            const qs = includeLatestBundle ? '?includeLatestBundle=1' : '';
            const { data } = await apiRequest(`/courses/options${qs}`, { requireAuth: true, signal });
            const { latestBundle, ...opts } = data ?? {};
            if (prevRevision && opts?.catalogRevision && opts.catalogRevision !== prevRevision) {
                clearBundleStorageOnly();
            }
            memOptions = opts;
            memOptionsFetchedAt = Date.now();
            try {
                sessionStorage.setItem(OPTIONS_CACHE_KEY, JSON.stringify({ fetchedAt: memOptionsFetchedAt, data: opts }));
            } catch {
                // ignore quota errors
            }
            if (latestBundle?.semester && Array.isArray(latestBundle.courses)) {
                const courses = latestBundle.compact
                    ? expandCompactCourses(latestBundle.courses, opts.departments ?? [])
                    : latestBundle.courses.map(c => ({ ...c, _search: buildSearchIndex(c) }));
                memSemesterBundles.set(latestBundle.semester, { revision: opts.catalogRevision, courses });
                const storedDet = readDetailsStorage(latestBundle.semester, opts.catalogRevision);
                if (storedDet) {
                    memSemesterDetails.set(latestBundle.semester, storedDet);
                    mergeDetailsIntoBundle(latestBundle.semester, opts.catalogRevision, storedDet.map);
                }
                writeBundleStorage(latestBundle.semester, opts.catalogRevision, courses);
            }
            return opts;
        } finally {
            inflightOptions = null;
        }
    })();
    return inflightOptions;
}

export async function fetchSemesterBundle(semester, catalogRevision, signal) {
    const cached = getCachedSemesterBundle(semester, catalogRevision);
    if (cached) return cached;

    if (inflightBundles.has(semester)) {
        return inflightBundles.get(semester);
    }

    const task = (async () => {
        try {
            const { data, meta } = await apiRequest(
                `/courses/bundle?semester=${encodeURIComponent(semester)}&compact=1`,
                { requireAuth: true, signal },
            );
            const rev = meta?.catalogRevision ?? catalogRevision ?? 1;
            const opts = getCachedCatalogOptions({ allowStale: true });
            const courses = meta?.compact
                ? expandCompactCourses(data ?? [], opts?.departments ?? [])
                : (data ?? []).map(c => ({ ...c, _search: buildSearchIndex(c) }));
            memSemesterBundles.set(semester, { revision: rev, courses });
            const det = memSemesterDetails.get(semester) ?? readDetailsStorage(semester, rev);
            if (det && (!rev || det.revision === rev)) {
                memSemesterDetails.set(semester, det);
                mergeDetailsIntoBundle(semester, rev, det.map);
            }
            writeBundleStorage(semester, rev, courses);
            return courses;
        } finally {
            inflightBundles.delete(semester);
        }
    })();
    inflightBundles.set(semester, task);
    return task;
}

export function getCachedSemesterBundle(semester, catalogRevision = null) {
    const mem = memSemesterBundles.get(semester);
    if (mem && (!catalogRevision || mem.revision === catalogRevision)) {
        return mem.courses;
    }
    const stored = readBundleStorage(semester, catalogRevision);
    if (stored) {
        memSemesterBundles.set(semester, stored);
        const det = memSemesterDetails.get(semester) ?? readDetailsStorage(semester, catalogRevision ?? stored.revision);
        if (det) {
            memSemesterDetails.set(semester, det);
            mergeDetailsIntoBundle(semester, stored.revision, det.map);
        }
        return stored.courses;
    }
    return null;
}

export function getCachedCourseDetail(courseId, semester = null) {
    const rev = memOptions?.catalogRevision ?? null;
    if (semester) {
        const mem = memSemesterDetails.get(semester);
        if (mem && (!rev || mem.revision === rev) && mem.map.has(courseId)) {
            return mem.map.get(courseId);
        }
        const stored = readDetailsStorage(semester, rev);
        if (stored) {
            memSemesterDetails.set(semester, stored);
            mergeDetailsIntoBundle(semester, stored.revision, stored.map);
            if (stored.map.has(courseId)) return stored.map.get(courseId);
        }
    } else {
        for (const entry of memSemesterDetails.values()) {
            if ((!rev || entry.revision === rev) && entry.map.has(courseId)) {
                return entry.map.get(courseId);
            }
        }
    }
    return null;
}

export async function fetchSemesterDetailsMap(semester, catalogRevision = null) {
    if (!semester) return new Map();
    const effectiveRev = catalogRevision ?? memOptions?.catalogRevision ?? null;
    const mem = memSemesterDetails.get(semester);
    if (mem && (!effectiveRev || mem.revision === effectiveRev)) {
        mergeDetailsIntoBundle(semester, mem.revision, mem.map);
        return mem.map;
    }
    const stored = readDetailsStorage(semester, effectiveRev);
    if (stored) {
        memSemesterDetails.set(semester, stored);
        mergeDetailsIntoBundle(semester, stored.revision, stored.map);
        return stored.map;
    }
    if (inflightDetails.has(semester)) {
        return inflightDetails.get(semester);
    }

    const task = (async () => {
        try {
            const { data, meta } = await apiRequest(
                `/courses/bundle?semester=${encodeURIComponent(semester)}&detailsOnly=1`,
                { requireAuth: true },
            );
            let rev = meta?.catalogRevision ?? effectiveRev ?? 1;
            let list = Array.isArray(data) ? data : [];
            let hasAuthoritativeDetails = Boolean(meta?.detailsOnly);

            if (!hasAuthoritativeDetails) {
                const fullRes = await apiRequest(
                    `/courses/bundle?semester=${encodeURIComponent(semester)}&details=1`,
                    { requireAuth: true },
                );
                rev = fullRes.meta?.catalogRevision ?? rev;
                list = Array.isArray(fullRes.data) ? fullRes.data : [];
                hasAuthoritativeDetails = list.some(item => item.chinese_summary !== undefined);
            }

            if (!hasAuthoritativeDetails) {
                return new Map();
            }

            const normalized = list.map(normalizeDetailRecord);
            const map = new Map(normalized.map(item => [item.id, item]));
            memSemesterDetails.set(semester, { revision: rev, map });
            mergeDetailsIntoBundle(semester, rev, map);
            writeDetailsStorage(semester, rev, normalized);
            return map;
        } finally {
            inflightDetails.delete(semester);
        }
    })();
    inflightDetails.set(semester, task);
    return task;
}

export async function fetchCourseDetail(courseId, semester = null) {
    const cached = getCachedCourseDetail(courseId, semester);
    if (cached) return cached;
    const { data } = await apiRequest(`/courses/${encodeURIComponent(courseId)}`, { requireAuth: true });
    if (data && !data._search) data._search = buildSearchIndex(data);
    return data;
}

export async function fetchSemesterFullDetailsMap(semester, catalogRevision = null) {
    if (!semester) return new Map();
    const effectiveRev = catalogRevision ?? memOptions?.catalogRevision ?? null;
    const cached = memSemesterFullDetails.get(semester);
    if (cached && (!effectiveRev || cached.revision === effectiveRev)) {
        return cached.map;
    }

    const bundleCourses = getCachedSemesterBundle(semester, effectiveRev);
    if (bundleCourses?.length) {
        const detMap = await fetchSemesterDetailsMap(semester, effectiveRev);
        const map = new Map(bundleCourses.map(c => {
            const det = detMap.get(c.id);
            return [c.id, det ? { ...c, ...det } : c];
        }));
        memSemesterFullDetails.set(semester, { revision: effectiveRev ?? 1, map });
        return map;
    }

    const { data, meta } = await apiRequest(
        `/courses/bundle?semester=${encodeURIComponent(semester)}&details=1`,
        { requireAuth: true },
    );
    const map = new Map((data ?? []).map(c => [c.id, c]));
    memSemesterFullDetails.set(semester, { revision: meta?.catalogRevision ?? effectiveRev ?? 1, map });
    return map;
}
