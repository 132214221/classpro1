export interface CompletedCourseRow {
    id: string;
    user_id: string;
    course_id: string | null;
    subject_id: string;
    course_code: string;
    course_name: string;
    semester: string;
    attempt_key: string;
    credits: number | string;
    course_type: 'required' | 'elective';
    course_category: string;
    grade: string;
    status: 'passed' | 'failed';
    source_submission_id?: string | null;
    voided_at?: string | null;
    created_at?: string;
    updated_at?: string;
}

export interface GraduationRequirementRow {
    id: string;
    department_id: string;
    admission_year: number;
    required_total: number | string;
    required_mandatory: number | string;
    required_elective: number | string;
    required_general?: number | string | null;
    required_university_mandatory?: number | string | null;
    required_department_mandatory?: number | string | null;
    required_professional_elective?: number | string | null;
    retake_policy?: 'highest_credits_latest' | 'latest_passed' | 'first_passed';
    extra_rules?: Record<string, unknown>;
    rule_note?: string;
}

export interface GraduationProgressResult {
    isOfficialAudit: false;
    disclaimer: string;
    hasRequirement: boolean;
    missingProfileContext: string[];
    requirement: {
        id: string;
        department_id: string;
        admission_year: number;
        retake_policy: string;
        rule_note: string;
        required_total: number;
        required_mandatory: number;
        required_elective: number;
        required_general: number | null;
        required_university_mandatory: number | null;
        required_department_mandatory: number | null;
        required_professional_elective: number | null;
    } | null;
    summary: {
        earned_total: number;
        required_total: number | null;
        remaining_total: number | null;
        progress_percent: number | null;
        earned_mandatory: number;
        required_mandatory: number | null;
        remaining_mandatory: number | null;
        mandatory_percent: number | null;
        earned_elective: number;
        required_elective: number | null;
        remaining_elective: number | null;
        elective_percent: number | null;
        earned_general: number;
        earned_university_mandatory: number;
        earned_department_mandatory: number;
        earned_professional_elective: number;
        passed_record_count: number;
        counted_subject_count: number;
        excluded_retake_count: number;
        failed_record_count: number;
    };
    records: Array<CompletedCourseRow & {
        numeric_credits: number;
        counting_status: 'counted' | 'excluded_retake' | 'excluded_failed';
        counting_reason: string;
    }>;
}

