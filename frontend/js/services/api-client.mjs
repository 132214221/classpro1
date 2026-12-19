import { APP_CONFIG } from '../config.js';
import { getAccessToken, isSupabaseConfigured } from './auth-service.mjs';

export class ApiError extends Error {
    constructor(status, code, message, fields = null, requestId = '') {
        super(message);
        this.status = status;
        this.code = code;
        this.fields = fields;
        this.requestId = requestId;
    }
}

export async function apiRequest(path, options = {}) {
    if (!isSupabaseConfigured()) {
        throw new ApiError(503, 'NOT_CONFIGURED', '系統尚未設定後端 API 連線（請依部署文件設定 SUPABASE_URL 與公開金鑰）。');
    }

    const {
        method = 'GET',
        body,
        requireAuth = false,
        signal,
        headers: extraHeaders = {},
    } = options;

    const headers = {
        Accept: 'application/json',
        ...extraHeaders,
    };

    const token = await getAccessToken();
    if (requireAuth && !token) {
        throw new ApiError(401, 'UNAUTHORIZED', '請先登入系統後再進行此操作。');
    }
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    let payload;
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    }

    const base = APP_CONFIG.apiBaseUrl.replace(/\/+$/u, '');
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const response = await fetch(`${base}${cleanPath}`, {
        method,
        headers,
        body: payload,
        signal,
    });

    let parsed = null;
    try {
        parsed = await response.json();
    } catch {
        parsed = null;
    }

    if (!response.ok) {
        const err = parsed?.error;
        throw new ApiError(
            response.status,
            err?.code || `HTTP_${response.status}`,
            err?.message || `請求失敗（HTTP ${response.status}）`,
            err?.fields || null,
            parsed?.requestId || '',
        );
    }

    return {
        data: parsed?.data,
        meta: parsed?.meta ?? {},
        requestId: parsed?.requestId ?? '',
    };
}
