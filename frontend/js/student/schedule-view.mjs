import { WEEKS_PER_SEMESTER } from '../core/course-schema.mjs';
import {
    DAYS,
    askConfirm,
    downloadFile,
    el,
    formatNumber,
    iconSvg,
    meetingText,
    node,
    openDialog,
    optionEl,
    termLabel,
} from '../core/dom.mjs';
import { createTimetableIcs } from '../core/ics-export.mjs';
import { firstConflict, summarizePlanCourses, validatePlanName, weekTimetable } from '../core/schedule-logic.mjs';
import { createCatalogXls } from '../core/xls-export.mjs';
import { fetchSemesterFullDetailsMap } from '../services/catalog-service.mjs';
import {
    addCourseToTimetable,
    createTimetable,
    deleteTimetable,
    fetchTimetableDetail,
    fetchTimetables,
    removeCourseFromTimetable,
    renameTimetable,
} from '../services/student-service.mjs';

function buildWarnings(detail, plannable = true) {
    const boxes = [];
    if (!plannable) {
        boxes.push(node('p', { className: 'notice pending', text: '此課表為過去學期，僅供檢視、匯出與刪除，已限制不可再新增課程。' }));
    }
    if (detail.conflicts?.length) {
        boxes.push(node('div', { className: 'conflict-list', attrs: { role: 'alert' } },
            node('h3', { text: '時段衝堂警示' }),
            node('ul', {}, ...detail.conflicts.map(c => node('li', {
                text: `${c.firstName}、${c.secondName}：週${DAYS[c.weekday]} 第 ${c.periods.join('、')} 節${c.weeks ? `（第 ${c.weeks.join('、')} 週）` : ''}`,
            }))),
        ));
    }
    if (detail.courses.some(c => c.is_closed)) {
        boxes.push(node('p', { className: 'notice danger', text: '部分課程已關課。' }));
    }
    if (detail.unavailable_course_ids?.length) {
        boxes.push(node('p', { className: 'notice', text: `有 ${detail.unavailable_course_ids.length} 門課已下架，請從清單移除。` }));
    }
    return boxes;
}

function atConflict(conflicts, courseId, weekday, period, week) {
    return conflicts.some(c => [c.firstId, c.secondId].includes(courseId)
        && c.weekday === weekday
        && c.periods.includes(period)
        && (week === 'all' || !c.weeks || c.weeks.includes(Number(week))));
}

function renderEventButton(conflicts, { course, meeting, week, period }) {
    const overlap = atConflict(conflicts, course.id, meeting.weekday, period, week);
    const typeClass = { '1': 'general', '5': 'general', '7': 'elective' }[course.course_type_code] ?? '';
    const classes = `event ${typeClass}${overlap ? ' conflicting' : ''}`.trim();
    return node('button', {
        className: classes,
        attrs: { type: 'button' },
        dataset: { courseDetail: course.id },
    },
    node('strong', { text: course.course_name }),
    node('span', { text: `${course.course_code} · ${meeting.classroom || '教室未定'}` }),
    );
}

