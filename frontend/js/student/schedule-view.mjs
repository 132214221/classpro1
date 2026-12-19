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
import { summarizePlanCourses, validatePlanName, weekTimetable } from '../core/schedule-logic.mjs';
import { createCatalogXls } from '../core/xls-export.mjs';
import {
    addCourseToTimetable,
    createTimetable,
    deleteTimetable,
    fetchTimetableDetail,
    fetchTimetables,
    removeCourseFromTimetable,
    renameTimetable,
} from '../services/student-service.mjs';

function buildWarnings(detail) {
    const boxes = [];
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
    const typeClass = { '1': 'general', '7': 'elective' }[course.course_type_code] ?? '';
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

export function bindScheduleView({ getSemesters, onChanged, run, notice, getSpreadsheet }) {
    let plans = [];
    let selectedDetail = null;
    let selectedId = null;
    let loadedOnce = false;
    let view = matchMedia('(max-width: 600px)').matches ? 'list' : 'week';
    let pendingCourse = null;
    let renamingPlan = null;

    const plansFor = semester => plans.filter(p => p.semester === semester);
    const targetPlan = semester => plansFor(semester).find(p => p.id === selectedId) ?? plansFor(semester)[0] ?? null;

    function isCourseInTargetPlan(semester, courseId) {
        const t = targetPlan(semester);
        return Boolean(t?.course_ids?.includes(courseId));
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
                    // 即時樂觀更新畫面後同步後端
                    const prev = selectedDetail;
                    selectedDetail = {
                        ...selectedDetail,
                        courses: selectedDetail.courses.filter(c => c.id !== courseId),
                        unavailable_course_ids: (selectedDetail.unavailable_course_ids ?? []).filter(id => id !== courseId),
                    };
                    renderWorkspace();
                    try {
                        await removeCourseFromTimetable(detail.id, courseId);
                        await reload();
                        notice('已從預排課表移除。');
                    } catch (err) {
                        selectedDetail = prev;
                        renderWorkspace();
                        throw err;
                    }
                }),
            },
        });

        const cards = detail.courses.map(c => node('article', { className: 'course-card' },
            node('h3', { text: c.course_name }),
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

    function renderWorkspace() {
        el('plan-count').textContent = String(plans.length);
        const plan = selectedDetail;
        el('plan-workspace').hidden = !plan;
        el('no-plans').hidden = Boolean(plan);
        if (!plan) return;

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
        el('conflict-region').replaceChildren(...buildWarnings(plan));
        el('week-grid').hidden = view !== 'week';
        el('plan-courses').hidden = view !== 'list';
        el('grid-help').hidden = view !== 'week';
        document.querySelectorAll('[data-view]').forEach(btn => {
            btn.setAttribute('aria-pressed', String(btn.dataset.view === view));
        });
        renderGrid(plan, el('week-select').value);
        renderList(plan);
    }

    async function select(id) {
        if (!id) {
            selectedId = null;
            selectedDetail = null;
            renderWorkspace();
            onChanged();
            return;
        }
        selectedId = id;
        selectedDetail = await fetchTimetableDetail(id);
        renderWorkspace();
        onChanged();
    }

    async function reload() {
        plans = await fetchTimetables();
        loadedOnce = true;
        if (!plans.length) {
            selectedId = null;
            selectedDetail = null;
            renderWorkspace();
            onChanged();
            return;
        }
        const nextId = plans.some(p => p.id === selectedId) ? selectedId : plans[0].id;
        await select(nextId);
    }

    function clearState() {
        plans = [];
        selectedId = null;
        selectedDetail = null;
        loadedOnce = false;
        renderWorkspace();
    }

    function openPlanModal({ course = null, rename = false } = {}) {
        pendingCourse = course;
        renamingPlan = rename ? selectedDetail : null;
        const semesters = getSemesters();
        const term = renamingPlan?.semester ?? course?.semester ?? semesters[0] ?? '1152';
        const list = semesters.includes(term) ? semesters : [term, ...semesters];
        el('plan-dialog-title').textContent = renamingPlan ? '重新命名課表' : '新增預排課表';
        el('plan-dialog-description').textContent = pendingCourse
            ? `建立 ${termLabel(term)} 課表並加入「${pendingCourse.course_name}」`
            : '';
        el('plan-semester').replaceChildren(...list.map(s => optionEl(s, termLabel(s), s === term)));
        el('plan-semester').disabled = Boolean(renamingPlan || pendingCourse);
        el('plan-name').value = renamingPlan?.name ?? '';
        el('plan-form-error').hidden = true;
        el('plan-save').textContent = renamingPlan ? '儲存' : '建立課表';
        openDialog('plan-dialog');
        el('plan-name').focus();
    }

    async function addCourse(course) {
        const plan = targetPlan(course.semester);
        if (!plan) {
            openPlanModal({ course });
            return;
        }
        // 即時樂觀標記已加入，若衝堂則回滾並提示錯誤
        plan.course_ids = [...(plan.course_ids ?? []), course.id];
        onChanged();
        try {
            await addCourseToTimetable(plan.id, course.id);
            await reload();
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
                await reload();
                notice(pendingCourse ? '已建立課表並加入課程。' : '課表已建立。');
            } catch (error) {
                el('plan-form-error').textContent = error.message;
                el('plan-form-error').hidden = false;
            }
        })();
    });

    el('schedule-page').addEventListener('click', event => {
        if (event.target.closest('[data-create-plan]')) openPlanModal();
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
        await reload();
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
    el('export-plan').addEventListener('click', () => void run(() => {
        if (!selectedDetail?.courses?.length) return;
        const bytes = createCatalogXls({ courses: selectedDetail.courses, spreadsheet: getSpreadsheet() });
        downloadFile(bytes, `${selectedDetail.semester}-預排課表.xls`);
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
        render: renderWorkspace,
        isCourseInTargetPlan,
        getTargetPlans: semester => ({ plans: plansFor(semester), selectedId: targetPlan(semester)?.id ?? null }),
    };
}
