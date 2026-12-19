import { createClient } from '@supabase/supabase-js';
import { createEdgeHandler, getEnv, serveIfDeno } from '../_shared/edge-runner.ts';
import { HttpError, jsonOk, readJsonBody } from '../_shared/http.ts';
import { getServiceClient } from '../_shared/supabase-adapter.ts';
import { assertNoUnknownKeys, escapeLikePattern, requireText } from '../_shared/validation.ts';

export interface LoginResult {
    session: {
        access_token: string;
        refresh_token: string;
        expires_in: number;
        token_type: string;
    };
    user: {
        id: string;
        account_id: string | null;
        email: string;
        full_name: string;
        role: 'student' | 'admin';
        department_id?: string | null;
        admission_year?: number | null;
        is_active?: boolean;
        version?: number;
        department?: { id: string; department_code: string; department_name: string } | null;
    };
}

export interface AuthLoginService {
    loginWithIdentifier(identifier: string, password: string): Promise<LoginResult | null>;
}

const LOGIN_KEYS = new Set(['identifier', 'password']);
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9_.-]{4,32}$/u;

function createSupabaseAuthLoginService(): AuthLoginService {
    return {
        async loginWithIdentifier(identifier, password) {
            const serviceClient = getServiceClient();
            const clean = identifier.trim();
            // 本系統僅支援學號／管理員帳號登入，不支援使用電子郵件
            if (clean.includes('@') || !ACCOUNT_ID_PATTERN.test(clean)) {
                return null;
            }

            const escaped = escapeLikePattern(clean);
            const { data: profile, error: profErr } = await serviceClient
                .from('profiles')
                .select('id, email, account_id, full_name, role, department_id, admission_year, is_active, version, departments(id, department_code, department_name)')
                .ilike('account_id', escaped)
                .maybeSingle();
            if (profErr) throw profErr;
            if (!profile || !profile.is_active || !profile.email) {
                return null;
            }

            const url = getEnv('SUPABASE_URL')?.trim();
            const anonKey = (getEnv('SUPABASE_ANON_KEY') || getEnv('SUPABASE_PUBLISHABLE_KEY'))?.trim();
            if (!url || !anonKey) {
                throw new HttpError(500, 'SERVER_CONFIG_MISSING', '後端尚未設定 SUPABASE_URL 或公開驗證金鑰');
            }

            const authClient = createClient(url, anonKey, {
                auth: { autoRefreshToken: false, persistSession: false },
            });
            const { data, error } = await authClient.auth.signInWithPassword({
                email: String(profile.email),
                password,
            });
            if (error || !data?.session) {
                return null;
            }

            const dept = profile.departments as { id: string; department_code: string; department_name: string } | null;
            return {
                session: {
                    access_token: data.session.access_token,
                    refresh_token: data.session.refresh_token,
                    expires_in: data.session.expires_in,
                    token_type: data.session.token_type,
                },
                user: {
                    id: String(profile.id),
                    account_id: profile.account_id ? String(profile.account_id) : null,
                    email: String(profile.email),
                    full_name: String(profile.full_name ?? ''),
                    role: profile.role === 'admin' ? 'admin' : 'student',
                    department_id: profile.department_id ? String(profile.department_id) : null,
                    admission_year: profile.admission_year != null ? Number(profile.admission_year) : null,
                    is_active: Boolean(profile.is_active),
                    version: Number(profile.version ?? 1),
                    department: dept ?? null,
                },
            };
        },
    };
}

export function createAuthLoginHandler(service: AuthLoginService = createSupabaseAuthLoginService()) {
    return createEdgeHandler(async (req, requestId, corsHeaders) => {
        if (req.method !== 'POST') {
            throw new HttpError(405, 'METHOD_NOT_ALLOWED', '登入端點僅支援 POST 請求');
        }
        const body = await readJsonBody(req);
        assertNoUnknownKeys(body, LOGIN_KEYS, '登入請求');
        const identifier = requireText(body.identifier, '學號／帳號', 3, 254);
        const password = typeof body.password === 'string' ? body.password : '';
        if (!password || password.length > 128) {
            throw new HttpError(422, 'INVALID_PASSWORD', '請輸入有效密碼');
        }

        const result = await service.loginWithIdentifier(identifier, password);
        if (!result) {
            throw new HttpError(401, 'INVALID_CREDENTIALS', '學號／帳號或密碼錯誤');
        }

        return jsonOk(result, requestId, corsHeaders);
    }, { rateLimitScope: 'auth-login', maxRequestsPerMinute: 30 });
}

serveIfDeno(createAuthLoginHandler());
