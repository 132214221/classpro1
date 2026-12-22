import { el, formatNumber, meetingText, node, termLabel } from '../core/dom.mjs';

export function bindFavoritesView({
    getFavorites,
    onRemoveFavorite,
    onAddToPlan,
    onOpenCourseDetail = null,
    isPlannableSemester = () => true,
    run,
    notice,
}) {
    const listEl = el('favorites-list');
    const emptyEl = el('favorites-empty');
    let lastSig = '';
    const courseById = new Map();

    listEl?.addEventListener('click', event => {
        const detailBtn = event.target.closest('[data-course-detail]');
        if (!detailBtn || !onOpenCourseDetail) return;
        const course = courseById.get(detailBtn.dataset.courseDetail);
        if (course) onOpenCourseDetail(course);
    });

    function render({ force = false } = {}) {
        const items = getFavorites();
        if (!listEl || !emptyEl) return;
        const sig = JSON.stringify(items.map(item => [
            item.course_id,
            item.unavailable,
            item.course?.semester ?? '',
            item.course?.teachers ?? '',
            isPlannableSemester(item.course?.semester),
        ]));
        if (!force && sig === lastSig) return;
        lastSig = sig;
        courseById.clear();

        emptyEl.hidden = items.length > 0;
        listEl.hidden = items.length === 0;
        if (!items.length) {
            listEl.replaceChildren();
            return;
        }

        const cards = items.map(item => {
            const removeBtn = node('button', {
                className: 'button small danger-button',
                attrs: { type: 'button' },
                text: '移除收藏',
                on: {
                    click: () => void run(async () => {
                        await onRemoveFavorite(item.course_id);
                        render({ force: true });
                        notice('已從收藏課程移除。');
                    }),
                },
            });

            if (item.unavailable || !item.course) {
                return node('article', { className: 'course-card' },
                    node('h3', { text: '課程已下架或不存在' }),
                    node('p', { className: 'muted', text: `課程 ID：${item.course_id}` }),
                    node('div', { className: 'card-actions' }, removeBtn),
                );
            }

            const c = item.course;
            courseById.set(c.id, c);
            const plannable = isPlannableSemester(c.semester);
            const actions = [];
            if (plannable) {
                actions.push(node('button', {
                    className: 'button small primary',
                    attrs: { type: 'button', disabled: c.is_closed },
                    text: c.is_closed ? '已關課' : '加入預排',
                    on: {
                        click: () => void run(async () => {
                            await onAddToPlan(c);
                        }),
                    },
                }));
            }
            actions.push(removeBtn);

            const times = (c.meetings ?? []).map(meetingText).join('；') || '未提供時段';
            const teacher = c.teachers || c.main_teacher || '';
            const metaParts = [`${c.department_code} ${c.department_name}`, c.course_code];
            if (teacher) metaParts.push(teacher);
            if (Number(c.enrollment_total ?? 0) > 0) metaParts.push(`${c.enrollment_total}人`);
            metaParts.push(termLabel(c.semester));
            if (!plannable) metaParts.push('非當期課程');

            const titleNode = onOpenCourseDetail
                ? node('h3', {}, node('button', {
                    className: 'course-name',
                    attrs: { type: 'button' },
                    dataset: { courseDetail: c.id },
                    text: c.course_name,
                }))
                : node('h3', { text: c.course_name });

            return node('article', { className: 'course-card' },
                titleNode,
                node('span', { className: 'course-meta', text: metaParts.join(' · ') }),
                node('p', { text: `${formatNumber(c.credits)} 學分 · ${c.course_type}` }),
                node('p', { text: times }),
                node('div', { className: 'card-actions' }, ...actions),
            );
        });

        listEl.replaceChildren(...cards);
    }

    return { render };
}
