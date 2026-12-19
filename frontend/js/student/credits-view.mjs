import { el, formatNumber, node, termLabel } from '../core/dom.mjs';
import { fetchGraduationProgress } from '../services/student-service.mjs';

const CATEGORY_LABELS = Object.freeze({
    general_required: '通識必修',
    university_mandatory: '校訂必修',
    department_mandatory: '系訂必修',
    major_required: '專業必修',
    general_elective: '通識選修',
    major_elective: '專業選修',
    other: '操行／其他',
});

const COUNT_STATUS_LABELS = Object.freeze({
    counted: { text: '採計', cls: 'counted' },
    excluded_retake: { text: '重修未重複計', cls: 'excluded_retake' },
    excluded_failed: { text: '未通過', cls: 'excluded_failed' },
});

function buildStatCard(title, earned, required, remaining, percent) {
    const hasGoal = required !== null && required !== undefined;
    const pctText = hasGoal ? `${formatNumber(percent)}%` : '尚未設定';
    const progressEl = node('progress', {
        className: 'credit-progress',
        attrs: {
            value: hasGoal ? Math.min(earned, required) : 0,
            max: hasGoal && required > 0 ? required : 100,
        },
    });
    return node('article', { className: 'credit-stat-card' },
        node('h3', { text: title }),
        node('div', { className: 'credit-stat-numbers' },
            node('strong', { text: formatNumber(earned) }),
            node('span', { text: hasGoal ? `/ ${formatNumber(required)} 學分` : '學分' }),
        ),
        progressEl,
        node('div', { className: 'credit-stat-meta' },
            node('span', { text: hasGoal ? `尚缺 ${formatNumber(remaining)} 學分` : '尚未設定門檻' }),
            node('strong', { text: pctText }),
        ),
    );
}

function buildBreakdownChart(summary, hasRequirement) {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const totalGoal = hasRequirement && summary.required_total > 0
        ? summary.required_total
        : Math.max(summary.earned_total, 1);
    const mandPct = Math.min(100, (summary.earned_mandatory / totalGoal) * 100);
    const elecPct = Math.min(100 - mandPct, (summary.earned_elective / totalGoal) * 100);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'credit-chart-svg');
    svg.setAttribute('viewBox', '0 0 100 10');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '必修與選修學分組成圖表');

    const rectMand = document.createElementNS(SVG_NS, 'rect');
    rectMand.setAttribute('class', 'bar-mandatory');
    rectMand.setAttribute('x', '0');
    rectMand.setAttribute('y', '0');
    rectMand.setAttribute('width', mandPct.toFixed(2));
    rectMand.setAttribute('height', '10');

    const rectElec = document.createElementNS(SVG_NS, 'rect');
    rectElec.setAttribute('class', 'bar-elective');
    rectElec.setAttribute('x', mandPct.toFixed(2));
    rectElec.setAttribute('y', '0');
    rectElec.setAttribute('width', elecPct.toFixed(2));
    rectElec.setAttribute('height', '10');

    svg.append(rectMand, rectElec);

    const legend = node('div', { className: 'credit-chart-legend' },
        node('span', {},
            node('span', { className: 'legend-dot mandatory' }),
            document.createTextNode(`必修：${formatNumber(summary.earned_mandatory)} 學分`),
        ),
        node('span', {},
            node('span', { className: 'legend-dot elective' }),
            document.createTextNode(`選修：${formatNumber(summary.earned_elective)} 學分`),
        ),
        node('span', {},
            node('span', { className: 'legend-dot remaining' }),
            document.createTextNode(hasRequirement ? `尚缺：${formatNumber(summary.remaining_total)} 學分` : '門檻尚未設定'),
        ),
    );

    return node('div', { className: 'credit-chart-wrap' }, svg, legend);
}

function summarizeBySemester(records) {
    const groups = new Map();
    for (const r of records) {
        const entry = groups.get(r.semester) ?? { semester: r.semester, credits: 0, weightedSum: 0, weightCredits: 0 };
        if (r.counting_status === 'counted') {
            entry.credits += r.numeric_credits;
            const score = Number(r.grade);
            if (r.numeric_credits > 0 && Number.isFinite(score)) {
                entry.weightedSum += score * r.numeric_credits;
                entry.weightCredits += r.numeric_credits;
            }
        }
        groups.set(r.semester, entry);
    }
    return [...groups.values()].sort((a, b) => a.semester.localeCompare(b.semester));
}

