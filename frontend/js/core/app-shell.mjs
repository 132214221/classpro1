import { el, node } from './dom.mjs';

const STUDENT_ROUTES = new Set(['student', 'schedule', 'favorites', 'credits']);
const ADMIN_ROUTES = new Set(['admin', 'student']);
const SCREENS = Object.freeze({
    login: 'login-page',
    student: 'search-page',
    schedule: 'schedule-page',
    favorites: 'favorites-page',
    credits: 'credits-page',
    admin: 'admin-page',
});

export function createNotice() {
    let timer;
    return (message, error = false) => {
        const rail = el('operation-error');
        const toast = el('toast');
        clearTimeout(timer);
        if (toast) toast.hidden = true;
        if (rail) rail.hidden = true;
        if (error && rail) {
            rail.textContent = message;
            rail.hidden = false;
            rail.focus();
            return;
        }
        if (toast) {
            toast.textContent = message;
            toast.hidden = false;
            timer = setTimeout(() => { toast.hidden = true; }, 2800);
        }
    };
}

export function createActionRunner(notice, onUnauthorized = null) {
    return async task => {
        try {
            await task();
        } catch (error) {
            if (error?.status === 401 && onUnauthorized) {
                await onUnauthorized(error);
                return;
            }
            notice(error?.message || '操作失敗，請稍後再試。', true);
        }
    };
}

export function currentRoute(isLoggedIn = false, role = 'student') {
    const raw = location.hash.slice(1).split('?')[0];
    if (!isLoggedIn) return 'login';
    if (role === 'admin') {
        return ADMIN_ROUTES.has(raw) ? raw : 'admin';
    }
    if (Object.hasOwn(SCREENS, raw) && raw !== 'login') return raw;
    return 'student';
}

export function updateAuthHeader({ profile, onLogout, onChangePassword }) {
    const box = el('auth-bar');
    if (!box) return;
    if (!profile) {
        box.replaceChildren();
        return;
    }

    const roleLabel = profile.role === 'admin' ? '管理員' : '學生';
    const roleClass = profile.role === 'admin' ? 'role-tag admin' : 'role-tag';
    const idLabel = profile.account_id
        ? `${profile.full_name || ''}（${profile.account_id}）`
        : (profile.full_name || profile.email);
    const items = [
        node('span', { className: 'auth-user-badge' },
            node('span', { className: roleClass, text: roleLabel }),
            node('span', { text: idLabel }),
        ),
    ];
    if (onChangePassword) {
        items.push(node('button', {
            className: 'nav-button',
            attrs: { type: 'button', id: 'change-password-button' },
            text: '改密碼',
            on: { click: onChangePassword },
        }));
    }
    items.push(node('button', {
        className: 'nav-button',
        attrs: { type: 'button', id: 'logout-button' },
        text: '登出',
        on: { click: onLogout },
    }));
    box.replaceChildren(...items);
}

export function startShell({ getSessionState, onRoute, notice }) {
    let activeRun = null;

    async function show(focus) {
        const { profile } = getSessionState();
        const route = currentRoute(Boolean(profile), profile?.role);
        for (const [name, id] of Object.entries(SCREENS)) {
            const section = el(id);
            if (section) section.hidden = route !== name;
        }

        const studentNav = el('student-nav');
        if (studentNav) studentNav.hidden = !profile || profile.role === 'admin' || !STUDENT_ROUTES.has(route);
        const adminNav = el('admin-nav');
        if (adminNav) adminNav.hidden = !profile || profile.role !== 'admin';
        const errorRail = el('operation-error');
        if (errorRail) errorRail.hidden = true;

        for (const link of document.querySelectorAll('#student-nav a, #admin-nav a')) {
            const active = link.hash === `#${route}`;
            link.classList.toggle('active', active);
            if (active) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        }
        if (focus) {
            el(SCREENS[route])?.querySelector('h1')?.focus();
        }
        const task = (async () => {
            try {
                await onRoute(route);
            } catch (error) {
                notice(error?.message || '載入頁面失敗', true);
            }
        })();
        activeRun = task;
        await task;
        if (activeRun === task) activeRun = null;
    }

    async function navigate(route, focus = true) {
        const target = `#${route}`;
        if (location.hash !== target) {
            location.hash = target;
            return;
        }
        await show(focus);
    }

    window.addEventListener('hashchange', () => {
        if (location.hash === '#main') return;
        void show(true);
    });
    document.addEventListener('click', event => {
        const close = event.target.closest('[data-close-dialog]');
        if (close) close.closest('dialog')?.close();
    });

    return {
        refreshRoute: (focus = false) => show(focus),
        navigate,
    };
}
