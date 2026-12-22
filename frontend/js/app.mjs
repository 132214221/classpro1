import {
    createActionRunner,
    createNotice,
    startShell,
    updateAuthHeader,
} from './core/app-shell.mjs';
import { el, issueFormCsrfToken, loadSpreadsheet, openDialog, verifyFormCsrfToken } from './core/dom.mjs';
import { bindAdminShell } from './admin/admin-shell-view.mjs';
import {
    changeOwnPassword,
    getAccessToken,
    isSupabaseConfigured,
    signInWithAccountId,
    signOutUser,
    subscribeAuthChanges,
} from './services/auth-service.mjs';
import {
    clearCatalogCache,
    fetchCatalogOptions,
    fetchSemesterDetailsMap,
} from './services/catalog-service.mjs';
import {
    addFavorite,
    fetchFavorites,
    fetchMyProfile,
    removeFavorite,
} from './services/student-service.mjs';
import { bindCourseSearch } from './student/course-search-view.mjs';
import { bindCreditsView } from './student/credits-view.mjs';
import { bindFavoritesView } from './student/favorites-view.mjs';
import { bindScheduleView } from './student/schedule-view.mjs';

const DATA_FRESH_MS = 60_000;
const notice = createNotice();
let currentProfile = null;
let cachedOptions = null;
let favoritesList = [];
let favoriteCourseIds = new Set();
let favoritesLoaded = false;
let favoritesLoadedAt = 0;
let signingOut = false;

let shell;
let searchView;
let scheduleView;
let creditsView;
let favoritesView;
let adminShell;

async function handleUnauthorized() {
    if (!currentProfile) return;
    clearPrivateState();
    await shell.navigate('login', false);
    notice('登入憑證已過期，請重新登入。', true);
}

const run = createActionRunner(notice, handleUnauthorized);
const getSpreadsheet = () => loadSpreadsheet();

async function ensureOptions() {
    if (!isSupabaseConfigured() || !currentProfile) return cachedOptions;
    cachedOptions = await fetchCatalogOptions(undefined, {
        includeLatestBundle: currentProfile.role !== 'admin',
    }).catch(() => cachedOptions);
    if (currentProfile.role !== 'admin' && cachedOptions?.semesters?.[0]) {
        void fetchSemesterDetailsMap(cachedOptions.semesters[0], cachedOptions.catalogRevision).catch(() => undefined);
    }
    return cachedOptions;
}

scheduleView = bindScheduleView({
    getSemesters: () => cachedOptions?.semesters ?? [],
    onChanged: () => {
        searchView?.syncRowStates();
        creditsView?.syncPlan();
    },
    onOpenCourseDetail: course => searchView?.openDetail(course),
    run,
    notice,
    getSpreadsheet,
});

creditsView = bindCreditsView({
    getPlannedCourses: () => scheduleView.getTargetPlanCourses(),
});

favoritesView = bindFavoritesView({
    getFavorites: () => favoritesList,
    isPlannableSemester: semester => scheduleView.isPlannableSemester(semester),
    onOpenCourseDetail: course => searchView?.openDetail(course),
    onRemoveFavorite: async courseId => {
        const prevList = favoritesList;
        favoritesList = favoritesList.filter(item => item.course_id !== courseId);
        favoriteCourseIds = new Set(favoritesList.map(item => item.course_id));
        searchView?.syncRowStates(courseId);
        try {
            await removeFavorite(courseId);
        } catch (err) {
            favoritesList = prevList;
            favoriteCourseIds = new Set(prevList.map(item => item.course_id));
            searchView?.syncRowStates(courseId);
            throw err;
        }
    },
    onAddToPlan: async course => {
        await scheduleView.addCourse(course);
    },
    run,
    notice,
});

