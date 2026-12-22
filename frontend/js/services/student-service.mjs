import { apiRequest } from './api-client.mjs';

export async function fetchMyProfile() {
    const { data } = await apiRequest('/graduation-progress/me', { requireAuth: true });
    return data;
}

export async function fetchFavorites() {
    const { data } = await apiRequest('/favorites', { requireAuth: true });
    return data;
}

export async function addFavorite(courseId) {
    const { data } = await apiRequest(`/favorites/${encodeURIComponent(courseId)}`, {
        method: 'PUT',
        requireAuth: true,
    });
    return data;
}

export async function removeFavorite(courseId) {
    const { data } = await apiRequest(`/favorites/${encodeURIComponent(courseId)}`, {
        method: 'DELETE',
        requireAuth: true,
    });
    return data;
}

export async function fetchTimetables({ includeFirstDetail = false } = {}) {
    const qs = includeFirstDetail ? '?includeFirstDetail=1' : '';
    const { data, meta } = await apiRequest(`/timetables${qs}`, { requireAuth: true });
    if (includeFirstDetail) {
        return { plans: data ?? [], firstDetail: meta?.firstDetail ?? null };
    }
    return data;
}

export async function fetchTimetableDetail(id) {
    const { data } = await apiRequest(`/timetables/${encodeURIComponent(id)}`, { requireAuth: true });
    return data;
}

export async function createTimetable(payload) {
    const { data } = await apiRequest('/timetables', {
        method: 'POST',
        requireAuth: true,
        body: payload,
    });
    return data;
}

export async function renameTimetable(id, name, version) {
    const { data } = await apiRequest(`/timetables/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        requireAuth: true,
        body: { name, version },
    });
    return data;
}

export async function deleteTimetable(id) {
    const { data } = await apiRequest(`/timetables/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        requireAuth: true,
    });
    return data;
}

export async function addCourseToTimetable(timetableId, courseId) {
    const { data } = await apiRequest(
        `/timetables/${encodeURIComponent(timetableId)}/courses/${encodeURIComponent(courseId)}`,
        { method: 'PUT', requireAuth: true },
    );
    return data;
}

export async function removeCourseFromTimetable(timetableId, courseId) {
    const { data } = await apiRequest(
        `/timetables/${encodeURIComponent(timetableId)}/courses/${encodeURIComponent(courseId)}`,
        { method: 'DELETE', requireAuth: true },
    );
    return data;
}

export async function fetchGraduationProgress() {
    const { data } = await apiRequest('/graduation-progress', { requireAuth: true });
    return data;
}
