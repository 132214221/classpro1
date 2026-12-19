import { askConfirm, downloadFile, el, formatNumber, node, openDialog, optionEl, termLabel } from '../core/dom.mjs';
import {
    adminArchiveCourse,
    adminCommitImport,
    adminCreateCourse,
    adminExportCatalog,
    adminListCourses,
    adminPreviewImport,
    adminUpdateCourse,
    parseAdminSpreadsheetFile,
} from '../services/admin-service.mjs';

const PAGE_SIZE = 20;

function parseIndexList(value, optional, label) {
    const text = String(value ?? '').normalize('NFKC').trim();
    if (!text && optional) return null;
    const parts = text.split(/[,、]/u).map(p => p.trim()).filter(Boolean);
    if (!parts.length || !parts.every(p => /^\d+$/u.test(p))) {
        throw new Error(`${label}請以逗號分隔填寫整數。`);
    }
    const nums = parts.map(Number);
    if (new Set(nums).size !== nums.length) throw new Error(`${label}有重複值。`);
    return nums;
}

export function bindAdminCoursesView({ getDepartments, getSemesters, run, notice, getSpreadsheet }) {
    let page = 1;
    let total = 0;
    let currentCourses = [];
    let editingCourse = null;
    let previewBatchId = null;

    const deptCodeToId = () => new Map(getDepartments().map(d => [d.department_code, d.id]));

    function bindMeetingSlots() {
        const container = el('catalog-editor-slots');
        const template = el('catalog-slot-template');

        function addSlot(m = null) {
            const frag = template.content.firstElementChild.cloneNode(true);
            if (m) {
                frag.querySelector('[name="day"]').value = String(m.weekday ?? '');
                frag.querySelector('[name="periods"]').value = (m.periods ?? []).join(',');
                frag.querySelector('[name="weeks"]').value = m.weeks ? m.weeks.join(',') : '';
                frag.querySelector('[name="room"]').value = m.classroom ?? '';
            }
            container.append(frag);
            return frag;
        }

        el('catalog-add-slot').addEventListener('click', () => {
            addSlot().querySelector('[name="day"]').focus();
        });
        container.addEventListener('click', event => {
            const btn = event.target.closest('[data-remove-slot]');
            if (!btn) return;
            btn.closest('fieldset').remove();
            el('catalog-add-slot').focus();
        });

        return {
            load: meetings => {
                container.replaceChildren();
                (meetings ?? []).forEach(addSlot);
            },
            read: () => [...container.children].map(fs => {
                const weekday = Number(fs.querySelector('[name="day"]').value);
                const periods = parseIndexList(fs.querySelector('[name="periods"]').value, false, '節次');
                const weeks = parseIndexList(fs.querySelector('[name="weeks"]').value, true, '週次');
                const classroom = fs.querySelector('[name="room"]').value.trim();
                return {
                    weekday,
                    periods,
                    periods_text: periods.join(','),
                    weeks,
                    weeks_text: weeks ? (weeks.length === 18 ? '全18週' : `第${weeks.join(',')}週`) : '未公告週次',
                    classroom,
                };
            }),
        };
    }

    const slots = bindMeetingSlots();

    function openEditor(course = null) {
        editingCourse = course;
        const form = el('catalog-editor-form');
        form.reset();
        el('catalog-editor-title').textContent = course ? '編輯班別' : '新增班別';
        el('catalog-editor-error').hidden = true;

        const deptCode = course?.departments?.department_code ?? '';
        form.elements.semester.value = course?.semester ?? (getSemesters()[0] || '1151');
        form.elements.semester.readOnly = Boolean(course);
        form.elements.fullCode.value = course?.full_code ?? '';
        form.elements.fullCode.readOnly = Boolean(course);
        form.elements.code.value = course?.course_code ?? '';
        form.elements.departmentCode.value = deptCode;
        form.elements.name.value = course?.course_name ?? '';
        form.elements.englishName.value = course?.english_name ?? '';
        form.elements.classGroup.value = course?.class_group ?? '';
        form.elements.grade.value = course?.grade ?? '';
        form.elements.section.value = course?.section ?? '';
        form.elements.typeCode.value = course?.course_type_code ?? '';
        form.elements.type.value = course?.course_type ?? '';
        form.elements.credits.value = course?.credits ?? 2;
        form.elements.hours.value = course?.hours ?? 2;
        form.elements.closed.checked = Boolean(course?.is_closed);
        slots.load(course?.course_meetings ?? []);
        openDialog('catalog-editor');
    }

    function renderCourses() {
        const tbody = el('catalog-rows');
        const semFilter = el('catalog-filters').elements.semester;
        const selectedSem = semFilter.value;
        const sems = getSemesters();
        semFilter.replaceChildren(optionEl('', '全部學期'), ...sems.map(s => optionEl(s, termLabel(s))));
        if (sems.includes(selectedSem)) semFilter.value = selectedSem;

        if (!currentCourses.length) {
            tbody.replaceChildren(node('tr', {}, node('td', { attrs: { colspan: '6' }, text: '沒有符合條件的課程。' })));
        } else {
            tbody.replaceChildren(...currentCourses.map(c => {
                const statusText = c.is_archived ? '已下架' : (c.is_closed ? '已關課' : '未下架');
                const editBtn = node('button', {
                    className: 'button small', attrs: { type: 'button' }, text: '編輯',
                    on: { click: () => openEditor(c) },
                });
                const toggleBtn = node('button', {
                    className: c.is_archived ? 'button small' : 'button small danger-button',
                    attrs: { type: 'button' },
                    text: c.is_archived ? '復原' : '下架',
                    on: {
                        click: () => void run(async () => {
                            const archived = !c.is_archived;
                            if (archived) {
                                const ok = await askConfirm('下架確認', `確定下架「${c.course_name}（${c.full_code}）」？學生查詢將無法看到此班別。`, '確認下架');
                                if (!ok) return;
                            }
                            await adminArchiveCourse(c.id, archived, c.version);
                            await reloadCourses();
                            notice(archived ? '已下架該班別。' : '已復原上架該班別。');
                        }),
                    },
                });
                return node('tr', {},
                    node('td', {}, node('strong', { text: c.course_name }), node('span', { className: 'course-meta', text: c.full_code })),
                    node('td', { text: termLabel(c.semester) }),
                    node('td', { text: c.class_group }),
                    node('td', { text: formatNumber(c.credits) }),
                    node('td', { text: statusText }),
                    node('td', {}, node('div', { className: 'demo-actions' }, editBtn, toggleBtn)),
                );
            }));
        }

        const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const start = (page - 1) * PAGE_SIZE;
        el('catalog-count').textContent = currentCourses.length
            ? `第 ${start + 1}–${start + currentCourses.length} 筆，共 ${total} 筆`
            : '符合 0 筆';
        el('catalog-prev').disabled = page <= 1;
        el('catalog-next').disabled = page >= totalPages;
    }

    async function reloadCourses() {
        const f = el('catalog-filters');
        const res = await adminListCourses({
            q: f.elements.q.value.trim(),
            semester: f.elements.semester.value,
            state: f.elements.state.value,
            page,
            pageSize: PAGE_SIZE,
        });
        currentCourses = res.data ?? [];
        total = res.meta?.total ?? currentCourses.length;
        renderCourses();
    }

    function renderImportPreview(preview) {
        previewBatchId = preview.batch?.id ?? null;
        const summary = preview.summary ?? { total: 0, insert: 0, update: 0, skip: 0, error: 0 };
        el('import-summary').textContent =
            `預覽結果：共 ${summary.total} 筆｜新增 ${summary.insert} 筆、更新 ${summary.update} 筆、略過 ${summary.skip} 筆、錯誤 ${summary.error} 筆`;
        el('import-summary').hidden = false;

        const tbody = el('import-preview-rows');
        const statusMap = { insert: '新增', update: '更新', skip: '略過重複', error: '錯誤需修正' };
        tbody.replaceChildren(...(preview.rows ?? []).slice(0, 100).map(r => node('tr', {},
            node('td', { text: String(r.rowNo) }),
            node('td', {}, node('span', { className: `status-pill ${r.action === 'error' ? 'failed' : 'passed'}`, text: statusMap[r.action] ?? r.action })),
            node('td', { text: r.courseKey || '—' }),
            node('td', { text: r.payload?.name ?? '—' }),
            node('td', { text: r.errorMessage || '通過驗證' }),
        )));
        el('import-preview-wrap').hidden = false;
        el('import-commit-btn').disabled = !previewBatchId || summary.error > 0 || (summary.insert + summary.update) === 0;
    }

    el('catalog-editor-form').addEventListener('submit', event => {
        event.preventDefault();
        void (async () => {
            try {
                const f = event.currentTarget.elements;
                const deptId = deptCodeToId().get(f.departmentCode.value.trim().toUpperCase());
                if (!deptId) throw new Error('查無此五碼系所代碼，請確認系所對照表。');
                const payload = {
                    course_code: f.code.value.trim().toUpperCase(),
                    section: f.section.value.trim(),
                    course_name: f.name.value.trim(),
                    english_name: f.englishName.value.trim(),
                    department_id: deptId,
                    credits: f.credits.valueAsNumber,
                    hours: f.hours.valueAsNumber,
                    course_type_code: f.typeCode.value.trim(),
                    course_type: f.type.value.trim(),
                    grade: f.grade.value.trim(),
                    class_group: f.classGroup.value.trim(),
                    is_closed: f.closed.checked,
                    meetings: slots.read(),
                };
                if (editingCourse) {
                    payload.version = editingCourse.version;
                    await adminUpdateCourse(editingCourse.id, payload);
                } else {
                    payload.semester = f.semester.value.trim();
                    payload.full_code = f.fullCode.value.trim().toUpperCase();
                    await adminCreateCourse(payload);
                }
                el('catalog-editor').close();
                await reloadCourses();
                notice(editingCourse ? '課程更新成功。' : '課程新增成功。');
            } catch (error) {
                el('catalog-editor-error').textContent = error.message;
                el('catalog-editor-error').hidden = false;
            }
        })();
    });

    el('catalog-filters').addEventListener('input', () => {
        page = 1;
        void run(reloadCourses);
    });
    el('catalog-filters').addEventListener('submit', event => {
        event.preventDefault();
        page = 1;
        void run(reloadCourses);
    });
    el('catalog-prev').addEventListener('click', () => {
        if (page > 1) { page -= 1; void run(reloadCourses); }
    });
    el('catalog-next').addEventListener('click', () => {
        page += 1;
        void run(reloadCourses);
    });
    el('catalog-new').addEventListener('click', () => openEditor(null));
    el('catalog-export').disabled = false;
    el('catalog-export').addEventListener('click', () => void run(async () => {
        const { data } = await adminExportCatalog();
        const bytes = new TextEncoder().encode(`${JSON.stringify(data, null, 2)}\n`);
        downloadFile(bytes, 'course-catalog-export.json', 'application/json');
        notice('已匯出安全版課程目錄 JSON（不含非公開欄位）。');
    }));

    el('import-preview-btn')?.addEventListener('click', () => void run(async () => {
        const file = el('import-file-input').files?.[0];
        if (!file) throw new Error('請先選擇要匯入的 Excel 試算表檔案。');
        const bytes = await file.arrayBuffer();
        const rows = parseAdminSpreadsheetFile(bytes, getSpreadsheet());
        const { data } = await adminPreviewImport(rows);
        renderImportPreview(data);
        notice('已完成試算表匯入預覽（尚未寫入正式資料庫）。');
    }));

    el('import-commit-btn')?.addEventListener('click', () => void run(async () => {
        if (!previewBatchId) return;
        const { data } = await adminCommitImport(previewBatchId);
        previewBatchId = null;
        el('import-commit-btn').disabled = true;
        await reloadCourses();
        notice(`批次匯入提交成功！共套用 ${data.applied_count ?? 0} 筆課程。`);
    }));

    return { reloadCourses };
}
