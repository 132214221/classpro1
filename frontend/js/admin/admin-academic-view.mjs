import { askConfirm, el, formatNumber, issueFormCsrfToken, node, openDialog, optionEl, termLabel, verifyFormCsrfToken } from '../core/dom.mjs';
import {
    adminAddCompletedCourse,
    adminCreateGraduationRequirement,
    adminCreateStudentAccount,
    adminListAuditLogs,
    adminListGraduationRequirements,
    adminListStudentCompleted,
    adminListUsers,
    adminUpdateCompletedCourse,
    adminUpdateGraduationRequirement,
    adminUpdateStudentProfile,
    adminVoidCompletedCourse,
    parseTranscriptCsv,
} from '../services/admin-service.mjs';

const PAGE_SIZE = 20;
const TAB_CACHE_TTL_MS = 60_000;
const AUDIT_CACHE_TTL_MS = 20_000;

function updatePagerUI(prefix, page, total, countOnPage) {
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const start = (page - 1) * PAGE_SIZE;
    const countEl = el(`${prefix}-count`);
    if (countEl) {
        countEl.textContent = countOnPage
            ? `第 ${start + 1}–${start + countOnPage} 筆，共 ${total} 筆（第 ${page}/${totalPages} 頁）`
            : '共 0 筆';
    }
    const prevBtn = el(`${prefix}-prev`);
    const nextBtn = el(`${prefix}-next`);
    if (prevBtn) prevBtn.disabled = page <= 1;
    if (nextBtn) nextBtn.disabled = page >= totalPages;
}

