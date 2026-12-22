import { askConfirm, downloadFile, el, formatNumber, node, openDialog, optionEl, termLabel } from '../core/dom.mjs';
import {
    adminArchiveCourse,
    adminCommitImport,
    adminCreateCourse,
    adminExportCatalog,
    adminListCourses,
    adminPreviewImport,
    adminUpdateCourse,
    createImportTemplateXls,
    parseAdminSpreadsheetFile,
} from '../services/admin-service.mjs';

const PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 300;
const QUERY_CACHE_TTL_MS = 60_000;

function parseOptionalInt(value, label) {
    const text = String(value ?? '').trim();
    if (!text) return 0;
    const num = Number(text);
    if (!Number.isInteger(num) || num < 0 || num > 10_000) {
        throw new Error(`${label}須為 0 至 10,000 的整數。`);
    }
    return num;
}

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

export function bindAdminCoursesView({ getDepartments, getSemesters, onCatalogChanged, run, notice, getSpreadsheet }) {
    let page = 1;
    let total = 0;
    let currentCourses = [];
    let editingCourse = null;
    let previewBatchId = null;
    let searchTimer = null;
    let activeController = null;
    const queryCache = new Map();

    function resetCache() {
        queryCache.clear();
    }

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
        form.elements.sourceSerial.value = course?.source_serial ?? '';
        form.elements.mainTeacher.value = course?.main_teacher ?? '';
        form.elements.teachers.value = course?.teachers ?? '';
        form.elements.enrollmentTotal.value = course?.enrollment_total ?? 0;
        form.elements.enrollmentMale.value = course?.enrollment_male ?? 0;
        form.elements.enrollmentFemale.value = course?.enrollment_female ?? 0;
        form.elements.remarks.value = course?.remarks ?? '';
        form.elements.chineseSummary.value = course?.chinese_summary ?? '';
        form.elements.englishSummary.value = course?.english_summary ?? '';
        form.elements.oldMainTeacherCode.value = course?.old_main_teacher_code ?? '';
        form.elements.oldTeacherCodes.value = course?.old_teacher_codes ?? '';
        form.elements.oldSubjectCode.value = course?.old_subject_code ?? '';
        form.elements.oldScheduleCode.value = course?.old_schedule_code ?? '';
        form.elements.oldScheduleName.value = course?.old_schedule_name ?? '';
        const oldDetails = form.querySelector('.detail-old-codes');
        if (oldDetails) oldDetails.open = false;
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
                            resetCache();
                            onCatalogChanged?.();
                            await reloadCourses({ force: true });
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
            ? `第 ${start + 1}–${start + currentCourses.length} 筆，共 ${total} 筆（第 ${page}/${totalPages} 頁）`
            : '符合 0 筆';
        el('catalog-prev').disabled = page <= 1;
        el('catalog-next').disabled = page >= totalPages;
    }

    async function reloadCourses({ force = false } = {}) {
        clearTimeout(searchTimer);
        if (activeController) activeController.abort();
        const controller = new AbortController();
        activeController = controller;

        const f = el('catalog-filters');
        const params = {
            q: f.elements.q.value.trim(),
            semester: f.elements.semester.value,
            state: f.elements.state.value,
            page,
            pageSize: PAGE_SIZE,
        };
        const cacheKey = `${params.q}\0${params.semester}\0${params.state}\0${params.page}`;
        const cached = !force ? queryCache.get(cacheKey) : null;
        if (cached && (Date.now() - cached.at) <= QUERY_CACHE_TTL_MS) {
            currentCourses = cached.items;
            total = cached.total;
            renderCourses();
            const statusEl = el('catalog-status');
            if (statusEl) statusEl.hidden = true;
            return;
        }

        const statusEl = el('catalog-status');
        if (statusEl) {
            statusEl.textContent = '載入中…';
            statusEl.hidden = false;
        }
        try {
            const res = await adminListCourses(params, controller.signal);
            if (activeController !== controller) return;
            currentCourses = res.data ?? [];
            total = res.meta?.total ?? currentCourses.length;
            queryCache.set(cacheKey, { items: currentCourses, total, at: Date.now() });
            renderCourses();
        } catch (error) {
            if (error?.name === 'AbortError') return;
            throw error;
        } finally {
            if (activeController === controller && statusEl) {
                statusEl.hidden = true;
            }
        }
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
                    source_serial: f.sourceSerial.value.trim(),
                    main_teacher: f.mainTeacher.value.trim(),
                    teachers: f.teachers.value.trim(),
                    enrollment_total: parseOptionalInt(f.enrollmentTotal.value, '上課人數'),
                    enrollment_male: parseOptionalInt(f.enrollmentMale.value, '男學生人數'),
                    enrollment_female: parseOptionalInt(f.enrollmentFemale.value, '女學生人數'),
                    remarks: f.remarks.value.trim(),
                    chinese_summary: f.chineseSummary.value.trim(),
                    english_summary: f.englishSummary.value.trim(),
                    old_main_teacher_code: f.oldMainTeacherCode.value.trim(),
                    old_subject_code: f.oldSubjectCode.value.trim(),
                    old_schedule_code: f.oldScheduleCode.value.trim(),
                    old_schedule_name: f.oldScheduleName.value.trim(),
                    old_teacher_codes: f.oldTeacherCodes.value.trim(),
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
                resetCache();
                onCatalogChanged?.();
                await reloadCourses({ force: true });
                notice(editingCourse ? '課程更新成功。' : '課程新增成功。');
            } catch (error) {
                el('catalog-editor-error').textContent = error.message;
                el('catalog-editor-error').hidden = false;
            }
        })();
    });

    const filtersForm = el('catalog-filters');
    filtersForm.addEventListener('input', event => {
        page = 1;
        if (event.target.tagName === 'SELECT') {
            void run(reloadCourses);
            return;
        }
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => void run(reloadCourses), SEARCH_DEBOUNCE_MS);
    });
    filtersForm.addEventListener('submit', event => {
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
        notice('已匯出完整課程目錄 JSON。');
    }));

    el('import-template-btn')?.addEventListener('click', () => void run(async () => {
        const spreadsheet = await getSpreadsheet();
        const bytes = createImportTemplateXls(spreadsheet);
        downloadFile(bytes, '課程匯入範本-32欄完整欄位.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        notice('已下載標準 32 欄完整課程匯入範本。');
    }));

    el('import-preview-btn')?.addEventListener('click', () => void run(async () => {
        const file = el('import-file-input').files?.[0];
        if (!file) throw new Error('請先選擇要匯入的 Excel 試算表檔案。');
        const spreadsheet = await getSpreadsheet();
        const bytes = await file.arrayBuffer();
        const rows = parseAdminSpreadsheetFile(bytes, spreadsheet);
        const { data } = await adminPreviewImport(rows);
        renderImportPreview(data);
        notice('已完成試算表匯入預覽（尚未寫入正式資料庫）。');
    }));

    el('import-commit-btn')?.addEventListener('click', () => void run(async () => {
        if (!previewBatchId) return;
        const { data } = await adminCommitImport(previewBatchId);
        previewBatchId = null;
        el('import-commit-btn').disabled = true;
        resetCache();
        onCatalogChanged?.();
        await reloadCourses({ force: true });
        notice(`批次匯入提交成功！共套用 ${data.applied_count ?? 0} 筆課程。`);
    }));

    return { reloadCourses, resetCache };
}