export function bindScheduleView({ getSemesters, onChanged, onOpenCourseDetail = null, run, notice, getSpreadsheet }) {
    let plans = [];
    let selectedDetail = null;
    let selectedId = null;
    let loadedOnce = false;
    let lastLoadedAt = 0;
    let lastRenderSig = '';
    let view = matchMedia('(max-width: 600px)').matches ? 'list' : 'week';
    let pendingCourse = null;
    let renamingPlan = null;

    const plannableSemesters = () => getSemesters().slice(0, 1);
    const isPlannableSemester = semester => {
        const active = plannableSemesters();
        if (!active.length) return true;
        return active.includes(semester);
    };
    const plansFor = semester => plans.filter(p => p.semester === semester);
    const targetPlan = semester => plansFor(semester).find(p => p.id === selectedId) ?? plansFor(semester)[0] ?? null;

    function isCourseInTargetPlan(semester, courseId) {
        const t = targetPlan(semester);
        return Boolean(t?.course_ids?.includes(courseId));
    }

    function hasConflictWithCourse(course) {
        if (!selectedDetail || selectedDetail.semester !== course.semester) return false;
        if (isCourseInTargetPlan(course.semester, course.id)) return false;
        return (selectedDetail.courses ?? []).some(existing => Boolean(firstConflict(course, existing)));
    }

    function getTargetPlanCourses() {
        return selectedDetail?.courses ?? [];
    }

    function renderGrid(detail, week) {
        const caption = `${detail.name} · ${termLabel(detail.semester)} · ${week === 'all' ? '全學期' : `第 ${week} 週`}`;
        const grid = weekTimetable(detail.courses, week);
        const table = node('table', { className: 'week-table' },
            node('caption', { text: caption }),
            node('thead', {},
                node('tr', {},
                    node('th', { className: 'period-column', attrs: { scope: 'col' }, text: '節次' }),
                    ...DAYS.slice(1).map(d => node('th', { attrs: { scope: 'col' }, text: `週${d}` })),
                ),
            ),
            node('tbody', {}, ...grid.map(({ period, days }) => node('tr', {},
                node('th', { className: 'period', attrs: { scope: 'row' }, text: `第${period}節` }),
                ...days.map(events => node('td', {}, ...events.map(entry =>
                    renderEventButton(detail.conflicts, { ...entry, week, period }),
                ))),
            ))),
        );
        el('week-grid').replaceChildren(table);
    }

    function renderList(detail) {
        const makeRemoveBtn = courseId => node('button', {
            className: 'button small danger-button',
            attrs: { type: 'button' },
            text: '移除',
            on: {
                click: () => void run(async () => {
                    const prev = selectedDetail;
                    selectedDetail = {
                        ...selectedDetail,
                        courses: selectedDetail.courses.filter(c => c.id !== courseId),
                        unavailable_course_ids: (selectedDetail.unavailable_course_ids ?? []).filter(id => id !== courseId),
                    };
                    renderWorkspace({ forceDom: true });
                    try {
                        await removeCourseFromTimetable(detail.id, courseId);
                        await reload({ force: true });
                        notice('已從預排課表移除。');
                    } catch (err) {
                        selectedDetail = prev;
                        renderWorkspace({ forceDom: true });
                        throw err;
                    }
                }),
            },
        });

        const cards = detail.courses.map(c => node('article', { className: 'course-card' },
            node('h3', {}, node('button', {
                className: 'course-name',
                attrs: { type: 'button' },
                dataset: { courseDetail: c.id },
                text: c.course_name,
            })),
            node('p', { text: `${c.course_code} · ${formatNumber(c.credits)} 學分 · ${c.course_type}` }),
            node('p', { text: (c.meetings ?? []).map(meetingText).join('；') || '未提供時段' }),
            makeRemoveBtn(c.id),
        ));
        for (const missingId of detail.unavailable_course_ids ?? []) {
            cards.push(node('article', { className: 'course-card' },
                node('h3', { text: '已下架課程' }),
                node('p', { text: missingId }),
                makeRemoveBtn(missingId),
            ));
        }
        el('plan-courses').replaceChildren(...cards);
    }

    function renderWorkspace({ forceDom = false } = {}) {
        el('plan-count').textContent = String(plans.length);
        const plan = selectedDetail;
        el('plan-workspace').hidden = !plan;
        el('no-plans').hidden = Boolean(plan);
        if (!plan) {
            lastRenderSig = '';
            return;
        }

        const weekVal = el('week-select').value;
        const sig = JSON.stringify({
            plans: plans.map(p => [p.id, p.name, p.semester, p.version]),
            id: plan.id,
            version: plan.version,
            view,
            weekVal,
            courseIds: (plan.courses ?? []).map(c => c.id),
            unavailable: plan.unavailable_course_ids ?? [],
        });
        if (!forceDom && sig === lastRenderSig) {
            return;
        }
        lastRenderSig = sig;

        el('plan-select').replaceChildren(
            ...plans.map(p => optionEl(p.id, `${p.name} · ${termLabel(p.semester)}`, p.id === selectedId)),
        );
        const summary = summarizePlanCourses(plan.courses ?? []);
        const totalConflicts = plan.conflicts?.length ?? summary.conflicts.length;
        el('summary-count').textContent = String(plan.courses.length);
        el('summary-credits').textContent = formatNumber(plan.total_credits ?? summary.credits);
        el('summary-conflicts').textContent = String(totalConflicts);
        el('summary-conflicts').classList.toggle('has-conflicts', totalConflicts > 0);
        el('empty-plan').hidden = (plan.courses.length + (plan.unavailable_course_ids?.length ?? 0)) > 0;
        el('export-plan').disabled = plan.courses.length === 0;
        const icsBtn = el('export-plan-ics');
        if (icsBtn) icsBtn.disabled = plan.courses.length === 0;
        el('conflict-region').replaceChildren(...buildWarnings(plan, isPlannableSemester(plan.semester)));
        el('week-grid').hidden = view !== 'week';
        el('plan-courses').hidden = view !== 'list';
        el('grid-help').hidden = view !== 'week';
        document.querySelectorAll('[data-view]').forEach(btn => {
            btn.setAttribute('aria-pressed', String(btn.dataset.view === view));
        });
        renderGrid(plan, weekVal);
        renderList(plan);
    }

    async function select(id, prefetchedDetail = null) {
        if (!id) {
            selectedId = null;
            selectedDetail = null;
            renderWorkspace();
            onChanged();
            return;
        }
        selectedId = id;
        selectedDetail = prefetchedDetail && prefetchedDetail.id === id
            ? prefetchedDetail
            : await fetchTimetableDetail(id);
        renderWorkspace();
        onChanged();
    }

    async function reload({ force = false } = {}) {
        const res = await fetchTimetables({ includeFirstDetail: true });
        plans = res.plans ?? [];
        loadedOnce = true;
        lastLoadedAt = Date.now();
        if (!plans.length) {
            selectedId = null;
            selectedDetail = null;
            renderWorkspace({ forceDom: force });
            onChanged();
            return;
        }
        const nextId = plans.some(p => p.id === selectedId) ? selectedId : plans[0].id;
        const prefetched = res.firstDetail && res.firstDetail.id === nextId ? res.firstDetail : null;
        await select(nextId, prefetched);
    }

    function clearState() {
        plans = [];
        selectedId = null;
        selectedDetail = null;
        loadedOnce = false;
        lastLoadedAt = 0;
        lastRenderSig = '';
        renderWorkspace({ forceDom: true });
    }

    function openPlanModal({ course = null, rename = false } = {}) {
        pendingCourse = course;
        renamingPlan = rename ? selectedDetail : null;
        const activeSemesters = plannableSemesters();
        const term = renamingPlan?.semester ?? course?.semester ?? activeSemesters[0] ?? '1152';
        const list = renamingPlan ? [renamingPlan.semester] : (activeSemesters.length ? activeSemesters : [term]);
        el('plan-dialog-title').textContent = renamingPlan ? '重新命名課表' : '新增預排課表';
        el('plan-dialog-description').textContent = pendingCourse
            ? `建立 ${termLabel(term)} 課表並加入「${pendingCourse.course_name}」`
            : '僅開放預排最新開課學期課表。';
        el('plan-semester').replaceChildren(...list.map(s => optionEl(s, termLabel(s), s === term)));
        el('plan-semester').disabled = true;
        el('plan-name').value = renamingPlan?.name ?? '';
        el('plan-form-error').hidden = true;
        el('plan-save').textContent = renamingPlan ? '儲存' : '建立課表';
        openDialog('plan-dialog');
        el('plan-name').focus();
    }

    async function addCourse(course) {
        if (!isPlannableSemester(course.semester)) {
            throw new Error(`預排課表僅開放規劃最新學期課程（${termLabel(plannableSemesters()[0])}）。`);
        }
        const plan = targetPlan(course.semester);
        if (!plan) {
            openPlanModal({ course });
            return;
        }
        plan.course_ids = [...(plan.course_ids ?? []), course.id];
        onChanged();
        try {
            await addCourseToTimetable(plan.id, course.id);
            await reload({ force: true });
            notice('已加入預排課表。');
        } catch (error) {
            plan.course_ids = (plan.course_ids ?? []).filter(id => id !== course.id);
            onChanged();
            throw error;
        }
    }

    el('plan-form').addEventListener('submit', event => {
        event.preventDefault();
        void (async () => {
            try {
                const name = validatePlanName(el('plan-name').value);
                if (renamingPlan) {
                    await renameTimetable(renamingPlan.id, name, renamingPlan.version);
                    selectedId = renamingPlan.id;
                } else {
                    const created = await createTimetable({
                        name,
                        semester: el('plan-semester').value,
                        courseId: pendingCourse?.id,
                    });
                    selectedId = created.id;
                }
                el('plan-dialog').close();
                await reload({ force: true });
                notice(pendingCourse ? '已建立課表並加入課程。' : '課表已建立。');
            } catch (error) {
                el('plan-form-error').textContent = error.message;
                el('plan-form-error').hidden = false;
            }
        })();
    });

    el('schedule-page').addEventListener('click', event => {
        if (event.target.closest('[data-create-plan]')) {
            openPlanModal();
            return;
        }
        const detailBtn = event.target.closest('[data-course-detail]');
        if (detailBtn && onOpenCourseDetail) {
            const course = (selectedDetail?.courses ?? []).find(c => c.id === detailBtn.dataset.courseDetail);
            if (course) onOpenCourseDetail(course);
        }
    });
    el('plan-select').addEventListener('change', event => {
        void run(() => select(event.target.value));
    });
    el('rename-plan').addEventListener('click', () => openPlanModal({ rename: true }));
    el('delete-plan').addEventListener('click', () => void run(async () => {
        if (!selectedDetail) return;
        const ok = await askConfirm(
            '刪除預排課表',
            `確定刪除「${selectedDetail.name}」？已修學分紀錄不受影響。`,
            '確認刪除',
        );
        if (!ok) return;
        await deleteTimetable(selectedDetail.id);
        selectedId = null;
        await reload({ force: true });
        notice('預排課表已刪除。');
    }));

    const weekSelect = el('week-select');
    for (let i = 1; i <= WEEKS_PER_SEMESTER; i++) {
        weekSelect.append(optionEl(String(i), `第 ${i} 週`));
    }
    weekSelect.addEventListener('change', () => {
        if (selectedDetail) renderGrid(selectedDetail, weekSelect.value);
    });
    document.querySelectorAll('[data-view]').forEach(btn => {
        btn.addEventListener('click', () => {
            view = btn.dataset.view;
            renderWorkspace();
        });
    });
    el('export-plan').addEventListener('click', () => void run(async () => {
        if (!selectedDetail?.courses?.length) return;
        const [spreadsheet, fullMap] = await Promise.all([
            getSpreadsheet(),
            fetchSemesterFullDetailsMap(selectedDetail.semester).catch(() => new Map()),
        ]);
        const enriched = selectedDetail.courses.map(c => fullMap.get(c.id) ?? c);
        const bytes = createCatalogXls({ courses: enriched, spreadsheet });
        downloadFile(bytes, `${selectedDetail.semester}-預排課表.xls`);
        notice('已匯出完整預排課表 .xls。');
    }));
    el('export-plan-ics')?.addEventListener('click', () => void run(() => {
        if (!selectedDetail?.courses?.length) return;
        const bytes = createTimetableIcs({
            name: selectedDetail.name,
            semester: selectedDetail.semester,
            courses: selectedDetail.courses,
        });
        downloadFile(bytes, `${selectedDetail.semester}-${selectedDetail.name}.ics`, 'text/calendar;charset=utf-8');
        notice('已匯出 .ics 行事曆檔（可匯入 Google / Apple 行事曆）。');
    }));
    el('print-plan').addEventListener('click', () => {
        document.body.classList.add('printing-plan');
        window.print();
    });
    window.addEventListener('afterprint', () => document.body.classList.remove('printing-plan'));
    el('saved-status').replaceChildren(iconSvg('check'), document.createTextNode('已同步'));

    return {
        reload,
        clearState,
        select,
        addCourse,
        hasLoaded: () => loadedOnce,
        getLastLoadedAt: () => lastLoadedAt,
        render: () => renderWorkspace(),
        isCourseInTargetPlan,
        hasConflictWithCourse,
        isPlannableSemester,
        getTargetPlanCourses,
        getTargetPlans: semester => ({ plans: plansFor(semester), selectedId: targetPlan(semester)?.id ?? null }),
    };
}
