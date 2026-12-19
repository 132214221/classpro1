import { normalizeText } from '../core/course-schema.mjs';
import { DAYS, downloadFile, el, formatNumber, iconSvg, meetingText, node, openDialog, optionEl, termLabel } from '../core/dom.mjs';
import { createCatalogXls } from '../core/xls-export.mjs';
import { fetchCatalogOptions, fetchCourseDetail, fetchSemesterBundle, getCachedSemesterBundle } from '../services/catalog-service.mjs';

const PAGE_SIZE = 20;
const GROUPS = ['semesters', 'departments', 'types', 'grades', 'days', 'periods', 'categories'];
const TEXTS = { q: '科目', classGroup: '班組', room: '教室', code: '編號' };
const GROUP_LABELS = { departments: '系所', grades: '年級', days: '星期', periods: '節次' };
const COLLATOR = new Intl.Collator('zh-TW', { numeric: true });

function readForm(form) {
    const values = new FormData(form);
    return {
        ...Object.fromEntries(GROUPS.map(key => [key, values.getAll(key).map(String).filter(Boolean)])),
        ...Object.fromEntries(Object.keys(TEXTS).map(key => [key, String(values.get(key) ?? '').trim()])),
        sort: String(values.get('sort') ?? 'default'),
    };
}

function restoreForm(form, filters) {
    for (const input of form.elements) {
        if (!input.name) continue;
        const value = filters[input.name];
        if (input.type === 'checkbox') {
            input.checked = Boolean(Array.isArray(value) && value.includes(input.value));
        } else {
            input.value = Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
        }
    }
}

