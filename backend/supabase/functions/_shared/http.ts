export interface ApiErrorBody {
    error: {
        code: string;
        message: string;
        fields?: Record<string, string>;
    };
    requestId: string;
}

export interface ApiSuccessBody<T = unknown> {
    data: T;
    meta?: Record<string, unknown>;
    requestId: string;
}

const DEFAULT_ORIGINS = [
    'https://132214221.github.io',
    'http://127.0.0.1:8765',
    'http://localhost:8765',
];

export function getAllowedOrigins(envValue?: string): Set<string> {
    const raw = envValue?.trim();
    const list = raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
    return new Set(list);
}

export function buildCorsHeaders(req: Request, allowedOrigins: Set<string>): Record<string, string> {
    const origin = req.headers.get('origin')?.trim() || '';
    const headers: Record<string, string> = {
        'Vary': 'Origin',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Client-Info, Apikey, X-Idempotency-Key',
        'Access-Control-Max-Age': '600',
    };
    if (origin && allowedOrigins.has(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
    }
    return headers;
}

export function isOriginAllowed(req: Request, allowedOrigins: Set<string>): boolean {
    const origin = req.headers.get('origin')?.trim();
    if (!origin) return true;
    return allowedOrigins.has(origin);
}

export function baseSecurityHeaders(isPrivate = true): Record<string, string> {
    return {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': isPrivate ? 'no-store' : 'public, max-age=60',
    };
}

export function jsonOk<T>(
    data: T,
    requestId: string,
    corsHeaders: Record<string, string>,
    options: { status?: number; meta?: Record<string, unknown>; isPrivate?: boolean } = {},
): Response {
    const body: ApiSuccessBody<T> = { data, requestId };
    if (options.meta) body.meta = options.meta;
    return new Response(JSON.stringify(body), {
        status: options.status ?? 200,
        headers: { ...baseSecurityHeaders(options.isPrivate ?? true), ...corsHeaders },
    });
}

export function jsonError(
    status: number,
    code: string,
    message: string,
    requestId: string,
    corsHeaders: Record<string, string>,
    fields?: Record<string, string>,
    extraHeaders: Record<string, string> = {},
): Response {
    const body: ApiErrorBody = {
        error: fields ? { code, message, fields } : { code, message },
        requestId,
    };
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...baseSecurityHeaders(true), ...corsHeaders, ...extraHeaders },
    });
}

export class HttpError extends Error {
    status: number;
    code: string;
    fields?: Record<string, string>;

    constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
        super(message);
        this.status = status;
        this.code = code;
        this.fields = fields;
    }
}

export async function readJsonBody(req: Request, maxBytes = 65_536): Promise<Record<string, unknown>> {
    const lengthHeader = req.headers.get('content-length');
    if (lengthHeader && Number(lengthHeader) > maxBytes) {
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `請求內容超過上限（${maxBytes} bytes）`);
    }
    const text = await req.text();
    const byteLength = new TextEncoder().encode(text).length;
    if (byteLength > maxBytes) {
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `請求內容超過上限（${maxBytes} bytes）`);
    }
    if (!text.trim()) {
        throw new HttpError(400, 'EMPTY_BODY', '請求主體不可為空');
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new HttpError(400, 'INVALID_JSON', '請求主體不是有效的 JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError(400, 'INVALID_BODY_OBJECT', '請求主體必須為 JSON 物件');
    }
    return parsed as Record<string, unknown>;
}

export function mapPgError(error: unknown): HttpError {
    const msg = error && typeof error === 'object' && 'message' in error
        ? String((error as { message: unknown }).message)
        : '';
    const pgCode = error && typeof error === 'object' && 'code' in error
        ? String((error as { code: unknown }).code)
        : '';

    const businessMappings: Array<[string, number, string]> = [
        ['AUTH_INACTIVE:', 403, 'AUTH_INACTIVE'],
        ['FORBIDDEN:', 403, 'FORBIDDEN'],
        ['SELF_DEACTIVATE_FORBIDDEN:', 422, 'SELF_DEACTIVATE_FORBIDDEN'],
        ['COURSE_NOT_FOUND:', 404, 'COURSE_NOT_FOUND'],
        ['TIMETABLE_NOT_FOUND:', 404, 'TIMETABLE_NOT_FOUND'],
        ['SUBMISSION_NOT_FOUND:', 404, 'SUBMISSION_NOT_FOUND'],
        ['RECORD_NOT_FOUND:', 404, 'RECORD_NOT_FOUND'],
        ['USER_NOT_FOUND:', 404, 'USER_NOT_FOUND'],
        ['STUDENT_NOT_FOUND:', 404, 'STUDENT_NOT_FOUND'],
        ['BATCH_NOT_FOUND:', 404, 'BATCH_NOT_FOUND'],
        ['COURSE_CLOSED:', 422, 'COURSE_CLOSED'],
        ['SEMESTER_MISMATCH:', 422, 'SEMESTER_MISMATCH'],
        ['DUPLICATE_COURSE:', 409, 'DUPLICATE_COURSE'],
        ['TIMETABLE_CONFLICT:', 409, 'TIMETABLE_CONFLICT'],
        ['VERSION_CONFLICT:', 409, 'VERSION_CONFLICT'],
        ['ALREADY_REVIEWED:', 409, 'ALREADY_REVIEWED'],
        ['BATCH_NOT_PREVIEW:', 409, 'BATCH_NOT_PREVIEW'],
        ['BATCH_EXPIRED:', 409, 'BATCH_EXPIRED'],
        ['BATCH_HAS_ERRORS:', 422, 'BATCH_HAS_ERRORS'],
        ['CATALOG_REVISION_CHANGED:', 409, 'CATALOG_REVISION_CHANGED'],
        ['REVIEW_NOTE_REQUIRED:', 422, 'REVIEW_NOTE_REQUIRED'],
        ['VOID_REASON_REQUIRED:', 422, 'VOID_REASON_REQUIRED'],
    ];

    for (const [prefix, status, code] of businessMappings) {
        if (msg.includes(prefix)) {
            return new HttpError(status, code, msg.split(prefix)[1].trim() || code);
        }
    }

    if (pgCode === '23505') return new HttpError(409, 'UNIQUE_VIOLATION', '資料重複或已存在相同識別鍵');
    if (pgCode === '23503') return new HttpError(422, 'FOREIGN_KEY_VIOLATION', '關聯資料不存在或仍被引用，無法異動');
    if (pgCode === '23514') return new HttpError(422, 'CONSTRAINT_VIOLATION', '欄位值不符合系統資料規則');
    return new HttpError(500, 'INTERNAL_ERROR', '系統處理失敗，請稍後再試');
}