export function bindAdminAcademicView({ getDepartments, run, notice }) {
    let selectedStudent = null;
    let studentRecords = [];
    let editingRecord = null;
    let editingRequirement = null;
    let studentPage = 1;
    let userPage = 1;
    let auditPage = 1;
    const studentsCache = new Map();
    const reqCache = new Map();
    const usersCache = new Map();
    const auditCache = new Map();

    function resetCache() {
        studentsCache.clear();
        reqCache.clear();
        usersCache.clear();
        auditCache.clear();
        selectedStudent = null;
        studentRecords = [];
        const detailEl = el('admin-student-detail');
        if (detailEl) detailEl.hidden = true;
    }

    function invalidateMutationCaches({ students = false, requirements = false, users = false } = {}) {
        if (students) studentsCache.clear();
        if (requirements) reqCache.clear();
        if (users) usersCache.clear();
        auditCache.clear();
    }

    function fillDeptOptions(selectEl, includeBlank = false, useCodeValue = false) {
        const depts = getDepartments();
        const opts = depts.map(d => optionEl(
            useCodeValue ? d.department_code : d.id,
            `${d.department_code} ${d.department_name}`,
        ));
        selectEl.replaceChildren(...(includeBlank ? [optionEl('', '未指定系所'), ...opts] : opts));
    }

    async function loadStudentRecords(student) {
        selectedStudent = student;
        const idPart = student.account_id ? `${student.account_id} · ` : '';
        el('admin-selected-student').textContent = `${idPart}${student.full_name || ''}`;
        el('admin-student-detail').hidden = false;
        const form = el('admin-student-profile-form');
        fillDeptOptions(form.elements.department_id, true);
        form.elements.full_name.value = student.full_name || '';
        form.elements.department_id.value = student.department_id || '';
        form.elements.admission_year.value = student.admission_year ?? '';
        form.elements.is_active.checked = Boolean(student.is_active);

        const { data } = await adminListStudentCompleted(student.id);
        studentRecords = data ?? [];
        const tbody = el('admin-completed-rows');
        if (!studentRecords.length) {
            tbody.replaceChildren(node('tr', {}, node('td', { attrs: { colspan: '6' }, text: '尚無修課紀錄。' })));
            return;
        }
        tbody.replaceChildren(...studentRecords.map(rec => node('tr', {},
            node('td', { text: termLabel(rec.semester) }),
            node('td', {}, node('strong', { text: rec.course_name }), node('span', { className: 'course-meta', text: rec.course_code })),
            node('td', { text: `${rec.course_type === 'required' ? '必修' : '選修'} · ${formatNumber(rec.credits)} 學分` }),
            node('td', { text: rec.grade || '—' }),
            node('td', {}, node('span', { className: `status-pill ${rec.status}`, text: rec.status === 'passed' ? '通過' : '未通過' })),
            node('td', {}, node('div', { className: 'demo-actions' },
                node('button', {
                    className: 'button small', attrs: { type: 'button' }, text: '編輯',
                    on: { click: () => openRecordDialog(rec) },
                }),
                node('button', {
                    className: 'button small danger-button', attrs: { type: 'button' }, text: '刪除',
                    on: {
                        click: () => void run(async () => {
                            const ok = await askConfirm('刪除修課紀錄', `確定刪除「${rec.course_name}（${termLabel(rec.semester)}）」？`, '確認刪除');
                            if (!ok) return;
                            await adminVoidCompletedCourse(rec.id, '管理員移除紀錄', rec.version);
                            await loadStudentRecords(selectedStudent);
                            notice('已刪除修課紀錄。');
                        }),
                    },
                }),
            )),
        )));
    }

    function openRecordDialog(rec = null) {
        editingRecord = rec;
        const f = el('admin-record-form').elements;
        el('admin-record-dialog-title').textContent = rec ? '編輯修課紀錄' : '新增修課紀錄';
        f.course_code.value = rec?.course_code ?? '';
        f.course_name.value = rec?.course_name ?? '';
        f.semester.value = rec?.semester ?? '1142';
        f.credits.value = rec?.credits ?? 2;
        f.course_type.value = rec?.course_type ?? 'required';
        f.course_category.value = rec?.course_category ?? 'major_required';
        f.grade.value = rec?.grade ?? '';
        f.status.value = rec?.status ?? 'passed';
        el('admin-record-error').hidden = true;
        openDialog('admin-record-dialog');
    }

    async function reloadStudents({ force = false } = {}) {
        const q = el('admin-student-search-q').value.trim();
        const cacheKey = `${q}\0${studentPage}`;
        const cached = !force ? studentsCache.get(cacheKey) : null;
        let list;
        let total;
        if (cached && (Date.now() - cached.at) <= TAB_CACHE_TTL_MS) {
            ({ list, total } = cached);
        } else {
            const res = await adminListUsers({ q, role: 'student', page: studentPage, pageSize: PAGE_SIZE });
            list = res.data ?? [];
            total = res.meta?.total ?? list.length;
            studentsCache.set(cacheKey, { list, total, at: Date.now() });
        }
        const tbody = el('admin-student-rows');
        tbody.replaceChildren(...(list.length ? list.map(u => {
            const dept = u.departments ? `${u.departments.department_code} ${u.departments.department_name}` : '未設定';
            return node('tr', {},
                node('td', { text: u.account_id || '—' }),
                node('td', { text: u.full_name || '—' }),
                node('td', { text: `${dept} / ${u.admission_year ? `${u.admission_year}年` : '未設'}` }),
                node('td', {}, node('button', {
                    className: 'button small primary',
                    attrs: { type: 'button' },
                    text: '管理紀錄',
                    on: { click: () => void run(() => loadStudentRecords(u)) },
                })),
            );
        }) : [node('tr', {}, node('td', { attrs: { colspan: '4' }, text: '查無符合條件的學生。' }))]));
        updatePagerUI('admin-student', studentPage, total, list.length);
    }

    async function reloadRequirements({ force = false } = {}) {
        const deptId = el('admin-req-dept-filter').value;
        const cached = !force ? reqCache.get(deptId) : null;
        let rows;
        if (cached && (Date.now() - cached.at) <= TAB_CACHE_TTL_MS) {
            rows = cached.rows;
        } else {
            const { data } = await adminListGraduationRequirements(deptId);
            rows = data ?? [];
            reqCache.set(deptId, { rows, at: Date.now() });
        }
        const tbody = el('admin-req-rows');
        tbody.replaceChildren(...(rows.length ? rows.map(r => {
            const dept = r.departments ? `${r.departments.department_code} ${r.departments.department_name}` : r.department_id;
            return node('tr', {},
                node('td', { text: dept }),
                node('td', { text: `${r.admission_year} 學年度` }),
                node('td', { text: formatNumber(r.required_total) }),
                node('td', { text: `${formatNumber(r.required_mandatory)} / ${formatNumber(r.required_elective)}` }),
                node('td', { text: r.rule_note || '—' }),
                node('td', {}, node('button', {
                    className: 'button small', attrs: { type: 'button' }, text: '編輯',
                    on: { click: () => openRequirementDialog(r) },
                })),
            );
        }) : [node('tr', {}, node('td', { attrs: { colspan: '6' }, text: '尚無畢業門檻資料。' }))]));
    }

    function openRequirementDialog(req = null) {
        editingRequirement = req;
        const f = el('admin-req-form').elements;
        fillDeptOptions(f.department_id, false);
        el('admin-req-dialog-title').textContent = req ? '編輯畢業門檻' : '新增畢業門檻';
        f.department_id.value = req?.department_id ?? (getDepartments()[0]?.id || '');
        f.department_id.disabled = Boolean(req);
        f.admission_year.value = req?.admission_year ?? 114;
        f.admission_year.readOnly = Boolean(req);
        f.required_total.value = req?.required_total ?? 128;
        f.required_mandatory.value = req?.required_mandatory ?? 76;
        f.required_elective.value = req?.required_elective ?? 52;
        f.required_general.value = req?.required_general ?? '';
        f.retake_policy.value = req?.retake_policy ?? 'highest_credits_latest';
        f.rule_note.value = req?.rule_note ?? '';
        el('admin-req-error').hidden = true;
        openDialog('admin-req-dialog');
    }

    async function reloadUsersOnly({ force = false } = {}) {
        const cached = !force ? usersCache.get(userPage) : null;
        let users;
        let total;
        if (cached && (Date.now() - cached.at) <= TAB_CACHE_TTL_MS) {
            ({ users, total } = cached);
        } else {
            const res = await adminListUsers({ page: userPage, pageSize: PAGE_SIZE });
            users = res.data ?? [];
            total = res.meta?.total ?? users.length;
            usersCache.set(userPage, { users, total, at: Date.now() });
        }
        el('admin-all-users-rows').replaceChildren(...(users.length ? users.map(u => node('tr', {},
            node('td', { text: u.account_id || '—' }),
            node('td', { text: u.full_name || '—' }),
            node('td', {}, node('span', { className: `role-tag ${u.role === 'admin' ? 'admin' : ''}`, text: u.role })),
            node('td', { text: u.is_active ? '啟用' : '停用' }),
        )) : [node('tr', {}, node('td', { attrs: { colspan: '4' }, text: '尚無使用者資料。' }))]));
        updatePagerUI('admin-user', userPage, total, users.length);
    }

    async function reloadAuditLogsOnly({ force = false } = {}) {
        const cached = !force ? auditCache.get(auditPage) : null;
        let logs;
        let total;
        if (cached && (Date.now() - cached.at) <= AUDIT_CACHE_TTL_MS) {
            ({ logs, total } = cached);
        } else {
            const res = await adminListAuditLogs(auditPage, PAGE_SIZE);
            logs = res.data ?? [];
            total = res.meta?.total ?? logs.length;
            auditCache.set(auditPage, { logs, total, at: Date.now() });
        }
        el('admin-audit-rows').replaceChildren(...(logs.length ? logs.map(l => node('tr', {},
            node('td', { text: new Date(l.created_at).toLocaleString('zh-TW') }),
            node('td', { text: l.action }),
            node('td', { text: `${l.target_table}:${l.target_id}` }),
            node('td', { text: l.outcome }),
        )) : [node('tr', {}, node('td', { attrs: { colspan: '4' }, text: '尚無稽核紀錄。' }))]));
        updatePagerUI('admin-audit', auditPage, total, logs.length);
    }

    async function reloadUsersAndAudit(options) {
        await Promise.all([reloadUsersOnly(options), reloadAuditLogsOnly(options)]);
    }

    el('admin-student-search-form')?.addEventListener('submit', e => {
        e.preventDefault();
        studentPage = 1;
        void run(() => reloadStudents({ force: true }));
    });
    el('admin-student-prev')?.addEventListener('click', () => {
        if (studentPage > 1) { studentPage -= 1; void run(reloadStudents); }
    });
    el('admin-student-next')?.addEventListener('click', () => {
        studentPage += 1;
        void run(reloadStudents);
    });
    el('admin-user-prev')?.addEventListener('click', () => {
        if (userPage > 1) { userPage -= 1; void run(reloadUsersOnly); }
    });
    el('admin-user-next')?.addEventListener('click', () => {
        userPage += 1;
        void run(reloadUsersOnly);
    });
    el('admin-audit-prev')?.addEventListener('click', () => {
        if (auditPage > 1) { auditPage -= 1; void run(reloadAuditLogsOnly); }
    });
    el('admin-audit-next')?.addEventListener('click', () => {
        auditPage += 1;
        void run(reloadAuditLogsOnly);
    });

    const createStudentForm = el('admin-create-student-form');
    if (createStudentForm) issueFormCsrfToken(createStudentForm);
    el('admin-create-student-btn')?.addEventListener('click', () => {
        const form = el('admin-create-student-form');
        const f = form.elements;
        form.reset();
        issueFormCsrfToken(form);
        fillDeptOptions(f.department_code, true, true);
        el('admin-create-student-error').hidden = true;
        openDialog('admin-create-student-dialog');
    });
    createStudentForm?.addEventListener('submit', e => {
        e.preventDefault();
        const form = e.currentTarget;
        void (async () => {
            try {
                verifyFormCsrfToken(form);
                const f = form.elements;
                await adminCreateStudentAccount({
                    account_id: f.account_id.value.trim(),
                    full_name: f.full_name.value.trim(),
                    password: f.password.value,
                    department_code: f.department_code.value || null,
                    admission_year: f.admission_year.value ? Number(f.admission_year.value) : null,
                });
                el('admin-create-student-dialog').close();
                invalidateMutationCaches({ students: true, users: true });
                await reloadStudents({ force: true });
                notice('已建立學生帳號。');
            } catch (error) {
                el('admin-create-student-error').textContent = error.message;
                el('admin-create-student-error').hidden = false;
            }
        })();
    });

    el('admin-student-profile-form')?.addEventListener('submit', e => {
        e.preventDefault();
        if (!selectedStudent) return;
        const f = e.currentTarget.elements;
        void run(async () => {
            const updated = await adminUpdateStudentProfile(selectedStudent.id, {
                full_name: f.full_name.value.trim(),
                department_id: f.department_id.value || null,
                clear_department: !f.department_id.value,
                admission_year: f.admission_year.value ? Number(f.admission_year.value) : null,
                clear_admission_year: !f.admission_year.value,
                is_active: f.is_active.checked,
                version: selectedStudent.version,
            });
            selectedStudent = { ...selectedStudent, ...updated.data };
            invalidateMutationCaches({ students: true, users: true });
            await reloadStudents({ force: true });
            notice('已更新學生資料。');
        });
    });

    el('admin-add-completed-btn')?.addEventListener('click', () => openRecordDialog(null));
    el('admin-import-transcript-btn')?.addEventListener('click', () => {
        if (!selectedStudent) return;
        el('admin-transcript-csv-form')?.reset();
        el('admin-transcript-csv-error').hidden = true;
        openDialog('admin-import-transcript-dialog');
    });
    el('admin-transcript-csv-form')?.addEventListener('submit', e => {
        e.preventDefault();
        if (!selectedStudent) return;
        void (async () => {
            const errBox = el('admin-transcript-csv-error');
            errBox.hidden = true;
            try {
                const rows = parseTranscriptCsv(el('admin-transcript-csv-text').value);
                for (const row of rows) {
                    await adminAddCompletedCourse(selectedStudent.id, row);
                }
                el('admin-import-transcript-dialog').close();
                await loadStudentRecords(selectedStudent);
                notice(`已批次匯入 ${rows.length} 筆正式修課紀錄。`);
            } catch (error) {
                errBox.textContent = error.message;
                errBox.hidden = false;
            }
        })();
    });

    el('admin-record-form')?.addEventListener('submit', e => {
        e.preventDefault();
        if (!selectedStudent) return;
        void (async () => {
            try {
                const f = e.currentTarget.elements;
                const payload = {
                    course_code: f.course_code.value.trim().toUpperCase(),
                    course_name: f.course_name.value.trim(),
                    semester: f.semester.value.trim(),
                    credits: Number(f.credits.value),
                    course_type: f.course_type.value,
                    course_category: f.course_category.value,
                    grade: f.grade.value.trim(),
                    status: f.status.value,
                };
                if (editingRecord) {
                    payload.version = editingRecord.version;
                    await adminUpdateCompletedCourse(editingRecord.id, payload);
                } else {
                    await adminAddCompletedCourse(selectedStudent.id, payload);
                }
                el('admin-record-dialog').close();
                await loadStudentRecords(selectedStudent);
                notice(editingRecord ? '修課紀錄已更新。' : '已新增修課紀錄。');
            } catch (error) {
                el('admin-record-error').textContent = error.message;
                el('admin-record-error').hidden = false;
            }
        })();
    });

    el('admin-new-req-btn')?.addEventListener('click', () => openRequirementDialog(null));
    el('admin-req-dept-filter')?.addEventListener('change', () => void run(reloadRequirements));
    el('admin-req-form')?.addEventListener('submit', e => {
        e.preventDefault();
        void (async () => {
            try {
                const f = e.currentTarget.elements;
                const payload = {
                    required_total: Number(f.required_total.value),
                    required_mandatory: Number(f.required_mandatory.value),
                    required_elective: Number(f.required_elective.value),
                    required_general: f.required_general.value ? Number(f.required_general.value) : null,
                    retake_policy: f.retake_policy.value,
                    rule_note: f.rule_note.value.trim(),
                };
                if (editingRequirement) {
                    payload.version = editingRequirement.version;
                    await adminUpdateGraduationRequirement(editingRequirement.id, payload);
                } else {
                    payload.department_id = f.department_id.value;
                    payload.admission_year = Number(f.admission_year.value);
                    await adminCreateGraduationRequirement(payload);
                }
                el('admin-req-dialog').close();
                invalidateMutationCaches({ requirements: true });
                await reloadRequirements({ force: true });
                notice('畢業門檻已儲存。');
            } catch (error) {
                el('admin-req-error').textContent = error.message;
                el('admin-req-error').hidden = false;
            }
        })();
    });

    function initDepartmentFilter() {
        const filter = el('admin-req-dept-filter');
        if (!filter) return;
        const cur = filter.value;
        fillDeptOptions(filter, true);
        if (cur) filter.value = cur;
    }

    return {
        initDepartmentFilter,
        reloadStudents,
        reloadRequirements,
        reloadUsersAndAudit,
        resetCache,
    };
}