function filterCoursesLocally(courses, f) {
    const deptCode = f.departments[0] ?? '';
    const typeSet = new Set(f.types.map(normalizeText));
    const gradeSet = new Set(f.grades.map(normalizeText));
    const category = normalizeText(f.categories[0] ?? '');
    const daySet = new Set(f.days.map(Number));
    const periodSet = new Set(f.periods.map(Number));
    const roomQ = normalizeText(f.room);
    const nameQ = normalizeText(f.q);
    const codeQ = normalizeText(f.code);
    const groupQ = normalizeText(f.classGroup);

    const matched = courses.filter(c => {
        if (c.is_archived) return false;
        if (deptCode && c.department_code !== deptCode) return false;
        if (typeSet.size && !typeSet.has(normalizeText(c.course_type_code))) return false;
        if (gradeSet.size && !gradeSet.has(normalizeText(c.grade))) return false;
        if (category && normalizeText(c.course_type) !== category) return false;
        if (groupQ && !normalizeText(c.class_group).includes(groupQ)) return false;
        if (nameQ && !normalizeText(c.course_name).includes(nameQ) && !normalizeText(c.english_name).includes(nameQ)) {
            return false;
        }
        if (codeQ && !normalizeText(c.course_code).includes(codeQ) && !normalizeText(c.full_code).includes(codeQ)) {
            return false;
        }
        if (daySet.size || periodSet.size || roomQ) {
            return (c.meetings ?? []).some(m => {
                if (daySet.size && !daySet.has(m.weekday)) return false;
                if (periodSet.size && !(m.periods ?? []).some(p => periodSet.has(p))) return false;
                if (roomQ && !normalizeText(m.classroom).includes(roomQ)) return false;
                return true;
            });
        }
        return true;
    });

    return [...matched].sort((a, b) => {
        switch (f.sort) {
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

function buildTimeNodes(course) {
    if (!course.meetings?.length) return [document.createTextNode('未提供時段')];
    const frag = document.createDocumentFragment();
    course.meetings.forEach((m, idx) => {
        if (idx > 0) frag.append(document.createElement('br'));
        frag.append(document.createTextNode(meetingText(m)));
    });
    return [frag];
}

function buildCourseInfoNodes(course, includeTerm = false) {
    const caption = `${course.department_name} · ${course.class_group} · ${course.course_code}`;
    const btn = node('button', {
        className: 'course-name',
        attrs: { type: 'button' },
        dataset: { courseDetail: course.id },
        text: course.course_name,
    });
    const meta = node('span', {
        className: 'course-meta',
        text: includeTerm ? `${caption} · ${termLabel(course.semester)}` : caption,
    });
    return [btn, meta];
}

export function bindCourseSearch({
    isFavorited,
    toggleFavorite,
    isCourseInTargetPlan,
    getTargetPlans,
    onSelectTargetPlan,
    onAddToPlan,
    run,
    notice,
    getSpreadsheet,
}) {
    const form = el('search-form');
    const resultsContent = el('results-content');
    const initialState = el('initial-state');
    let optionsData = null;
    let applied = null;
    let advancedSnapshot = null;
    let filteredAll = [];
    let page = 1;
    const itemById = new Map();

    const deptNameMap = () => new Map((optionsData?.departments ?? []).map(d => [d.department_code, d.department_name]));
    const typeNameMap = () => new Map((optionsData?.types ?? []).map(t => [t.code, t.name]));

    function labelFor(key, value) {
        if (key === 'semesters') return termLabel(value);
        if (key === 'departments') return deptNameMap().get(value) || value;
        if (key === 'types') return typeNameMap().get(value) || value;
        if (key === 'days') return `週${DAYS[value] ?? value}`;
        if (key === 'periods') return `第${value}節`;
        if (key === 'grades') return `${value}年級`;
        return value;
    }

    function fillCheckOptions(containerId, name, values) {
        const container = el(containerId);
        container.replaceChildren(...values.map(val => {
            const input = node('input', { attrs: { type: 'checkbox', name, value: String(val) } });
            return node('label', { className: 'check-option' }, input, node('span', { text: labelFor(name, String(val)) }));
        }));
    }

    function populateOptions(opts) {
        optionsData = opts;
        el('query-semester').replaceChildren(...(opts.semesters ?? []).map(s => optionEl(s, termLabel(s))));
        el('query-department').replaceChildren(
            optionEl('', '全部系所'),
            ...(opts.departments ?? []).map(d => optionEl(d.department_code, `${d.department_code} ${d.department_name}`)),
        );
        el('filter-category').replaceChildren(
            optionEl('', '不限課別名稱'),
            ...(opts.categories ?? []).map(c => optionEl(c, c)),
        );
        fillCheckOptions('filter-types', 'types', (opts.types ?? []).map(t => t.code));
        fillCheckOptions('filter-grades', 'grades', opts.grades ?? []);
        fillCheckOptions('filter-days', 'days', opts.weekdays ?? []);
        fillCheckOptions('filter-periods', 'periods', opts.periods ?? []);
    }

    function buildActionButtons(course) {
        const fav = isFavorited(course.id);
        const inPlan = isCourseInTargetPlan(course.semester, course.id);
        const blocked = course.is_closed || inPlan;

        const addBtn = node('button', {
            className: 'button small',
            attrs: { type: 'button', disabled: blocked },
            dataset: { courseAdd: course.id },
            text: course.is_closed ? '已關課' : inPlan ? '已加入' : '加入預排',
        });
        const favBtn = node('button', {
            className: fav ? 'button small favorited' : 'button small',
            attrs: { type: 'button', 'aria-pressed': String(fav) },
            dataset: { courseFavorite: course.id },
            text: fav ? '已收藏' : '收藏',
        });
        return [addBtn, favBtn];
    }

    function renderAppliedChips() {
        const chipBox = el('applied-chips');
        const region = el('applied-region');
        if (!applied) {
            region.hidden = true;
            return;
        }
        const chips = [];
        for (const key of GROUPS) {
            for (const val of applied[key]) {
                const text = labelFor(key, val);
                const full = GROUP_LABELS[key] ? `${GROUP_LABELS[key]}：${text}` : text;
                chips.push(node('span', { className: 'chip' }, node('span', { className: 'chip-text', text: full })));
            }
        }
        for (const key of Object.keys(TEXTS)) {
            if (applied[key]) {
                chips.push(node('span', { className: 'chip' }, node('span', { className: 'chip-text', text: `${TEXTS[key]}：${applied[key]}` })));
            }
        }
        chipBox.replaceChildren(...chips);
        region.hidden = chips.length === 0;
    }

    function renderResults() {
        if (!applied) return;
        renderAppliedChips();
        const total = filteredAll.length;
        const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        page = Math.min(page, totalPages);
        const start = (page - 1) * PAGE_SIZE;
        const pageItems = filteredAll.slice(start, start + PAGE_SIZE);

        const headingLeft = node('h2', { attrs: { id: 'result-heading', tabindex: '-1' } },
            document.createTextNode('查詢結果'),
            node('span', { className: 'result-count', text: `共 ${total} 筆` }),
        );

        const targetPlans = getTargetPlans(applied.semesters[0] ?? '');
        const headingRight = node('div', { className: 'result-target' });
        if (targetPlans.plans.length) {
            const planSelect = node('select', { attrs: { id: 'result-plan-select', 'aria-label': '目標預排課表' } });
            for (const p of targetPlans.plans) {
                planSelect.append(optionEl(p.id, p.name, p.id === targetPlans.selectedId));
            }
            headingRight.append(node('label', { text: '加入至課表' }, planSelect));
        }
        const exportBtn = node('button', {
            className: 'button small',
            attrs: { id: 'export-results', type: 'button', disabled: total === 0 },
        }, iconSvg('download'), document.createTextNode('匯出 XLS'));
        headingRight.append(exportBtn);

        const headingBar = node('div', { className: 'results-heading' }, headingLeft, headingRight);

        if (pageItems.length === 0) {
            resultsContent.replaceChildren(
                headingBar,
                node('div', { className: 'empty-state bordered' },
                    node('h3', { text: '查無符合條件的課程' }),
                ),
            );
            return;
        }

        const tbody = node('tbody');
        for (const c of pageItems) {
            const badgeClass = `type-badge type-${c.course_type_code}`;
            tbody.append(node('tr', {},
                node('td', { className: 'course-column' }, ...buildCourseInfoNodes(c, false)),
                node('td', { className: 'number', text: formatNumber(c.credits) }),
                node('td', {}, node('span', { className: badgeClass, text: c.course_type })),
                node('td', { text: termLabel(c.semester) }),
                node('td', {}, ...buildTimeNodes(c)),
                node('td', { className: 'operations' }, ...buildActionButtons(c)),
            ));
        }

        const tableWrap = node('div', { className: 'result-table-wrap' },
            node('table', { className: 'course-table' },
                node('thead', {},
                    node('tr', {},
                        node('th', { className: 'course-column', attrs: { scope: 'col' }, text: '科目／編號' }),
                        node('th', { attrs: { scope: 'col' }, text: '學分' }),
                        node('th', { attrs: { scope: 'col' }, text: '課別' }),
                        node('th', { attrs: { scope: 'col' }, text: '學期' }),
                        node('th', { attrs: { scope: 'col' }, text: '上課時段' }),
                        node('th', { attrs: { scope: 'col' }, text: '操作' }),
                    ),
                ),
                tbody,
            ),
        );

        const cardsWrap = node('div', { className: 'result-cards' },
            ...pageItems.map(c => node('article', { className: 'course-card' },
                ...buildCourseInfoNodes(c, true),
                node('p', { text: `${formatNumber(c.credits)} 學分 · ${c.course_type}` }),
                node('p', {}, ...buildTimeNodes(c)),
                node('div', { className: 'card-actions' }, ...buildActionButtons(c)),
            )),
        );

        const pager = node('div', { className: 'results-pager' },
            node('span', { text: `第 ${start + 1}～${Math.min(start + PAGE_SIZE, total)} 筆，共 ${total} 筆（第 ${page}/${totalPages} 頁）` }),
            node('div', {},
                node('button', {
                    className: 'button small',
                    attrs: { type: 'button', disabled: page <= 1 },
                    dataset: { resultPage: page - 1 },
                    text: '上一頁',
                }),
                node('button', {
                    className: 'button small',
                    attrs: { type: 'button', disabled: page >= totalPages },
                    dataset: { resultPage: page + 1 },
                    text: '下一頁',
                }),
            ),
        );

        resultsContent.replaceChildren(headingBar, tableWrap, cardsWrap, pager);
    }

    function openDetail(course) {
        const facts = [
            ['學期', termLabel(course.semester)],
            ['班別全碼', course.full_code],
            ['核心四碼', course.course_code],
            ['學分／時數', `${formatNumber(course.credits)} 學分／${formatNumber(course.hours)} 小時`],
            ['課別', course.course_type],
            ['系所／班組', `${course.department_code} ${course.department_name}／${course.class_group}`],
            ['年級', `${course.grade} 年級`],
            ['狀態', course.is_closed ? '已關課' : '正常開課'],
        ];
        const dl = node('dl', { className: 'facts' },
            ...facts.map(([k, v]) => node('div', { className: 'fact' }, node('dt', { text: k }), node('dd', { text: v }))),
        );
        el('detail-content').replaceChildren(
            node('h2', { className: 'detail-title', attrs: { id: 'detail-title' }, text: course.course_name }),
            node('p', { className: 'english-title', text: course.english_name || '' }),
            dl,
            node('h3', { text: '上課時段' }),
            node('p', { className: 'course-meeting' }, ...buildTimeNodes(course)),
        );
        el('detail-actions').replaceChildren(...buildActionButtons(course));
        el('detail-error').hidden = true;
        openDialog('detail-dialog');
    }

    function updateDirty() {
        el('filter-dirty').hidden = !applied || JSON.stringify(readForm(form)) === JSON.stringify(applied);
    }

    function toggleAdvanced(open, snapshot = false) {
        if (snapshot && open) advancedSnapshot = readForm(form);
        if (snapshot && !open && advancedSnapshot) restoreForm(form, advancedSnapshot);
        el('advanced-panel').hidden = !open;
        el('advanced-toggle').setAttribute('aria-expanded', String(open));
        updateDirty();
    }

    async function executeSearch(nextPage = 1) {
        applied = readForm(form);
        toggleAdvanced(false);
        updateDirty();
        const semester = applied.semesters[0] ?? '';
        let semesterCourses = getCachedSemesterBundle(semester);
        if (!semesterCourses) {
            initialState.hidden = false;
            initialState.textContent = '載入學期課程中…';
            semesterCourses = await fetchSemesterBundle(semester, optionsData?.catalogRevision);
        }
        for (const c of semesterCourses) itemById.set(c.id, c);
        filteredAll = filterCoursesLocally(semesterCourses, applied);
        page = nextPage;
        initialState.hidden = true;
        renderResults();
    }

    async function handleCourseAction(button) {
        const { courseDetail, courseAdd, courseFavorite } = button.dataset;
        const id = courseDetail ?? courseAdd ?? courseFavorite;
        let course = itemById.get(id);
        if (!course && courseDetail) course = await fetchCourseDetail(id);
        if (!course) return;

        if (courseDetail) {
            openDetail(course);
            return;
        }

        const detail = el('detail-dialog');
        try {
            if (courseFavorite) {
                const added = await toggleFavorite(course.id);
                renderResults();
                if (detail.open) el('detail-actions').replaceChildren(...buildActionButtons(course));
                notice(added ? '已加入收藏課程。' : '已取消收藏。');
                return;
            }
            if (courseAdd) {
                button.disabled = true;
                button.textContent = '加入中…';
                await onAddToPlan(course);
                renderResults();
                if (detail.open) detail.close();
            }
        } catch (error) {
            renderResults();
            if (!detail.open) throw error;
            el('detail-error').textContent = error.message;
            el('detail-error').hidden = false;
        }
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        void run(() => executeSearch(1));
    });
    form.addEventListener('input', updateDirty);
    el('query-semester').addEventListener('change', () => void run(() => executeSearch(1)));
    el('query-department').addEventListener('change', () => void run(() => executeSearch(1)));
    el('sort-select')?.addEventListener('change', () => {
        if (applied) void run(() => executeSearch(1));
    });
    el('advanced-toggle').addEventListener('click', () => toggleAdvanced(el('advanced-panel').hidden, true));
    el('cancel-advanced').addEventListener('click', () => {
        toggleAdvanced(false, true);
        el('advanced-toggle').focus();
    });
    el('clear-advanced').addEventListener('click', () => {
        const { semesters, departments, q, sort } = readForm(form);
        restoreForm(form, { semesters, departments, q, sort });
        void run(() => executeSearch(1));
    });
    el('clear-all-search')?.addEventListener('click', () => {
        const firstSem = optionsData?.semesters?.[0] ?? '';
        restoreForm(form, { semesters: firstSem ? [firstSem] : [], sort: 'default' });
        void run(() => executeSearch(1));
    });

    resultsContent.addEventListener('change', event => {
        if (event.target.id === 'result-plan-select') {
            void run(() => onSelectTargetPlan(event.target.value));
        }
    });
    resultsContent.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.id === 'export-results') {
            void run(() => {
                const bytes = createCatalogXls({ courses: filteredAll, spreadsheet: getSpreadsheet() });
                downloadFile(bytes, `${applied.semesters[0] || 'all'}-課程查詢.xls`);
                notice(`已匯出 ${filteredAll.length} 筆查詢結果。`);
            });
            return;
        }
        if (button.dataset.resultPage !== undefined) {
            page = Number(button.dataset.resultPage);
            renderResults();
            el('result-heading')?.focus();
        }
    });
    el('search-page').addEventListener('click', event => {
        const button = event.target.closest('[data-course-detail], [data-course-add], [data-course-favorite]');
        if (button && !button.disabled) void run(() => handleCourseAction(button));
    });
    el('detail-actions').addEventListener('click', event => {
        const button = event.target.closest('[data-course-add], [data-course-favorite]');
        if (button && !button.disabled) void run(() => handleCourseAction(button));
    });

    async function init() {
        if (optionsData && applied) {
            renderResults();
            return;
        }
        initialState.hidden = false;
        initialState.textContent = '載入課程中…';
        const opts = await fetchCatalogOptions();
        populateOptions(opts);
        el('search-fields').disabled = false;
        if (opts.semesters?.length) {
            await executeSearch(1);
        } else {
            initialState.textContent = '目前無開課資料。';
        }
    }

    function resetCache() {
        optionsData = null;
        applied = null;
        filteredAll = [];
        itemById.clear();
        resultsContent.replaceChildren();
    }

    return {
        init,
        render: renderResults,
        resetCache,
        getOptions: () => optionsData,
    };
}
