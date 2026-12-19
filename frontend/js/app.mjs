import {
    createActionRunner,
    createNotice,
    startShell,
    updateAuthHeader,
} from './core/app-shell.mjs';
import { el } from './core/dom.mjs';
import { bindAdminShell } from './admin/admin-shell-view.mjs';
import {
    getAccessToken,
    isSupabaseConfigured,
    signInWithAccountId,
    signOutUser,
    subscribeAuthChanges,
} from './services/auth-service.mjs';
import {
    clearCatalogCache,
    fetchCatalogOptions,
    fetchSemesterBundle,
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

const notice = createNotice();
const run = createActionRunner(notice);

const getSpreadsheet = () => {
    if (!globalThis.XLSX) throw new Error('試算表元件未載入，請重新整理網頁。');
    return globalThis.XLSX;
};

let currentProfile = null;
let cachedOptions = null;
let favoritesList = [];
let favoriteCourseIds = new Set();
let favoritesLoaded = false;
let signingOut = false;

async function ensureOptions() {
    if (!cachedOptions && isSupabaseConfigured() && currentProfile) {
        cachedOptions = await fetchCatalogOptions().catch(() => null);
        const latestSem = cachedOptions?.semesters?.[0];
        if (latestSem) {
            void fetchSemesterBundle(latestSem, cachedOptions.catalogRevision).catch(() => undefined);
        }
    }
    return cachedOptions;
}

const creditsView = bindCreditsView();

let searchView;
const scheduleView = bindScheduleView({
    getSemesters: () => cachedOptions?.semesters ?? [],
    onChanged: () => searchView?.render(),
    run,
    notice,
    getSpreadsheet,
});

const favoritesView = bindFavoritesView({
    getFavorites: () => favoritesList,
    onRemoveFavorite: async courseId => {
        // 即時從畫面移除後同步後端
        const prevList = favoritesList;
        favoritesList = favoritesList.filter(item => item.course_id !== courseId);
        favoriteCourseIds = new Set(favoritesList.map(item => item.course_id));
        searchView?.render();
        try {
            await removeFavorite(courseId);
        } catch (err) {
            favoritesList = prevList;
            favoriteCourseIds = new Set(prevList.map(item => item.course_id));
            searchView?.render();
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
    isFavorited: courseId => favoriteCourseIds.has(courseId),
    toggleFavorite: async courseId => {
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
                favoritesView.render();
            }).catch(() => undefined);
        } catch (err) {
            favoriteCourseIds.delete(courseId);
            throw err;
        }
        return true;
    },
    isCourseInTargetPlan: (semester, courseId) => scheduleView.isCourseInTargetPlan(semester, courseId),
    getTargetPlans: semester => scheduleView.getTargetPlans(semester),
    onSelectTargetPlan: id => scheduleView.select(id),
    onAddToPlan: course => scheduleView.addCourse(course),
    run,
    notice,
    getSpreadsheet,
});

const adminShell = bindAdminShell({
    getDepartments: () => cachedOptions?.departments ?? [],
    getSemesters: () => cachedOptions?.semesters ?? [],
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
    clearCatalogCache();
    searchView.resetCache();
    scheduleView.clearState();
    creditsView.clearState();
    favoritesView.render();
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
                favoritesView.render();
                searchView.render();
            }).catch(() => undefined),
            scheduleView.reload().catch(() => undefined),
            creditsView.reload().catch(() => undefined),
        ]);
    }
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
    updateAuthHeader({ profile: currentProfile, onLogout: handleLogout });
    prefetchUserWorkspace(currentProfile);
    return currentProfile;
}

async function handleLogout() {
    signingOut = true;
    clearPrivateState();
    location.hash = '#login';
    await shell.refreshRoute(true);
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
    const tokenInput = form.elements.csrf_token;
    if (tokenInput) {
        const nonce = crypto.randomUUID();
        sessionStorage.setItem('classpro:auth:nonce', nonce);
        tokenInput.value = nonce;
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        void run(async () => {
            const expected = sessionStorage.getItem('classpro:auth:nonce');
            if (tokenInput && (!expected || tokenInput.value !== expected)) {
                throw new Error('表單驗證逾時，請重新整理頁面。');
            }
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
                if (tokenInput) {
                    const nextNonce = crypto.randomUUID();
                    sessionStorage.setItem('classpro:auth:nonce', nextNonce);
                    tokenInput.value = nextNonce;
                }
                location.hash = prof?.role === 'admin' ? '#admin' : '#student';
                await shell.refreshRoute(true);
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

    if (route === 'student') {
        await searchView.init();
        cachedOptions = searchView.getOptions() ?? cachedOptions;
    } else if (route === 'schedule') {
        await ensureOptions();
        if (scheduleView.hasLoaded()) {
            scheduleView.render();
            void scheduleView.reload().catch(() => undefined);
        } else {
            await scheduleView.reload();
        }
    } else if (route === 'favorites') {
        if (favoritesLoaded) {
            favoritesView.render();
            void fetchFavorites().then(favs => {
                favoritesList = favs;
                favoriteCourseIds = new Set(favs.map(i => i.course_id));
                favoritesView.render();
            }).catch(() => undefined);
        } else {
            favoritesList = await fetchFavorites();
            favoriteCourseIds = new Set(favoritesList.map(item => item.course_id));
            favoritesLoaded = true;
            favoritesView.render();
        }
    } else if (route === 'credits') {
        if (creditsView.hasData()) {
            creditsView.render();
            void creditsView.reload().catch(() => undefined);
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

const shell = startShell({
    getSessionState: () => ({ profile: currentProfile }),
    onRoute,
    notice,
});

async function boot() {
    bindInlineLoginForm();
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