searchView = bindCourseSearch({
    canUseStudentFeatures: () => currentProfile?.role === 'student',
    isFavorited: courseId => favoriteCourseIds.has(courseId),
    toggleFavorite: async courseId => {
        if (currentProfile?.role !== 'student') return false;
        const wasFav = favoriteCourseIds.has(courseId);
        if (wasFav) {
            favoriteCourseIds.delete(courseId);
            favoritesList = favoritesList.filter(item => item.course_id !== courseId);
            favoritesView.render();
            try {
                await removeFavorite(courseId);
            } catch (err) {
                favoriteCourseIds.add(courseId);
                favoritesList = await fetchFavorites().catch(() => favoritesList);
                favoritesView.render();
                throw err;
            }
            return false;
        }
        favoriteCourseIds.add(courseId);
        try {
            await addFavorite(courseId);
            void fetchFavorites().then(list => {
                favoritesList = list;
                favoriteCourseIds = new Set(list.map(i => i.course_id));
                favoritesLoadedAt = Date.now();
                favoritesView.render();
            }).catch(() => undefined);
        } catch (err) {
            favoriteCourseIds.delete(courseId);
            throw err;
        }
        return true;
    },
    isCourseInTargetPlan: (semester, courseId) => scheduleView.isCourseInTargetPlan(semester, courseId),
    isCoursePassed: course => creditsView.isCoursePassed(course),
    hasPlanConflict: course => scheduleView.hasConflictWithCourse(course),
    isPlannableSemester: semester => currentProfile?.role === 'student' && scheduleView.isPlannableSemester(semester),
    getTargetPlans: semester => (currentProfile?.role === 'student'
        ? scheduleView.getTargetPlans(semester)
        : { plans: [], selectedId: '' }),
    onSelectTargetPlan: id => {
        if (currentProfile?.role !== 'student') return Promise.resolve();
        return scheduleView.select(id);
    },
    onAddToPlan: course => {
        if (currentProfile?.role !== 'student') return Promise.resolve();
        return scheduleView.addCourse(course);
    },
    run,
    notice,
    getSpreadsheet,
});

adminShell = bindAdminShell({
    getDepartments: () => cachedOptions?.departments ?? [],
    getSemesters: () => cachedOptions?.semesters ?? [],
    onCatalogChanged: () => {
        cachedOptions = null;
        clearCatalogCache();
        searchView.resetCache();
    },
    run,
    notice,
    getSpreadsheet,
});

function clearPrivateState() {
    currentProfile = null;
    cachedOptions = null;
    favoritesList = [];
    favoriteCourseIds = new Set();
    favoritesLoaded = false;
    favoritesLoadedAt = 0;
    clearCatalogCache();
    searchView.resetCache();
    scheduleView.clearState();
    creditsView.clearState();
    favoritesView.render({ force: true });
    adminShell.clearAdminWorkspace();
    updateAuthHeader({ profile: null, onLogout: handleLogout });
}

function prefetchUserWorkspace(profile) {
    void ensureOptions();
    if (profile.role !== 'admin') {
        void Promise.all([
            fetchFavorites().then(favs => {
                favoritesList = favs;
                favoriteCourseIds = new Set(favs.map(i => i.course_id));
                favoritesLoaded = true;
                favoritesLoadedAt = Date.now();
                favoritesView.render();
                searchView.syncRowStates();
            }).catch(() => undefined),
            scheduleView.reload().catch(() => undefined),
            creditsView.reload().then(() => {
                searchView.syncRowStates();
            }).catch(() => undefined),
        ]);
    }
}

function openPasswordModal() {
    const form = el('password-form');
    if (!form) return;
    form.reset();
    issueFormCsrfToken(form);
    el('password-form-error').hidden = true;
    openDialog('password-dialog');
    form.elements.current_password?.focus();
}

function bindPasswordDialog() {
    const form = el('password-form');
    if (!form) return;
    issueFormCsrfToken(form);
    form.addEventListener('submit', event => {
        event.preventDefault();
        void (async () => {
            const errBox = el('password-form-error');
            const btn = el('password-save-btn');
            errBox.hidden = true;
            try {
                verifyFormCsrfToken(form);
                const cur = form.elements.current_password.value;
                const next = form.elements.new_password.value;
                const confirm = form.elements.confirm_password.value;
                if (next !== confirm) {
                    throw new Error('兩次輸入的新密碼不一致。');
                }
                if (btn) {
                    btn.disabled = true;
                    btn.textContent = '更新中…';
                }
                await changeOwnPassword({
                    accountId: currentProfile?.account_id,
                    currentPassword: cur,
                    newPassword: next,
                });
                el('password-dialog').close();
                form.reset();
                issueFormCsrfToken(form);
                notice('密碼已更新，下次登入請使用新密碼。');
            } catch (error) {
                errBox.textContent = error.message || '密碼修改失敗。';
                errBox.hidden = false;
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = '儲存新密碼';
                }
            }
        })();
    });
}