export function bindCreditsView() {
    let progressData = null;

    function render() {
        const container = el('credits-dashboard');
        if (!container || !progressData) return;

        const { profile, summary, hasRequirement, missingProfileContext, records } = progressData;
        const deptText = profile.department_name
            ? `${profile.department_code} ${profile.department_name}`
            : '系所未設定';
        const yearText = profile.admission_year ? `${profile.admission_year} 學年度入學` : '入學年度未設定';

        const headerStrip = node('div', { className: 'notice credit-disclaimer' },
            node('strong', { text: '畢業進度估算' }),
            node('span', { text: `${deptText} · ${yearText}（進度僅供參考，實際資格以教務處審核為準）` }),
        );

        const blocks = [headerStrip];
        if (!hasRequirement) {
            blocks.push(node('p', {
                className: 'notice pending',
                text: missingProfileContext?.length
                    ? `尚未設定門檻：${missingProfileContext.join('、')}`
                    : '尚未設定該系所入學年度之畢業門檻',
            }));
        }

        blocks.push(node('div', { className: 'credit-cards-grid' },
            buildStatCard('總學分進度', summary.earned_total, summary.required_total, summary.remaining_total, summary.progress_percent),
            buildStatCard('必修學分', summary.earned_mandatory, summary.required_mandatory, summary.remaining_mandatory, summary.mandatory_percent),
            buildStatCard('選修學分', summary.earned_elective, summary.required_elective, summary.remaining_elective, summary.elective_percent),
        ));
        blocks.push(buildBreakdownChart(summary, hasRequirement));

        const semesterSummaries = summarizeBySemester(records);
        if (semesterSummaries.length) {
            blocks.push(node('div', { className: 'credit-panel' },
                node('h2', { text: '各學期實得學分與平均成績' }),
                node('div', { className: 'demo-table-wrap' },
                    node('table', { className: 'demo-table' },
                        node('thead', {},
                            node('tr', {},
                                node('th', { attrs: { scope: 'col' }, text: '學年／學期' }),
                                node('th', { attrs: { scope: 'col' }, text: '實得學分' }),
                                node('th', { attrs: { scope: 'col' }, text: '學期平均成績' }),
                            ),
                        ),
                        node('tbody', {}, ...semesterSummaries.map(s => {
                            const avg = s.weightCredits > 0 ? (s.weightedSum / s.weightCredits).toFixed(2) : '—';
                            return node('tr', {},
                                node('td', { text: termLabel(s.semester) }),
                                node('td', { text: formatNumber(s.credits) }),
                                node('td', { text: avg }),
                            );
                        })),
                    ),
                ),
            ));
        }

        const officialRows = records.length
            ? records.map(r => {
                const countInfo = COUNT_STATUS_LABELS[r.counting_status] ?? { text: r.counting_status, cls: '' };
                const statusInfo = r.status === 'passed' ? { text: '通過', cls: 'passed' } : { text: '未通過', cls: 'failed' };
                return node('tr', {},
                    node('td', { text: termLabel(r.semester) }),
                    node('td', {}, node('strong', { text: r.course_name }), node('span', { className: 'course-meta', text: r.course_code })),
                    node('td', { text: `${r.course_type === 'required' ? '必修' : '選修'} · ${CATEGORY_LABELS[r.course_category] ?? r.course_category}` }),
                    node('td', { className: 'number', text: formatNumber(r.numeric_credits) }),
                    node('td', { text: r.grade || '—' }),
                    node('td', {}, node('span', { className: `status-pill ${statusInfo.cls}`, text: statusInfo.text })),
                    node('td', {}, node('span', { className: `status-pill ${countInfo.cls}`, text: countInfo.text })),
                );
            })
            : [node('tr', {}, node('td', { attrs: { colspan: '7' }, text: '尚無歷年修課紀錄。' }))];

        blocks.push(node('div', { className: 'credit-panel' },
            node('h2', { text: `歷年修課紀錄（共 ${records.length} 筆）` }),
            node('div', { className: 'demo-table-wrap' },
                node('table', { className: 'demo-table' },
                    node('thead', {},
                        node('tr', {},
                            node('th', { attrs: { scope: 'col' }, text: '學期' }),
                            node('th', { attrs: { scope: 'col' }, text: '課程名稱／代碼' }),
                            node('th', { attrs: { scope: 'col' }, text: '修別／分類' }),
                            node('th', { attrs: { scope: 'col' }, text: '學分' }),
                            node('th', { attrs: { scope: 'col' }, text: '成績' }),
                            node('th', { attrs: { scope: 'col' }, text: '狀態' }),
                            node('th', { attrs: { scope: 'col' }, text: '採計' }),
                        ),
                    ),
                    node('tbody', {}, ...officialRows),
                ),
            ),
        ));

        container.replaceChildren(...blocks);
    }

    async function reload() {
        progressData = await fetchGraduationProgress();
        render();
    }

    function clearState() {
        progressData = null;
        el('credits-dashboard')?.replaceChildren();
    }

    return {
        reload,
        clearState,
        hasData: () => Boolean(progressData),
        render,
    };
}
