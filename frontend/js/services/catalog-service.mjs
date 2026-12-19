import { apiRequest } from './api-client.mjs';

const OPTIONS_CACHE_KEY = 'classpro:catalog:options:v2';
const BUNDLE_CACHE_PREFIX = 'classpro:catalog:bundle:v2:';
let memOptions = null;
const memSemesterBundles = new Map();

function readBundleStorage(semester, revision) {
    try {
        const raw = sessionStorage.getItem(`${BUNDLE_CACHE_PREFIX}${semester}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.courses)) return null;
        if (revision && parsed.revision !== revision) return null;
        return parsed;
    } catch {
        return null;
    }
}

function writeBundleStorage(semester, revision, courses) {
    try {
        sessionStorage.setItem(`${BUNDLE_CACHE_PREFIX}${semester}`, JSON.stringify({ revision, courses }));
    } catch {
        // ignore storage quota limit on large semesters
    }
}

function buildSearchParams(filters = {}) {
    const params = new URLSearchParams();
    if (filters.semester) params.set('semester', filters.semester);
    if (filters.q) params.set('q', filters.q);
    if (filters.departmentCode) params.set('departmentCode', filters.departmentCode);
    if (filters.departmentName) params.set('departmentName', filters.departmentName);
    if (filters.classGroup) params.set('classGroup', filters.classGroup);
    if (filters.room) params.set('room', filters.room);
    if (filters.code) params.set('code', filters.code);
    if (filters.category) params.set('category', filters.category);
    if (filters.sort) params.set('sort', filters.sort);
    if (filters.page) params.set('page', String(filters.page));
    if (filters.pageSize) params.set('pageSize', String(filters.pageSize));
    for (const val of filters.types ?? []) params.append('types', val);
    for (const val of filters.grades ?? []) params.append('grades', val);
    for (const val of filters.weekdays ?? []) params.append('weekdays', String(val));
    for (const val of filters.periods ?? []) params.append('periods', String(val));
    return params.toString();
}

export function clearCatalogCache() {
    memOptions = null;
    memSemesterBundles.clear();
    try {
        sessionStorage.removeItem(OPTIONS_CACHE_KEY);
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
            const k = sessionStorage.key(i);
            if (k && k.startsWith(BUNDLE_CACHE_PREFIX)) sessionStorage.removeItem(k);
        }
    } catch {
        // ignore storage errors
    }
}

export function getCachedCatalogOptions() {
    if (memOptions) return memOptions;
    try {
        const raw = sessionStorage.getItem(OPTIONS_CACHE_KEY);
        if (raw) {
            memOptions = JSON.parse(raw);
            return memOptions;
        }
    } catch {
        // ignore
    }
    return null;
}

export async function fetchCatalogOptions(signal, { force = false } = {}) {
    if (!force) {
        const cached = getCachedCatalogOptions();
        if (cached) return cached;
    }
    const { data } = await apiRequest('/courses/options', { requireAuth: true, signal });
    memOptions = data;
    try {
        sessionStorage.setItem(OPTIONS_CACHE_KEY, JSON.stringify(data));
    } catch {
        // ignore quota errors
    }
    return data;
}

export async function fetchSemesterBundle(semester, catalogRevision, signal) {
    const cached = getCachedSemesterBundle(semester, catalogRevision);
    if (cached) return cached;
    const { data, meta } = await apiRequest(`/courses/bundle?semester=${encodeURIComponent(semester)}`, {
        requireAuth: true,
        signal,
    });
    const rev = meta?.catalogRevision ?? catalogRevision ?? 1;
    const courses = data ?? [];
    memSemesterBundles.set(semester, { revision: rev, courses });
    writeBundleStorage(semester, rev, courses);
    return courses;
}

export function getCachedSemesterBundle(semester, catalogRevision = null) {
    const mem = memSemesterBundles.get(semester);
    if (mem && (!catalogRevision || mem.revision === catalogRevision)) {
        return mem.courses;
    }
    const stored = readBundleStorage(semester, catalogRevision);
    if (stored) {
        memSemesterBundles.set(semester, stored);
        return stored.courses;
    }
    return null;
}

export async function searchCoursesApi(filters, signal) {
    const qs = buildSearchParams(filters);
    return apiRequest(`/courses${qs ? `?${qs}` : ''}`, { requireAuth: true, signal });
}

export async function fetchCourseDetail(courseId) {
    const { data } = await apiRequest(`/courses/${encodeURIComponent(courseId)}`, { requireAuth: true });
    return data;
}

export async function exportCoursesApi(filters) {
    const qs = buildSearchParams(filters);
    return apiRequest(`/courses/export${qs ? `?${qs}` : ''}`, { requireAuth: true });
}