async function hydrateUserSession(knownProfile = null) {
    if (!isSupabaseConfigured()) {
        clearPrivateState();
        return null;
    }
    if (knownProfile) {
        currentProfile = knownProfile;
    } else {
        const token = await getAccessToken();
        if (!token) {
            clearPrivateState();
            return null;
        }
        try {
            currentProfile = await fetchMyProfile();
        } catch {
            clearPrivateState();
            return null;
        }
    }
    updateAuthHeader({ profile: currentProfile, onLogout: handleLogout, onChangePassword: openPasswordModal });
    prefetchUserWorkspace(currentProfile);
    return currentProfile;
}

async function handleLogout() {
    signingOut = true;
    clearPrivateState();
    await shell.navigate('login', true);
    notice('已登出系統。');
    try {
        await signOutUser();
    } finally {
        signingOut = false;
    }
}

function bindInlineLoginForm() {
    const form = el('inline-login-form');
    if (!form) return;
    issueFormCsrfToken(form, { rotate: true });

    form.addEventListener('submit', event => {
        event.preventDefault();
        void run(async () => {
            verifyFormCsrfToken(form);
            const btn = form.querySelector('button[type="submit"]');
            if (btn) {
                btn.disabled = true;
                btn.textContent = '登入中…';
            }
            try {
                const loginRes = await signInWithAccountId({
                    identifier: form.elements.identifier.value,
                    password: form.elements.password.value,
                });
                const prof = await hydrateUserSession(loginRes.userProfile ?? null);
                form.reset();
                issueFormCsrfToken(form, { rotate: true });
                await shell.navigate(prof?.role === 'admin' ? 'admin' : 'student', true);
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = '登入';
                }
            }
        });
    });
}

async function onRoute(route) {
    const configNotice = el('config-warning');
    if (configNotice) configNotice.hidden = isSupabaseConfigured();

    if (!isSupabaseConfigured()) return;

    if (!currentProfile || route === 'login') {
        return;
    }

    const now = Date.now();
    if (route === 'student') {
        await searchView.init();
        cachedOptions = searchView.getOptions() ?? cachedOptions;
    } else if (route === 'schedule') {
        if (currentProfile.role !== 'student') return;
        await ensureOptions();
        if (scheduleView.hasLoaded()) {
            scheduleView.render();
            if ((now - scheduleView.getLastLoadedAt()) > DATA_FRESH_MS) {
                void scheduleView.reload().catch(() => undefined);
            }
        } else {
            await scheduleView.reload();
        }
    } else if (route === 'favorites') {
        if (currentProfile.role !== 'student') return;
        if (favoritesLoaded) {
            favoritesView.render();
            if ((now - favoritesLoadedAt) > DATA_FRESH_MS) {
                void fetchFavorites().then(favs => {
                    favoritesList = favs;
                    favoriteCourseIds = new Set(favs.map(i => i.course_id));
                    favoritesLoadedAt = Date.now();
                    favoritesView.render();
                }).catch(() => undefined);
            }
        } else {
            favoritesList = await fetchFavorites();
            favoriteCourseIds = new Set(favoritesList.map(item => item.course_id));
            favoritesLoaded = true;
            favoritesLoadedAt = Date.now();
            favoritesView.render();
        }
    } else if (route === 'credits') {
        if (currentProfile.role !== 'student') return;
        if (creditsView.hasData()) {
            creditsView.render();
            if ((now - creditsView.getLastLoadedAt()) > DATA_FRESH_MS) {
                void creditsView.reload().catch(() => undefined);
            }
        } else {
            await creditsView.reload();
        }
    } else if (route === 'admin') {
        if (currentProfile.role !== 'admin') {
            el('admin-forbidden').hidden = false;
            adminShell.clearAdminWorkspace();
            notice('權限不足。', true);
            return;
        }
        el('admin-forbidden').hidden = true;
        await ensureOptions();
        await adminShell.openAdminWorkspace();
    }
}

shell = startShell({
    getSessionState: () => ({ profile: currentProfile }),
    onRoute,
    notice,
});

async function boot() {
    bindInlineLoginForm();
    bindPasswordDialog();
    await hydrateUserSession();
    subscribeAuthChanges(event => {
        if (event === 'SIGNED_OUT' && !signingOut) {
            clearPrivateState();
            void shell.refreshRoute(false);
        }
    });
    await shell.refreshRoute(false);
}

void boot();
