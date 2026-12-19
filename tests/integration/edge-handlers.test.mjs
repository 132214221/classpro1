import assert from 'node:assert/strict';
import test from 'node:test';
import { createAdminHandler } from '../../backend/supabase/functions/admin/index.ts';
import { createAuthLoginHandler } from '../../backend/supabase/functions/auth-login/index.ts';
import { createCompletedCoursesHandler } from '../../backend/supabase/functions/completed-courses/index.ts';
import { createCoursesHandler } from '../../backend/supabase/functions/courses/index.ts';
import { createFavoritesHandler } from '../../backend/supabase/functions/favorites/index.ts';
import { createGraduationProgressHandler } from '../../backend/supabase/functions/graduation-progress/index.ts';
import { createTimetablesHandler } from '../../backend/supabase/functions/timetables/index.ts';

const STUDENT_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const DEPT_ID = '33333333-3333-4333-8333-333333333333';
const COURSE_ID = '44444444-4444-4444-8444-444444444444';

const PROFILES = {
    'token-student': {
        id: STUDENT_ID, account_id: '132214202', email: '132214202@example.edu.tw', full_name: '測試學生',
        role: 'student', department_id: DEPT_ID, admission_year: 113, is_active: true, version: 1,
    },
    'token-admin': {
        id: ADMIN_ID, account_id: '123456789', email: '123456789@example.edu.tw', full_name: '測試管理員',
        role: 'admin', department_id: null, admission_year: null, is_active: true, version: 1,
    },
    'token-disabled': {
        id: '66666666-6666-4666-8666-666666666666', account_id: '999999999', email: 'off@example.edu.tw', full_name: '停用帳號',
        role: 'student', department_id: null, admission_year: null, is_active: false, version: 1,
    },
};

const deniedLogs = [];
const authCtx = {
    async getUserFromToken(token) {
        const p = PROFILES[token];
        return p ? { id: p.id, email: p.email } : null;
    },
    async getProfileById(userId) {
        return Object.values(PROFILES).find(p => p.id === userId) ?? null;
    },
    async writeAuditDenied(actorId, action, target, requestId, reason) {
        deniedLogs.push({ actorId, action, target, requestId, reason });
    },
};

