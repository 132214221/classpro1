// 前端公開設定預設檔（正式部署時由 scripts/build-pages.mjs 從環境變數注入公開識別值）
// 注意：這裡只存放可公開的 SUPABASE_URL 與 SUPABASE_PUBLISHABLE_KEY，絕不存放任何 Service Role Key 或密碼
export const APP_CONFIG = Object.freeze({
    supabaseUrl: '',
    supabasePublishableKey: '',
    apiBaseUrl: '',
    environment: 'development',
});
