import { el, formatNumber, meetingText, node, termLabel } from '../core/dom.mjs';

export function bindFavoritesView({ getFavorites, onRemoveFavorite, onAddToPlan, run, notice }) {
    const listEl = el('favorites-list');
    const emptyEl = el('favorites-empty');

    function render() {
        const items = getFavorites();
        if (!listEl || !emptyEl) return;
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
                        render();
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
            const addBtn = node('button', {
                className: 'button small primary',
                attrs: { type: 'button', disabled: c.is_closed },
                text: c.is_closed ? '已關課' : '加入預排',
                on: {
                    click: () => void run(async () => {
                        await onAddToPlan(c);
                    }),
                },
            });
            const times = (c.meetings ?? []).map(meetingText).join('；') || '未提供時段';
            return node('article', { className: 'course-card' },
                node('h3', { text: c.course_name }),
                node('span', { className: 'course-meta', text: `${c.department_code} ${c.department_name} · ${c.course_code} · ${termLabel(c.semester)}` }),
                node('p', { text: `${formatNumber(c.credits)} 學分 · ${c.course_type}` }),
                node('p', { text: times }),
                node('div', { className: 'card-actions' }, addBtn, removeBtn),
            );
        });

        listEl.replaceChildren(...cards);
    }

    return { render };
}