const req = (url, { method = 'GET', token, origin = 'https://132214221.github.io', body } = {}) => new Request(url, {
    method,
    headers: {
        Origin: origin,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
});

test('正式登入系統：未登入拒絕存取課程查詢、CORS 白名單、大 Payload 與未知欄位檢查', async () => {
    const coursesHandler = createCoursesHandler({
        getCatalogRevision: async () => 1,
        getDepartments: async () => [{ id: DEPT_ID, department_code: '22140', department_name: '資管系' }],
        getPublishedCourses: async () => [],
        getCourseByIdOrKey: async () => null,
    }, authCtx);

    const unauthCourse = await coursesHandler(req('https://api.test/courses/options'));
    assert.equal(unauthCourse.status, 401);

    const badOrigin = await coursesHandler(req('https://api.test/courses/options', { token: 'token-student', origin: 'https://evil.example' }));
    assert.equal(badOrigin.status, 403);

    const okOptions = await coursesHandler(req('https://api.test/courses/options', { token: 'token-student' }));
    assert.equal(okOptions.status, 200);
    assert.equal(okOptions.headers.get('Access-Control-Allow-Origin'), 'https://132214221.github.io');

    const timetablesHandler = createTimetablesHandler({
        listTimetables: async () => [],
        getTimetableDetail: async () => null,
        createTimetable: async () => ({}),
        renameTimetable: async () => ({}),
        deleteTimetable: async () => true,
        addCourse: async () => ({}),
        removeCourse: async () => true,
    }, authCtx);

    const unauth = await timetablesHandler(req('https://api.test/timetables'));
    assert.equal(unauth.status, 401);

    const disabledRes = await timetablesHandler(req('https://api.test/timetables', { token: 'token-disabled' }));
    assert.equal(disabledRes.status, 403);

    const oversized = await timetablesHandler(req('https://api.test/timetables', {
        method: 'POST', token: 'token-student', body: 'x'.repeat(70_000),
    }));
    assert.equal(oversized.status, 413);

    const unknownKey = await timetablesHandler(req('https://api.test/timetables', {
        method: 'POST', token: 'token-student', body: { name: '課表', semester: '1151', user_id: ADMIN_ID },
    }));
    assert.equal(unknownKey.status, 400);
});

test('學生無法修改正式修課紀錄或 profiles.role，且已刪除學生申報端點', async () => {
    const completedHandler = createCompletedCoursesHandler({
        listOfficialCompletedCourses: async () => [],
    }, authCtx);

    const directPost = await completedHandler(req('https://api.test/completed-courses', {
        method: 'POST', token: 'token-student', body: { course_name: '竄改課程' },
    }));
    assert.equal(directPost.status, 403);

    const removedSub = await completedHandler(req('https://api.test/completed-courses/submissions', {
        method: 'POST', token: 'token-student', body: {},
    }));
    assert.equal(removedSub.status, 404);

    const gradHandler = createGraduationProgressHandler({
        getDepartmentById: async () => ({ id: DEPT_ID, department_code: '22140', department_name: '資管系' }),
        getActiveRequirement: async () => ({
            id: 'req1', department_id: DEPT_ID, admission_year: 113,
            required_total: 128, required_mandatory: 78, required_elective: 50,
        }),
        getActiveCompletedCourses: async () => [],
        updateProfileFullName: async (uid, fullName) => ({ ...PROFILES['token-student'], id: uid, full_name: fullName }),
    }, authCtx);

    const roleTamper = await gradHandler(req('https://api.test/graduation-progress/me', {
        method: 'PATCH', token: 'token-student', body: { role: 'admin' },
    }));
    assert.equal(roleTamper.status, 403);

    const gradRes = await gradHandler(req('https://api.test/graduation-progress', { token: 'token-student' }));
    assert.equal(gradRes.status, 200);
    const gradBody = await gradRes.json();
    assert.equal(gradBody.data.summary.required_total, 128);
    assert.equal(gradBody.data.isOfficialAudit, false);
});

test('管理員 API 阻擋學生、支援配發學生帳號且不可修改 role', async () => {
    const createdStudents = [];
    const adminHandler = createAdminHandler({
        listCourses: async () => ({ items: [], total: 0 }),
        upsertCourse: async () => ({ id: COURSE_ID }),
        setCourseArchived: async () => ({ is_archived: true }),
        exportSafeCatalog: async () => ({ version: 1, courses: [] }),
        createImportPreview: async () => ({}),
        getImportPreview: async () => null,
        commitImportPreview: async () => ({}),
        listUsers: async () => ({ items: [], total: 0 }),
        createStudentAccount: async (adminId, input) => {
            createdStudents.push({ adminId, ...input });
            return { id: 'new-stu-id', account_id: input.account_id, role: 'student' };
        },
        updateStudentProfile: async () => ({ id: STUDENT_ID }),
        listStudentCompletedCourses: async () => [],
        upsertCompletedCourse: async () => ({ id: 'rec-1' }),
        voidCompletedCourse: async () => ({ id: 'rec-1' }),
        listGraduationRequirements: async () => [],
        upsertGraduationRequirement: async () => ({ id: 'req-1' }),
        listAuditLogs: async () => ({ items: [], total: 0 }),
    }, authCtx);

    const studentBlocked = await adminHandler(req('https://api.test/admin/courses', { token: 'token-student' }));
    assert.equal(studentBlocked.status, 403);
    assert.equal(deniedLogs.length > 0, true);

    const createStuOk = await adminHandler(req('https://api.test/admin/students', {
        method: 'POST',
        token: 'token-admin',
        body: { account_id: '113214099', full_name: '新生甲', password: 'StrongInitPassword123', department_code: '22140', admission_year: 113 },
    }));
    assert.equal(createStuOk.status, 201);
    assert.equal(createdStudents[0].account_id, '113214099');

    const adminRoleEdit = await adminHandler(req(`https://api.test/admin/students/${STUDENT_ID}`, {
        method: 'PATCH', token: 'token-admin', body: { role: 'admin' },
    }));
    assert.equal(adminRoleEdit.status, 403);

    const favHandler = createFavoritesHandler({
        listFavorites: async () => [],
        addFavorite: async () => ({ course_id: COURSE_ID }),
        removeFavorite: async () => ({ removed: true }),
    }, authCtx);
    const putFav = await favHandler(req(`https://api.test/favorites/${COURSE_ID}`, { method: 'PUT', token: 'token-student' }));
    assert.equal(putFav.status, 200);
});

test('auth-login 僅支援學號與管理員帳號登入，不支援 Email 並防列舉', async () => {
    const loginHandler = createAuthLoginHandler({
        async loginWithIdentifier(identifier, password) {
            if (identifier.includes('@')) return null;
            if (identifier === '132214202' && password === 'ValidPass123') {
                return {
                    session: { access_token: 'jwt-a', refresh_token: 'ref-a', expires_in: 3600, token_type: 'bearer' },
                    user: { id: STUDENT_ID, account_id: '132214202', email: '132214202@example.edu.tw', full_name: '示範學生', role: 'student' },
                };
            }
            return null;
        },
    });

    const okRes = await loginHandler(req('https://api.test/auth-login', {
        method: 'POST', body: { identifier: '132214202', password: 'ValidPass123' },
    }));
    assert.equal(okRes.status, 200);

    const emailRejected = await loginHandler(req('https://api.test/auth-login', {
        method: 'POST', body: { identifier: '132214202@example.edu.tw', password: 'ValidPass123' },
    }));
    assert.equal(emailRejected.status, 401);

    const badPass = await loginHandler(req('https://api.test/auth-login', {
        method: 'POST', body: { identifier: '132214202', password: 'WrongPassword' },
    }));
    assert.equal(badPass.status, 401);
});
