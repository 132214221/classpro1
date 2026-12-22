# 部署與環境設定手冊（Deployment Guide）

> [!IMPORTANT]
> 本專案不預設或編造任何 Supabase 金鑰。實際上線前請依下列步驟取得貴專案之設定值並注入環境變數與 GitHub Secrets。

## 一、待補充之專案設定清單
| 項目 | 放置位置 | 用途說明 |
|---|---|---|
| `SUPABASE_URL` | GitHub Repo Variable / `.env` | Supabase 專案公開 HTTPS 網址 |
| `SUPABASE_PUBLISHABLE_KEY` | GitHub Repo Variable / `.env` | 前端公開識別金鑰（Publishable / Anon Key） |
| `SUPABASE_PROJECT_REF` | GitHub Repo Variable / `.env` | Supabase CLI 部署目標 Project Ref |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase 平台自動注入 Edge Functions / 本機維運 `.env` | **高機密**伺服器金鑰（嚴禁放入前端與 Git） |
| `SUPABASE_ACCESS_TOKEN` | GitHub Secret / 本機 CLI | Supabase CLI 自動部署用 Token |
| `SUPABASE_DB_PASSWORD` | GitHub Secret / 本機 CLI | 資料庫 Migration 執行密碼 |
| `ALLOWED_ORIGINS` | Supabase Edge Secret | 允許跨來源之 GitHub Pages 網域清單 |

## 二、Supabase 資料庫與資料匯入
1. 推送 Migrations（建立 Schema、RLS、觸發器、交易式 RPC 與 75 系所／畢業門檻基準，或改於 Supabase Dashboard SQL Editor 依序執行 `database/schema.sql`、`database/policies.sql`、`database/seed.sql`）：
   ```bash
   npx --yes supabase db push --workdir backend --remote="<YOUR_PROJECT_REF>" --yes
   ```
2. 備妥 `.env`（或設定環境變數）後，從外層 `../課程查詢.xlsx` 轉換並匯入全部 8,875 筆完整 32 欄課程（含教師、上課人數、課表備註、中英文摘要與舊碼欄位）：
   ```bash
   node scripts/sync-courses-to-supabase.mjs ../課程查詢.xlsx
   ```

## 三、部署 Supabase Edge Functions 與 Secrets
*(註：`SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY` 由 Supabase 平台自動注入，只需設定 `ALLOWED_ORIGINS`。請將 `<YOUR_PROJECT_REF>` 與 `<YOUR_GITHUB_USERNAME>` 替換成自己的設定；注意 `ALLOWED_ORIGINS` 僅填寫 origin，不含 `/repo/` 路徑。)*
```bash
npx --yes supabase secrets set --yes --workdir backend --remote="<YOUR_PROJECT_REF>" \
  ALLOWED_ORIGINS="https://<YOUR_GITHUB_USERNAME>.github.io,http://127.0.0.1:8765,http://localhost:8765"

for fn in auth-login courses favorites timetables completed-courses graduation-progress admin; do
  npx --yes supabase functions deploy "$fn" --yes --workdir backend --remote="<YOUR_PROJECT_REF>" --no-verify-jwt
done
```

## 四、建立系統帳號與匯入學生修課紀錄（安全注入密碼）
將 `.env` 填入 `SUPABASE_URL` 與 `SUPABASE_SERVICE_ROLE_KEY` 後，執行（腳本會自動讀取 `.env`）：
```bash
DEMO_STUDENT_EMAIL="113214001@student.classpro.local" \
DEMO_STUDENT_ACCOUNT_ID="113214001" \
DEMO_STUDENT_PASSWORD="<StrongStudentPass123!>" \
DEMO_ADMIN_EMAIL="adm_classpro@admin.classpro.local" \
DEMO_ADMIN_ACCOUNT_ID="adm_classpro" \
DEMO_ADMIN_PASSWORD="<StrongAdminPass123!>" \
node scripts/create-demo-accounts.mjs

STUDENT_ACCOUNT_ID="113214001" \
ADMIN_ACCOUNT_ID="adm_classpro" \
node scripts/seed-student-transcript.mjs
```

## 五、關閉公開註冊（Supabase Dashboard）
請於 Supabase Dashboard → **Authentication → Sign In / Providers** 關閉 **Allow new users to sign up**，僅保留管理員後台與維運腳本配發帳號。

## 六、GitHub Pages 自動部署與安全標頭說明
1. 在 GitHub Repository Settings → **Secrets and variables** → **Actions** 設定：
   - Variables：`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`（**必填**，供自動發佈 GitHub Pages 注入前端連線設定）；`SUPABASE_PROJECT_REF`（選填，僅自動部署 Edge/DB 時需要）
   - Secrets：`SUPABASE_ACCESS_TOKEN`、`SUPABASE_DB_PASSWORD`（選填，僅自動部署 Edge/DB 時需要）
2. Settings → **Pages** → Build and deployment 選擇 **GitHub Actions**。
3. 推送到 `main` 後，`.github/workflows/deploy.yml` 會先執行 `npm run test:unit && npm run test:integration`，再透過 `scripts/build-pages.mjs` 僅打包白名單前端檔案，並執行 `scripts/verify-pages-artifact.mjs` 檢查無敏感檔或 `.xlsx` 後發佈至 GitHub Pages。
4. **CSP 注意事項**：本專案已在 HTML 內建嚴格 Meta CSP (`script-src 'self'`, `style-src 'self'`, `object-src 'none'`)。因 GitHub Pages 無法自訂 HTTP 回應標頭（Meta CSP 無法強制 `frame-ancestors`），若正式營運需強制防嵌框 HTTP 標頭，建議於前方掛載支援自訂標頭之反向代理（如 Cloudflare）。