const toCents = (val: number | string | null | undefined): number => {
    if (val === null || val === undefined || val === '') return 0;
    const n = Number(val);
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

const fromCents = (cents: number): number => Math.round(cents) / 100;

function pickPreferredAttempt(
    candidates: CompletedCourseRow[],
    policy: 'highest_credits_latest' | 'latest_passed' | 'first_passed',
): CompletedCourseRow {
    const sorted = [...candidates].sort((a, b) => {
        if (policy === 'first_passed') {
            const semCmp = a.semester.localeCompare(b.semester);
            if (semCmp !== 0) return semCmp;
            return a.id.localeCompare(b.id);
        }
        if (policy === 'latest_passed') {
            const semCmp = b.semester.localeCompare(a.semester);
            if (semCmp !== 0) return semCmp;
            return b.id.localeCompare(a.id);
        }
        // Default: highest_credits_latest (採通過且最高學分；同分取最新學期，再取穩定 ID)
        const credDiff = toCents(b.credits) - toCents(a.credits);
        if (credDiff !== 0) return credDiff;
        const semCmp = b.semester.localeCompare(a.semester);
        if (semCmp !== 0) return semCmp;
        return b.id.localeCompare(a.id);
    });
    return sorted[0];
}

function calcPercent(earnedCents: number, requiredCents: number): number {
    if (requiredCents <= 0) return 100;
    return Math.min(100, Math.round((earnedCents / requiredCents) * 1000) / 10);
}

/**
 * 後端畢業學分估算核心演算法：
 * 1. 僅計算未作廢且 status === 'passed' 之正式紀錄（completed_courses）。
 * 2. failed 紀錄、學生待審/退回申報皆不計入已取得學分。
 * 3. 同一門課（以 subject_id 識別）重複修習時，依設定之 retake_policy 僅採計 1 次，避免重複計入畢業學分。
 * 4. 必修與選修分開統計，且尚缺少學分永不小於 0。
 * 5. 明確標示「畢業進度估算」，絕不宣稱為學校官方畢業資格審核結果。
 */
export function calculateGraduationProgress(params: {
    departmentId: string | null;
    admissionYear: number | null;
    requirement: GraduationRequirementRow | null;
    completedCourses: CompletedCourseRow[];
}): GraduationProgressResult {
    const { departmentId, admissionYear, requirement, completedCourses } = params;
    const missingProfileContext: string[] = [];
    if (!departmentId) missingProfileContext.push('尚未設定／確認所屬系所');
    if (!admissionYear) missingProfileContext.push('尚未設定／確認入學年度');

    const policy = requirement?.retake_policy ?? 'highest_credits_latest';
    const activeRecords = completedCourses.filter(r => !r.voided_at);
    const passedBySubject = new Map<string, CompletedCourseRow[]>();

    for (const rec of activeRecords) {
        if (rec.status !== 'passed') continue;
        const key = rec.subject_id || `${rec.course_code}:${rec.course_name}`;
        const list = passedBySubject.get(key) ?? [];
        list.push(rec);
        passedBySubject.set(key, list);
    }

    const countedIds = new Set<string>();
    for (const group of passedBySubject.values()) {
        const winner = pickPreferredAttempt(group, policy);
        countedIds.add(winner.id);
    }

    let earnedTotalCents = 0;
    let earnedMandCents = 0;
    let earnedElecCents = 0;
    let earnedGeneralCents = 0;
    let earnedUniMandCents = 0;
    let earnedDeptMandCents = 0;
    let earnedProfElecCents = 0;
    let passedCount = 0;
    let excludedRetakeCount = 0;
    let failedCount = 0;

    const annotatedRecords = activeRecords.map(rec => {
        const cents = toCents(rec.credits);
        if (rec.status !== 'passed') {
            failedCount += 1;
            return {
                ...rec,
                numeric_credits: fromCents(cents),
                counting_status: 'excluded_failed' as const,
                counting_reason: '不及格不計入已取得學分',
            };
        }
        passedCount += 1;
        if (!countedIds.has(rec.id)) {
            excludedRetakeCount += 1;
            return {
                ...rec,
                numeric_credits: fromCents(cents),
                counting_status: 'excluded_retake' as const,
                counting_reason: '同科目重修重複紀錄，依規則不重複採計學分',
            };
        }

        earnedTotalCents += cents;
        if (rec.course_type === 'required') earnedMandCents += cents;
        else earnedElecCents += cents;

        if (['general_required', 'general_elective'].includes(rec.course_category)) {
            earnedGeneralCents += cents;
        }
        if (rec.course_category === 'university_mandatory') {
            earnedUniMandCents += cents;
        }
        if (['department_mandatory', 'major_required'].includes(rec.course_category)) {
            earnedDeptMandCents += cents;
        }
        if (rec.course_category === 'major_elective') {
            earnedProfElecCents += cents;
        }

        return {
            ...rec,
            numeric_credits: fromCents(cents),
            counting_status: 'counted' as const,
            counting_reason: '已通過並計入畢業學分估算',
        };
    });

    const reqTotalCents = requirement ? toCents(requirement.required_total) : null;
    const reqMandCents = requirement ? toCents(requirement.required_mandatory) : null;
    const reqElecCents = requirement ? toCents(requirement.required_elective) : null;

    return {
        isOfficialAudit: false,
        disclaimer: '畢業進度估算（依後端正式紀錄與系所門檻試算，非學校正式畢業資格審核結果）',
        hasRequirement: Boolean(requirement),
        missingProfileContext,
        requirement: requirement
            ? {
                id: requirement.id,
                department_id: requirement.department_id,
                admission_year: requirement.admission_year,
                retake_policy: policy,
                rule_note: requirement.rule_note ?? '',
                required_total: fromCents(reqTotalCents!),
                required_mandatory: fromCents(reqMandCents!),
                required_elective: fromCents(reqElecCents!),
                required_general: requirement.required_general != null ? fromCents(toCents(requirement.required_general)) : null,
                required_university_mandatory: requirement.required_university_mandatory != null
                    ? fromCents(toCents(requirement.required_university_mandatory))
                    : null,
                required_department_mandatory: requirement.required_department_mandatory != null
                    ? fromCents(toCents(requirement.required_department_mandatory))
                    : null,
                required_professional_elective: requirement.required_professional_elective != null
                    ? fromCents(toCents(requirement.required_professional_elective))
                    : null,
            }
            : null,
        summary: {
            earned_total: fromCents(earnedTotalCents),
            required_total: reqTotalCents != null ? fromCents(reqTotalCents) : null,
            remaining_total: reqTotalCents != null ? fromCents(Math.max(0, reqTotalCents - earnedTotalCents)) : null,
            progress_percent: reqTotalCents != null ? calcPercent(earnedTotalCents, reqTotalCents) : null,
            earned_mandatory: fromCents(earnedMandCents),
            required_mandatory: reqMandCents != null ? fromCents(reqMandCents) : null,
            remaining_mandatory: reqMandCents != null ? fromCents(Math.max(0, reqMandCents - earnedMandCents)) : null,
            mandatory_percent: reqMandCents != null ? calcPercent(earnedMandCents, reqMandCents) : null,
            earned_elective: fromCents(earnedElecCents),
            required_elective: reqElecCents != null ? fromCents(reqElecCents) : null,
            remaining_elective: reqElecCents != null ? fromCents(Math.max(0, reqElecCents - earnedElecCents)) : null,
            elective_percent: reqElecCents != null ? calcPercent(earnedElecCents, reqElecCents) : null,
            earned_general: fromCents(earnedGeneralCents),
            earned_university_mandatory: fromCents(earnedUniMandCents),
            earned_department_mandatory: fromCents(earnedDeptMandCents),
            earned_professional_elective: fromCents(earnedProfElecCents),
            passed_record_count: passedCount,
            counted_subject_count: countedIds.size,
            excluded_retake_count: excludedRetakeCount,
            failed_record_count: failedCount,
        },
        records: annotatedRecords,
    };
}
