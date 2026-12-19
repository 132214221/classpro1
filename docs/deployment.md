# 部署與環境設定手冊（Deployment Guide）

> [!IMPORTANT]
> 本專案不預設或編造任何 Supabase 金鑰。實際上線前請依下列步驟取得貴專案之設定值並注入環境變數與 GitHub Secrets。

## 一、待補充之專案設定清單
| 項目 | 放置位置 | 用途說明 |
|---|---|---|
| `SUPABASE_URL` | GitHub Repo Variable / `.env` | Supabase 專案公開 HTTPS 網址 |
| `SUPABASE_PUBLISHABLE_KEY` | GitHub Repo Variable / `.env` | 前端公開識別金鑰（Publishable / Anon Key） |
| `SUPABASE_PROJECT_REF` | GitHub Repo Variable / `.env` | Supabase CLI 部署目標 Project Ref |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Edge Secret / 本機維運 `.env` | **高機密**伺服器金鑰（嚴禁放入前端） |
| `SUPABASE_ACCESS_TOKEN` | GitHub Secret / 本機 CLI | Supabase CLI 自動部署用 Token |
| `SUPABASE_DB_PASSWORD` | GitHub Secret / 本機 CLI | 資料庫 Migration 執行密碼 |
| `ALLOWED_ORIGINS` | Supabase Edge Secret | 允許跨來源之 GitHub Pages 網域清單 |

## 二、Supabase 資料庫與資料匯入
1. 登入並連結專案：
   ```bash
   supabase login
   supabase link --workdir backend --project-ref <YOUR_PROJECT_REF>
   ```
2. 推送 Migrations（建立 Schema、RLS、觸發器與交易式 RPC）：
   ```bash
   supabase db push --workdir backend
   ```
3. 匯入 75 個系所與示範可調整畢業門檻：
   ```bash
   psql "$SUPABASE_DB_URL" -f database/seed.sql
   ```
4. 從 `課程查詢.xlsx` 轉換並匯入全部 8,875 筆去敏課程（自動排除教師、修課人數等 13 欄敏感資料）：
   ```bash
   node scripts/import-course-workbook.mjs --sql 課程查詢.xlsx database/generated/seed-courses.sql
   psql "$SUPABASE_DB_URL" -f database/generated/seed-courses.sql
   ```

## 三、部署 Supabase Edge Functions 與 Secrets
```bash
supabase secrets set --workdir backend \
  SUPABASE_SERVICE_ROLE_KEY="<YOUR_SERVICE_ROLE_KEY>" \
  ALLOWED_ORIGINS="https://132214221.github.io,http://127.0.0.1:8765"

supabase functions deploy auth-login --workdir backend --no-verify-jwt
supabase functions deploy courses --workdir backend --no-verify-jwt
supabase functions deploy favorites --workdir backend --no-verify-jwt
supabase functions deploy timetables --workdir backend --no-verify-jwt
supabase functions deploy completed-courses --workdir backend --no-verify-jwt
supabase functions deploy graduation-progress --workdir backend --no-verify-jwt
supabase functions deploy admin --workdir backend --no-verify-jwt
```

## 四、建立示範帳號（安全注入密碼）
```bash
SUPABASE_URL="https://<REF>.supabase.co" \
SUPABASE_SERVICE_ROLE_KEY="<YOUR_SERVICE_ROLE_KEY>" \
DEMO_STUDENT_EMAIL="student.demo@example.edu.tw" \
DEMO_STUDENT_PASSWORD="<StrongStudentPass123!>" \
DEMO_ADMIN_EMAIL="admin.demo@example.edu.tw" \
DEMO_ADMIN_PASSWORD="<StrongAdminPass123!>" \
node scripts/create-demo-accounts.mjs
```

## 五、GitHub Pages 自動部署與安全標頭說明
1. 在 GitHub Repository Settings → **Secrets and variables** → **Actions** 設定：
   - Variables：`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`SUPABASE_PROJECT_REF`
   - Secrets：`SUPABASE_ACCESS_TOKEN`、`SUPABASE_DB_PASSWORD`
2. Settings → **Pages** → Build and deployment 選擇 **GitHub Actions**。
3. 推送到 `main` 後，`.github/workflows/deploy.yml` 會透過 `scripts/build-pages.mjs` 僅打包白名單前端檔案並執行 `scripts/verify-pages-artifact.mjs` 檢查無敏感檔或 `.xlsx` 後部署。
4. **CSP 注意事項**：本專案已在 HTML 內建嚴格 Meta CSP (`script-src 'self'`, `style-src 'self'`, `object-src 'none'`)。因 GitHub Pages 無法自訂 HTTP 回應標頭（Meta CSP 無法強制 `frame-ancestors`），若正式營運需強制防嵌框 HTTP 標頭，建議於前方掛載支援自訂標頭之反向代理（如 Cloudflare）。
