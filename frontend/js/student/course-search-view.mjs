import { normalizeText } from '../core/course-schema.mjs';
import { DAYS, downloadFile, el, formatNumber, iconSvg, meetingText, node, openDialog, optionEl, termLabel } from '../core/dom.mjs';
import { createCatalogXls } from '../core/xls-export.mjs';
import {
    fetchCatalogOptions,
    fetchCourseDetail,
    fetchSemesterBundle,
    fetchSemesterDetailsMap,
    fetchSemesterFullDetailsMap,
    getCachedCourseDetail,
    getCachedSemesterBundle,
} from '../services/catalog-service.mjs';

const PAGE_SIZE = 20;
const SKELETON_ROWS = 5;
const GROUPS = ['semesters', 'departments', 'types', 'grades', 'days', 'periods'];
const TEXTS = { q: '科目', teacher: '教師', classGroup: '班組', room: '教室', code: '編號' };
const GROUP_LABELS = { departments: '系所', grades: '年級', days: '星期', periods: '節次' };
const COLLATOR = new Intl.Collator('zh-TW', { numeric: true });

function readForm(form) {
    const values = new FormData(form);
    return {
        ...Object.fromEntries(GROUPS.map(key => [key, values.getAll(key).map(String).filter(Boolean)])),
        ...Object.fromEntries(Object.keys(TEXTS).map(key => [key, String(values.get(key) ?? '').trim()])),
        sort: String(values.get('sort') ?? 'default'),
        noConflict: Boolean(el('filter-no-conflict')?.checked),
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
    const noConflictEl = el('filter-no-conflict');
    if (noConflictEl) noConflictEl.checked = Boolean(filters.noConflict);
}

function filterCoursesLocally(courses, f, hasPlanConflict) {
    const deptCode = f.departments[0] ?? '';
    const typeSet = new Set(f.types.map(normalizeText));
    const gradeSet = new Set(f.grades.map(normalizeText));
    const daySet = new Set(f.days.map(Number));
    const periodSet = new Set(f.periods.map(Number));
    const roomQ = normalizeText(f.room);
    const nameQ = normalizeText(f.q);
    const teacherQ = normalizeText(f.teacher);
    const codeQ = normalizeText(f.code);
    const groupQ = normalizeText(f.classGroup);

    const matched = courses.filter(c => {
        if (c.is_archived) return false;
        if (f.noConflict && (c.is_closed || hasPlanConflict(c))) return false;
        if (deptCode && c.department_code !== deptCode) return false;
        if (typeSet.size && !typeSet.has(normalizeText(c.course_type_code))) return false;
        if (gradeSet.size && !gradeSet.has(normalizeText(c.grade))) return false;

        const idx = c._search;
        if (groupQ) {
            const grp = idx ? idx.group : normalizeText(c.class_group);
            if (!grp.includes(groupQ)) return false;
        }
        if (teacherQ) {
            const tch = idx ? idx.teacher : `${normalizeText(c.main_teacher)} ${normalizeText(c.teachers)}`;
            if (!tch.includes(teacherQ)) return false;
        }
        if (nameQ) {
            const zh = idx ? idx.name : normalizeText(c.course_name);
            const en = idx ? idx.en : normalizeText(c.english_name);
            if (!zh.includes(nameQ) && !en.includes(nameQ)) return false;
        }
        if (codeQ) {
            const core = idx ? idx.code : normalizeText(c.course_code);
            const full = idx ? idx.fullCode : normalizeText(c.full_code);
            if (!core.includes(codeQ) && !full.includes(codeQ)) return false;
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

function renderLoadingSkeleton(container, message) {
    const rows = Array.from({ length: SKELETON_ROWS }, () => node('div', { className: 'skeleton-row' },
        node('span', { className: 'skeleton-line wide' }),
        node('span', { className: 'skeleton-line narrow' }),
    ));
    container.replaceChildren(
        node('p', { className: 'query-loading', text: message }),
        node('div', { className: 'skeleton-list', attrs: { 'aria-hidden': 'true' } }, ...rows),
    );
}

function teacherDisplay(course) {
    return course.teachers || course.main_teacher || '';
}

export function bindCourseSearch({
    canUseStudentFeatures = () => true,
    isFavorited,
    toggleFavorite,
    isCourseInTargetPlan,
    isCoursePassed = () => false,
    hasPlanConflict = () => false,
    isPlannableSemester = () => true,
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
    let lastChipsKey = '';
    let prefetchStarted = false;
    let activeDetailCourseId = null;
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
        fillCheckOptions('filter-types', 'types', (opts.types ?? []).map(t => t.code));
        fillCheckOptions('filter-grades', 'grades', opts.grades ?? []);
        fillCheckOptions('filter-days', 'days', opts.weekdays ?? []);
        fillCheckOptions('filter-periods', 'periods', opts.periods ?? []);
    }

    function syncStudentOnlyControls() {
        const studentMode = canUseStudentFeatures();
        const noConflictInput = el('filter-no-conflict');
        const noConflictWrap = noConflictInput?.closest('.inline-check');
        if (noConflictWrap) noConflictWrap.hidden = !studentMode;
        if (!studentMode && noConflictInput) noConflictInput.checked = false;
    }

    function buildTitleBadges(course) {
        if (!canUseStudentFeatures()) return [];
        const badges = [];
        if (isCoursePassed(course)) {
            badges.push(node('span', { className: 'inline-badge passed', text: '已修過' }));
        }
        if (isPlannableSemester(course.semester) && !isCourseInTargetPlan(course.semester, course.id) && hasPlanConflict(course)) {
            badges.push(node('span', { className: 'inline-badge conflict', text: '衝堂' }));
        }
        return badges;
    }

    function buildCourseInfoNodes(course, includeTerm = false) {
        const tName = teacherDisplay(course);
        const parts = [course.department_name, course.class_group, course.course_code];
        if (tName) parts.push(tName);
        if (course.enrollment_total > 0) parts.push(`${course.enrollment_total}人`);
        if (includeTerm) parts.push(termLabel(course.semester));

        const btn = node('button', {
            className: 'course-name',
            attrs: { type: 'button' },
            dataset: { courseDetail: course.id },
            text: course.course_name,
        });
        const badges = buildTitleBadges(course);
        const titleRow = node('div', { className: 'course-title-row' }, btn, ...badges);
        titleRow.dataset.courseBadges = course.id;
        return [titleRow, node('span', { className: 'course-meta', text: parts.join(' · ') })];
    }

    function buildActionButtons(course) {
        if (!canUseStudentFeatures()) return [];
        const fav = isFavorited(course.id);
        const favBtn = node('button', {
            className: fav ? 'button small favorited' : 'button small',
            attrs: { type: 'button', 'aria-pressed': String(fav) },
            dataset: { courseFavorite: course.id },
            text: fav ? '已收藏' : '收藏',
        });

        if (!isPlannableSemester(course.semester)) {
            return [favBtn];
        }

        const inPlan = isCourseInTargetPlan(course.semester, course.id);
        const blocked = course.is_closed || inPlan;
        const addBtn = node('button', {
            className: 'button small',
            attrs: { type: 'button', disabled: blocked },
            dataset: { courseAdd: course.id },
            text: course.is_closed ? '已關課' : inPlan ? '已加入' : '加入預排',
        });
        return [addBtn, favBtn];
    }

    function makeRemovableChip(text, key, value = '') {
        const removeBtn = node('button', {
            attrs: { type: 'button', 'aria-label': `移除條件 ${text}` },
            dataset: { removeFilter: key, removeValue: value },
        }, iconSvg('x'));
        return node('span', { className: 'chip' }, node('span', { className: 'chip-text', text }), removeBtn);
    }

    function renderAppliedChips() {
        const chipBox = el('applied-chips');
        const region = el('applied-region');
        if (!applied) {
            region.hidden = true;
            lastChipsKey = '';
            return;
        }
        const chips = [];
        const sig = [];
        for (const key of GROUPS) {
            for (const val of applied[key]) {
                const text = labelFor(key, val);
                const full = GROUP_LABELS[key] ? `${GROUP_LABELS[key]}：${text}` : text;
                sig.push(`${key}:${val}`);
                if (key === 'semesters') {
                    chips.push(node('span', { className: 'chip' }, node('span', { className: 'chip-text', text: full })));
                } else {
                    chips.push(makeRemovableChip(full, key, val));
                }
            }
        }
        for (const key of Object.keys(TEXTS)) {
            if (applied[key]) {
                sig.push(`${key}:${applied[key]}`);
                chips.push(makeRemovableChip(`${TEXTS[key]}：${applied[key]}`, key));
            }
        }
        if (applied.noConflict) {
            sig.push('noConflict:1');
            chips.push(makeRemovableChip('只看可排（無衝堂）', 'noConflict'));
        }
        const sigKey = sig.join('|');
        region.hidden = chips.length === 0;
        if (sigKey !== lastChipsKey) {
            lastChipsKey = sigKey;
            chipBox.replaceChildren(...chips);
        }
    }

    function syncRowStates(onlyCourseId = null) {
        if (!applied) return;
        const rows = resultsContent.querySelectorAll('[data-course-row]');
        for (const row of rows) {
            const id = row.dataset.courseRow;
            if (onlyCourseId && id !== onlyCourseId) continue;
            const course = itemById.get(id);
            if (!course) continue;

            const badgeBox = row.querySelector(`[data-course-badges="${id}"]`);
            if (badgeBox) {
                const btn = badgeBox.querySelector('.course-name');
                if (btn) badgeBox.replaceChildren(btn, ...buildTitleBadges(course));
            }
            const addBtn = row.querySelector(`[data-course-add="${id}"]`);
            if (addBtn) {
                const inPlan = isCourseInTargetPlan(course.semester, course.id);
                addBtn.disabled = course.is_closed || inPlan;
                addBtn.textContent = course.is_closed ? '已關課' : inPlan ? '已加入' : '加入預排';
            }
            const favBtn = row.querySelector(`[data-course-favorite="${id}"]`);
            if (favBtn) {
                const fav = isFavorited(course.id);
                favBtn.className = fav ? 'button small favorited' : 'button small';
                favBtn.setAttribute('aria-pressed', String(fav));
                favBtn.textContent = fav ? '已收藏' : '收藏';
            }
        }
        if (onlyCourseId) return;
        const planSelect = el('result-plan-select');
        const targetPlans = getTargetPlans(applied.semesters[0] ?? '');
        if (planSelect && targetPlans.selectedId && planSelect.value !== targetPlans.selectedId) {
            planSelect.value = targetPlans.selectedId;
        }
    }

    function renderResults() {
        if (!applied) return;
        syncStudentOnlyControls();
        renderAppliedChips();
        const studentMode = canUseStudentFeatures();
        const total = filteredAll.length;
        const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        page = Math.min(page, totalPages);
        const start = (page - 1) * PAGE_SIZE;
        const pageItems = filteredAll.slice(start, start + PAGE_SIZE);
        const currentSem = applied.semesters[0] ?? '';

        const headingLeft = node('h2', { attrs: { id: 'result-heading', tabindex: '-1' } },
            document.createTextNode('查詢結果'),
            node('span', { className: 'result-count', text: `共 ${total} 筆` }),
        );

        const headingRight = node('div', { className: 'result-target' });
        if (studentMode && isPlannableSemester(currentSem)) {
            const targetPlans = getTargetPlans(currentSem);
            if (targetPlans.plans.length) {
                const planSelect = node('select', { attrs: { id: 'result-plan-select', 'aria-label': '目標預排課表' } });
                for (const p of targetPlans.plans) {
                    planSelect.append(optionEl(p.id, p.name, p.id === targetPlans.selectedId));
                }
                headingRight.append(node('label', { text: '加入至課表' }, planSelect));
            }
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
            const rowCells = [
                node('td', { className: 'course-column' }, ...buildCourseInfoNodes(c, false)),
                node('td', { className: 'number', text: formatNumber(c.credits) }),
                node('td', {}, node('span', { className: badgeClass, text: c.course_type })),
                node('td', { text: termLabel(c.semester) }),
                node('td', {}, ...buildTimeNodes(c)),
            ];
            if (studentMode) {
                rowCells.push(node('td', { className: 'operations' }, ...buildActionButtons(c)));
            }
            const tr = node('tr', {}, ...rowCells);
            tr.dataset.courseRow = c.id;
            tbody.append(tr);
        }

        const headerCells = [
            node('th', { className: 'course-column', attrs: { scope: 'col' }, text: '科目／教師／編號' }),
            node('th', { attrs: { scope: 'col' }, text: '學分' }),
            node('th', { attrs: { scope: 'col' }, text: '課別' }),
            node('th', { attrs: { scope: 'col' }, text: '學期' }),
            node('th', { attrs: { scope: 'col' }, text: '上課時段' }),
        ];
        if (studentMode) {
            headerCells.push(node('th', { attrs: { scope: 'col' }, text: '操作' }));
        }

        const tableWrap = node('div', { className: 'result-table-wrap' },
            node('table', { className: 'course-table' },
                node('thead', {},
                    node('tr', {}, ...headerCells),
                ),
                tbody,
            ),
        );

        const cardsWrap = node('div', { className: 'result-cards' },
            ...pageItems.map(c => {
                const cardParts = [
                    ...buildCourseInfoNodes(c, true),
                    node('p', { text: `${formatNumber(c.credits)} 學分 · ${c.course_type}` }),
                    node('p', {}, ...buildTimeNodes(c)),
                ];
                if (studentMode) {
                    cardParts.push(node('div', { className: 'card-actions' }, ...buildActionButtons(c)));
                }
                const card = node('article', { className: 'course-card' }, ...cardParts);
                card.dataset.courseRow = c.id;
                return card;
            }),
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

    function renderDetailBody(course) {
        const enrollText = Number(course.enrollment_total ?? 0) > 0
            ? `${course.enrollment_total} 人（男 ${course.enrollment_male ?? 0}／女 ${course.enrollment_female ?? 0}）`
            : '0 人';
        const facts = [
            ['學期', termLabel(course.semester)],
            ['編號', course.source_serial || '—'],
            ['科目代碼(新碼全碼)', course.full_code],
            ['核心四碼／組別', `${course.course_code}${course.section ? `（組別 ${course.section}）` : ''}`],
            ['學分／時數', `${formatNumber(course.credits)} 學分／${formatNumber(course.hours)} 小時`],
            ['課別', `${course.course_type}（代碼 ${course.course_type_code}）`],
            ['系所／班組', `${course.department_code} ${course.department_name}／${course.class_group}`],
            ['年級', `${course.grade} 年級`],
            ['主開課教師', course.main_teacher || '未列'],
            ['授課教師', course.teachers || course.main_teacher || '未列'],
            ['上課人數', enrollText],
            ['狀態', course.is_closed ? '已關課' : '正常開課'],
        ];
        const dl = node('dl', { className: 'facts' },
            ...facts.map(([k, v]) => node('div', { className: 'fact' }, node('dt', { text: k }), node('dd', { text: v }))),
        );

        const parts = [
            node('h2', { className: 'detail-title', attrs: { id: 'detail-title' }, text: course.course_name }),
            node('p', { className: 'english-title', text: course.english_name || '' }),
            dl,
            node('h3', { text: '上課時段' }),
            node('p', { className: 'course-meeting' }, ...buildTimeNodes(course)),
            node('h3', { text: '課表備註' }),
            node('p', { className: 'detail-summary', text: course.remarks || '無備註' }),
        ];

        const hasLoadedFull = course.chinese_summary !== undefined;
        if (!hasLoadedFull) {
            parts.push(node('p', { className: 'muted', text: '載入中英文課程摘要與舊制代碼中…' }));
        } else {
            parts.push(
                node('h3', { text: '課程中文摘要' }),
                node('p', { className: 'detail-summary', text: course.chinese_summary || '未提供中文摘要' }),
                node('h3', { text: '課程英文摘要' }),
                node('p', { className: 'detail-summary', text: course.english_summary || '未提供英文摘要' }),
                node('details', { className: 'detail-old-codes' },
                    node('summary', { text: '舊制代碼對照' }),
                    node('dl', { className: 'facts' },
                        ...[
                            ['主開課教師代碼(舊碼)', course.old_main_teacher_code || '—'],
                            ['授課教師代碼(舊碼)', course.old_teacher_codes || '—'],
                            ['科目代碼(舊碼)', course.old_subject_code || '—'],
                            ['課表代碼(舊碼)', course.old_schedule_code || '—'],
                            ['課表名稱(舊碼)', course.old_schedule_name || '—'],
                        ].map(([k, v]) => node('div', { className: 'fact' }, node('dt', { text: k }), node('dd', { text: v }))),
                    ),
                ),
            );
        }

        el('detail-content').replaceChildren(...parts);
    }

    function openDetail(course) {
        const cachedDetail = course.chinese_summary === undefined
            ? getCachedCourseDetail(course.id, course.semester)
            : null;
        const enriched = cachedDetail ? { ...course, ...cachedDetail } : course;
        itemById.set(enriched.id, enriched);
        activeDetailCourseId = enriched.id;
        renderDetailBody(enriched);
        const detailActions = el('detail-actions');
        if (detailActions) {
            const buttons = buildActionButtons(enriched);
            detailActions.hidden = buttons.length === 0;
            detailActions.replaceChildren(...buttons);
        }
        el('detail-error').hidden = true;
        openDialog('detail-dialog');

        if (enriched.chinese_summary === undefined) {
            const applyResolved = full => {
                if (!full) return;
                const merged = { ...enriched, ...full };
                itemById.set(merged.id, merged);
                const idx = filteredAll.findIndex(item => item.id === merged.id);
                if (idx >= 0) filteredAll[idx] = merged;
                if (activeDetailCourseId === merged.id && el('detail-dialog')?.open) {
                    renderDetailBody(merged);
                }
            };
            const rev = optionsData?.catalogRevision ?? null;
            const bulkPromise = enriched.semester
                ? fetchSemesterDetailsMap(enriched.semester, rev).then(map => map.get(enriched.id) ?? null)
                : Promise.resolve(null);
            const singlePromise = fetchCourseDetail(enriched.id, enriched.semester);
            void Promise.any([
                bulkPromise.then(d => (d ? d : Promise.reject(new Error('empty')))),
                singlePromise.then(d => (d ? d : Promise.reject(new Error('empty')))),
            ]).then(applyResolved).catch(() => {
                if (activeDetailCourseId === enriched.id && el('detail-dialog')?.open) {
                    renderDetailBody({ ...enriched, chinese_summary: '', english_summary: '' });
                }
            });
        }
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

    function scheduleRecentSemestersPrefetch() {
        if (prefetchStarted || !optionsData?.semesters?.length) return;
        prefetchStarted = true;
        const recent = optionsData.semesters.slice(1, 3);
        if (!recent.length) return;
        setTimeout(() => {
            void (async () => {
                for (const sem of recent) {
                    if (!getCachedSemesterBundle(sem, optionsData?.catalogRevision)) {
                        await fetchSemesterBundle(sem, optionsData?.catalogRevision).catch(() => undefined);
                    }
                    await fetchSemesterDetailsMap(sem, optionsData?.catalogRevision).catch(() => undefined);
                }
            })();
        }, 700);
    }

    async function executeSearch(nextPage = 1, { closeAdvanced = true } = {}) {
        applied = readForm(form);
        if (!canUseStudentFeatures()) applied.noConflict = false;
        if (closeAdvanced) toggleAdvanced(false);
        updateDirty();
        const semester = applied.semesters[0] ?? '';
        let semesterCourses = getCachedSemesterBundle(semester, optionsData?.catalogRevision);
        if (!semesterCourses) {
            initialState.hidden = false;
            renderLoadingSkeleton(initialState, '載入學期課程中…');
            semesterCourses = await fetchSemesterBundle(semester, optionsData?.catalogRevision);
        }
        for (const c of semesterCourses) itemById.set(c.id, c);
        filteredAll = filterCoursesLocally(semesterCourses, applied, c => canUseStudentFeatures() && hasPlanConflict(c));
        page = nextPage;
        initialState.hidden = true;
        renderResults();
        if (semester) {
            void fetchSemesterDetailsMap(semester, optionsData?.catalogRevision).catch(() => undefined);
        }
        scheduleRecentSemestersPrefetch();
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
        if (!canUseStudentFeatures()) return;

        const detail = el('detail-dialog');
        try {
            if (courseFavorite) {
                const added = await toggleFavorite(course.id);
                syncRowStates(course.id);
                if (detail.open) el('detail-actions').replaceChildren(...buildActionButtons(course));
                notice(added ? '已加入收藏課程。' : '已取消收藏。');
                return;
            }
            if (courseAdd) {
                button.disabled = true;
                button.textContent = '加入中…';
                await onAddToPlan(course);
                syncRowStates();
                if (detail.open) detail.close();
            }
        } catch (error) {
            syncRowStates();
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
    el('query-semester').addEventListener('change', () => void run(() => executeSearch(1, { closeAdvanced: el('advanced-panel').hidden })));
    el('query-department').addEventListener('change', () => void run(() => executeSearch(1, { closeAdvanced: el('advanced-panel').hidden })));
    el('sort-select')?.addEventListener('change', () => {
        if (applied) void run(() => executeSearch(1, { closeAdvanced: el('advanced-panel').hidden }));
    });
    el('filter-no-conflict')?.addEventListener('change', () => {
        if (applied) void run(() => executeSearch(1, { closeAdvanced: el('advanced-panel').hidden }));
    });
    el('advanced-toggle').addEventListener('click', () => toggleAdvanced(el('advanced-panel').hidden, true));
    el('cancel-advanced').addEventListener('click', () => {
        toggleAdvanced(false, true);
        el('advanced-toggle').focus();
    });
    el('clear-advanced').addEventListener('click', () => {
        const { semesters, departments, q, sort, noConflict } = readForm(form);
        restoreForm(form, { semesters, departments, q, sort, noConflict });
        void run(() => executeSearch(1));
    });
    el('clear-all-search')?.addEventListener('click', () => {
        const firstSem = optionsData?.semesters?.[0] ?? '';
        restoreForm(form, { semesters: firstSem ? [firstSem] : [], sort: 'default', noConflict: false });
        void run(() => executeSearch(1));
    });
    el('applied-chips')?.addEventListener('click', event => {
        const btn = event.target.closest('[data-remove-filter]');
        if (!btn) return;
        const { removeFilter: key, removeValue: val } = btn.dataset;
        const current = readForm(form);
        if (key === 'noConflict') {
            current.noConflict = false;
        } else if (Array.isArray(current[key])) {
            current[key] = current[key].filter(item => item !== val);
        } else {
            current[key] = '';
        }
        restoreForm(form, current);
        void run(() => executeSearch(1, { closeAdvanced: false }));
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
            void run(async () => {
                const semester = applied.semesters[0] ?? '';
                const [spreadsheet, fullMap] = await Promise.all([
                    getSpreadsheet(),
                    fetchSemesterFullDetailsMap(semester, optionsData?.catalogRevision).catch(() => new Map()),
                ]);
                const enriched = filteredAll.map(c => fullMap.get(c.id) ?? c);
                const bytes = createCatalogXls({ courses: enriched, spreadsheet });
                downloadFile(bytes, `${semester || 'all'}-課程查詢.xls`);
                notice(`已匯出 ${enriched.length} 筆完整查詢結果。`);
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
        syncStudentOnlyControls();
        const opts = await fetchCatalogOptions(undefined, { includeLatestBundle: true });
        if (!optionsData || optionsData.catalogRevision !== opts.catalogRevision) {
            populateOptions(opts);
            el('search-fields').disabled = false;
        } else if (applied) {
            syncRowStates();
            return;
        }
        initialState.hidden = false;
        renderLoadingSkeleton(initialState, '載入課程中…');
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
        lastChipsKey = '';
        prefetchStarted = false;
        activeDetailCourseId = null;
        itemById.clear();
        resultsContent.replaceChildren();
        el('detail-content')?.replaceChildren();
        const detailActions = el('detail-actions');
        if (detailActions) {
            detailActions.replaceChildren();
            detailActions.hidden = true;
        }
        const detailDialog = el('detail-dialog');
        if (detailDialog?.open) detailDialog.close();
        syncStudentOnlyControls();
    }

    return {
        init,
        render: renderResults,
        syncRowStates,
        openDetail,
        resetCache,
        getOptions: () => optionsData,
    };
}
