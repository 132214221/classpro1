import { el } from '../core/dom.mjs';
import { bindAdminAcademicView } from './admin-academic-view.mjs';
import { bindAdminCoursesView } from './admin-courses-view.mjs';

const PANELS = {
    courses: 'catalog-management',
    import: 'admin-import-panel',
    students: 'admin-students-panel',
    requirements: 'admin-requirements-panel',
    users: 'admin-users-panel',
};

export function bindAdminShell({ getDepartments, getSemesters, onCatalogChanged, run, notice, getSpreadsheet }) {
    const coursesView = bindAdminCoursesView({
        getDepartments,
        getSemesters,
        onCatalogChanged: () => {
            onCatalogChanged?.();
        },
        run,
        notice,
        getSpreadsheet,
    });
    const academicView = bindAdminAcademicView({ getDepartments, run, notice });
    let activeTab = 'courses';

    async function switchTab(tab, options = {}) {
        activeTab = Object.hasOwn(PANELS, tab) ? tab : 'courses';
        for (const [name, panelId] of Object.entries(PANELS)) {
            const panel = el(panelId);
            if (panel) panel.hidden = name !== activeTab;
        }
        document.querySelectorAll('[data-admin-tab]').forEach(btn => {
            btn.setAttribute('aria-selected', String(btn.dataset.adminTab === activeTab));
        });

        if (activeTab === 'courses') await coursesView.reloadCourses(options);
        else if (activeTab === 'students') await academicView.reloadStudents(options);
        else if (activeTab === 'requirements') {
            academicView.initDepartmentFilter();
            await academicView.reloadRequirements(options);
        } else if (activeTab === 'users') await academicView.reloadUsersAndAudit(options);
    }

    el('admin-tabs')?.addEventListener('click', event => {
        const btn = event.target.closest('[data-admin-tab]');
        if (btn) void run(() => switchTab(btn.dataset.adminTab));
    });

    async function openAdminWorkspace() {
        el('catalog-loading').hidden = true;
        el('admin-workspace').hidden = false;
        await switchTab(activeTab);
    }

    function clearAdminWorkspace() {
        coursesView.resetCache?.();
        academicView.resetCache?.();
        el('admin-workspace').hidden = true;
        el('catalog-loading').hidden = false;
    }

    return { openAdminWorkspace, clearAdminWorkspace };
}
