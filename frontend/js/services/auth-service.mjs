import { APP_CONFIG } from '../config.js';

const ALLOWED_REDIRECT_HASHES = new Set(['#student', '#schedule', '#favorites', '#credits', '#admin']);
let clientInstance = null;

export function isSupabaseConfigured() {
    return Boolean(APP_CONFIG.supabaseUrl && APP_CONFIG.supabasePublishableKey && APP_CONFIG.apiBaseUrl);
}

export function getSupabaseClient() {
    if (!isSupabaseConfigured()) {
        throw new Error('系統尚未設定後端連線參數。');
    }
    if (clientInstance) return clientInstance;
    const sdk = globalThis.supabase;
    if (!sdk?.createClient) {
        throw new Error('登入元件尚未載入，請重新整理頁面。');
    }
    clientInstance = sdk.createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabasePublishableKey, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
        },
    });
    return clientInstance;
}

export function sanitizeRedirectHash(raw) {
    const hash = String(raw ?? '').trim();
    const normalized = hash.startsWith('#') ? hash : `#${hash}`;
    return ALLOWED_REDIRECT_HASHES.has(normalized) ? normalized : '#student';
}

export async function signInWithAccountId({ identifier, password }) {
    const accountId = String(identifier ?? '').trim();
    if (!accountId || accountId.includes('@')) {
        throw new Error('請輸入學號或管理員帳號（不支援使用電子郵件）。');
    }
    if (!/^[A-Za-z0-9_.-]{4,32}$/u.test(accountId)) {
        throw new Error('帳號格式不正確。');
    }

    const client = getSupabaseClient();
    const base = APP_CONFIG.apiBaseUrl.replace(/\/+$/u, '');
    const res = await fetch(`${base}/auth-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ identifier: accountId, password: String(password) }),
    });
    let payload = null;
    try {
        payload = await res.json();
    } catch {
        payload = null;
    }
    if (!res.ok || !payload?.data?.session) {
        throw new Error(payload?.error?.message || '學號／帳號或密碼錯誤。');
    }

    const { access_token, refresh_token } = payload.data.session;
    const { data, error } = await client.auth.setSession({ access_token, refresh_token });
    if (error) throw new Error('登入工作階段建立失敗，請重試。');
    return { ...data, userProfile: payload.data.user };
}

export async function signOutUser() {
    if (!isSupabaseConfigured()) return;
    const client = getSupabaseClient();
    const { error } = await client.auth.signOut();
    if (error) throw new Error(error.message || '登出失敗');
}

export async function getAccessToken() {
    if (!isSupabaseConfigured()) return null;
    const client = getSupabaseClient();
    const { data } = await client.auth.getSession();
    return data?.session?.access_token ?? null;
}

export function subscribeAuthChanges(callback) {
    if (!isSupabaseConfigured()) return () => {};
    const client = getSupabaseClient();
    const { data } = client.auth.onAuthStateChange((event, session) => {
        callback(event, session);
    });
    return () => data.subscription.unsubscribe();
}
