# 同學接手指南：從零設定自己的 Supabase 與完整上線教學

這份教學專門給接手專題的同學使用，帶你從頭申請自己的 **Supabase**、建立資料庫與安全權限（RLS）、匯入全部課程與修課紀錄、部署 7 支後端 Edge Functions，到在本機或 GitHub Pages 跑起來。

> [!IMPORTANT]
> **資安黃金原則**：絕對不要把你自己的 `.env`、`Secret Key (sb_secret_...)`、`Access Token (sbp_...)` 或含教師／修課人數的原始 `課程查詢.xlsx` 提交到 GitHub。

---

## 目錄
1. [事前準備](#一事前準備)
2. [建立 Supabase 專案與認識 5 個關鍵資訊](#二建立-supabase-專案與認識-5-個關鍵資訊)
3. [建立資料表、安全鎖（RLS）與 75 個系所](#三建立資料表安全鎖rls與-75-個系所)
4. [設定 Authentication（關掉公開註冊＋網址白名單＋建帳號）](#四設定-authentication關掉公開註冊網址白名單建帳號)
5. [在本機設定 `.env` 環境變數](#五在本機設定-env-環境變數)
6. [匯入 8,875 門課程與學生歷年修課紀錄](#六匯入-8875-門課程與學生歷年修課紀錄)
7. [產生 Access Token 並部署 7 支 Edge Functions](#七產生-access-token-並部署-7-支-edge-functions)
8. [本機啟動網站測試與部署到 GitHub Pages](#八本機啟動網站測試與部署到-github-pages)
9. [常見錯誤排查（Troubleshooting）](#九常見錯誤排查troubleshooting)

---

## 一、事前準備

1. 請同學在自己電腦安裝 **Node.js（建議 v22 以上）**：到 [Node.js 官網](https://nodejs.org/) 下載 LTS 版本安裝。
2. 取得本專案資料夾（並另外私下取得原始 `課程查詢.xlsx` 放在專案根目錄，檔名需為 `課程查詢.xlsx`）。
3. 打開終端機（Windows 用 **PowerShell**；macOS / Linux 用 **Terminal**），切進專案資料夾安裝依賴：
   ```bash
   npm install
   ```

---

## 二、建立 Supabase 專案與認識 5 個關鍵資訊

1. 前往 [Supabase 官網](https://supabase.com/) 登入帳號後，點 **New Project**。
2. 填寫專案資料：
   - **Name**：例如 `classpro`
   - **Database Password**：設定一組強密碼並**記下來**（後續如果要用 GitHub Actions 推 Migration 會用到）。
   - **Region**：選離台灣較近的 **`Northeast Asia (Tokyo)`** 或 **`Southeast Asia (Singapore)`**。
3. 等待約 1–2 分鐘建置完成。
4. 點左側 **Project Settings（齒輪圖示） → Data API**（或 **API Keys**），先把這 4 個值記在筆記本（**不要寫進程式碼**）：

| 名稱 | 長相範例 | 用途 | 能否放進前端／GitHub？ |
|---|---|---|---|
| **Project URL** | `https://xxxxxxxxxxxx.supabase.co` | 專案網址 (`SUPABASE_URL`) | ✅ 可放進公開變數 |
| **Project Ref** | `xxxxxxxxxxxx`（上面網址中間那串） | CLI 部署辨識用 (`SUPABASE_PROJECT_REF`) | ✅ 可放進公開變數 |
| **Publishable Key** | `sb_publishable_...` | 前端公開識別金鑰 (`SUPABASE_PUBLISHABLE_KEY`) | ✅ 可放進前端公開設定 |
| **Secret Key** (`service_role`) | `sb_secret_...` | 伺服器最高權限金鑰 (`SUPABASE_SERVICE_ROLE_KEY`) | ❌ **絕不可放進前端或 GitHub** |

*(註：第 5 個值 **`Access Token (sbp_...)`** 會在第七步產生。)*

---

## 三、建立資料表、安全鎖（RLS）與 75 個系所

1. 點 Supabase 左側選單的 **SQL Editor → New query**。
2. 照順序打開本機專案內的這 **3 份檔案**，**每次開一個 New query → 全選貼上 → 按 Run**：
   1. **`database/schema.sql`**
      - 建立 14 張資料表、外鍵、索引、觸發器、交易式 RPC 與高速查詢函式。
   2. **`database/policies.sql`**
      - 為全部資料表啟用並強制 **Row Level Security (RLS)** 與欄位防竄改規則。
   3. **`database/seed.sql`**
      - 寫入 75 個北護真實系所代碼與名稱、以及 15 筆可調整之系所／入學年度畢業學分門檻。
3. **確認是否成功**：點左側 **Table Editor**，應該要看到 `departments` 有 **75 筆**、`graduation_requirements` 有 **15 筆**，其餘 `courses`、`profiles`、`timetables` 等表皆已存在。

---

## 四、設定 Authentication（關掉公開註冊＋網址白名單＋建帳號）

本系統採「正式校務登入制」（不開放訪客、不開放學生自己註冊、帳號由學校／管理員建立）。

### 4.1 關閉公開註冊
1. 點左側 **Authentication** → 子選單 **Sign In / Providers**（或 **Providers**）。
2. 找到 **Allow new users to sign up**（關閉開關）並按 **Save**。
   - *(說明：關閉後外部人員無法自己註冊帳號，但管理員仍可透過後台或安全腳本配發帳號。)*

### 4.2 設定允許登入的網址白名單
1. 點左側 **Authentication → URL Configuration**。
2. **Site URL** 填入：`http://127.0.0.1:8765`（若已確定要正式上線 GitHub Pages，可之後改成 `https://<你的帳號>.github.io/<repo名稱>/`）。
3. **Redirect URLs** 按 **Add URL** 加入：
   - `http://127.0.0.1:8765/**`
   - `https://<你的GitHub帳號>.github.io/<repo名稱>/**`
4. 按 **Save** 儲存。

### 4.3 手動建立示範學生與管理員帳號
*(你也可以跳過手動建立，直接用第六步的腳本一次建立。若想在網頁手動建，照下面步驟做：)*

1. 點左側 **Authentication → Users → Add user → Create new user**：
   - **學生帳號**：Email 填 `132214221@example.edu.tw`、自訂密碼（至少 8 碼）、勾選 **Auto Confirm User** → 建立。
   - **管理員帳號**：Email 填 `<管理員帳號>@example.edu.tw`（例如 `adm_classpro@example.edu.tw`）、設定一組強密碼（至少 8 碼）、勾選 **Auto Confirm User** → 建立。
2. 回到 **SQL Editor → New query**，執行這段 SQL 綁定學號、系所（資管系四技 `22140`、113 入學）與管理員身分（請把 `<管理員帳號>` 換成你剛建的帳號）：
   ```sql
   SELECT public.rpc_provision_demo_profile(
     (SELECT id FROM auth.users WHERE email = '132214221@example.edu.tw'),
     '示範學生 (132214221)', 'student', '22140', 113::smallint, '132214221'
   );

   SELECT public.rpc_provision_demo_profile(
     (SELECT id FROM auth.users WHERE email = '<管理員帳號>@example.edu.tw'),
     '系統管理員', 'admin', NULL, NULL, '<管理員帳號>'
   );
   ```

---

## 五、在本機設定 `.env` 環境變數

1. 在專案根目錄複製 `.env.example` 成一個新檔案命名為 **`.env`**（這個檔案已經被 `.gitignore` 排除，不會被推到 GitHub）。
2. 打開 `.env` 填入你第二步記下的資料（**`SUPABASE_ACCESS_TOKEN` 會在第七步產生後再補上**）：
   ```env
   SUPABASE_URL=https://你的PROJECT_REF.supabase.co
   SUPABASE_PUBLISHABLE_KEY=sb_publishable_你的公開金鑰
   SUPABASE_SERVICE_ROLE_KEY=sb_secret_你的機密金鑰
   SUPABASE_PROJECT_REF=你的PROJECT_REF
   ALLOWED_ORIGINS=https://<你的GitHub帳號>.github.io,http://127.0.0.1:8765,http://localhost:8765
   ```

---

## 六、匯入 8,875 門課程與學生歷年修課紀錄

打開終端機先將 `.env` 載入目前工作階段，再執行匯入腳本（腳本會自動排除 `課程查詢.xlsx` 中的教師姓名、修課人數等 13 欄敏感欄位）：

### Windows PowerShell 寫法
```powershell
Get-Content .env | ForEach-Object {
  if ($_ -match '^([^#=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim()) }
}

# 1. 匯入全部 8,875 門去敏課程與 9,886 筆時段
node scripts/sync-courses-to-supabase.mjs 課程查詢.xlsx

# 2. 若前面 4.3 還沒建帳號，可用腳本一併建立／更新帳號（請自行設定密碼環境變數）
$env:DEMO_STUDENT_EMAIL="132214221@example.edu.tw"
$env:DEMO_STUDENT_PASSWORD="請填學生密碼"
$env:DEMO_STUDENT_ACCOUNT_ID="132214221"
$env:DEMO_ADMIN_EMAIL="adm_classpro@example.edu.tw"
$env:DEMO_ADMIN_PASSWORD="請填管理員強密碼"
$env:DEMO_ADMIN_ACCOUNT_ID="adm_classpro"
node scripts/create-demo-accounts.mjs

# 3. 匯入學生 132214221 的 45 筆歷年修課紀錄（113-1 ~ 114-2，共 84 學分）
$env:STUDENT_ACCOUNT_ID="132214221"
$env:ADMIN_ACCOUNT_ID="adm_classpro"
node scripts/seed-student-transcript.mjs
```

### macOS / Linux Bash 寫法
```bash
set -a && . ./.env && set +a

# 1. 匯入全部 8,875 門去敏課程與 9,886 筆時段
node scripts/sync-courses-to-supabase.mjs 課程查詢.xlsx

# 2. （若尚未手動建帳號）建立帳號
DEMO_STUDENT_EMAIL="132214221@example.edu.tw" \
DEMO_STUDENT_PASSWORD="請填學生密碼" \
DEMO_STUDENT_ACCOUNT_ID="132214221" \
DEMO_ADMIN_EMAIL="adm_classpro@example.edu.tw" \
DEMO_ADMIN_PASSWORD="請填管理員強密碼" \
DEMO_ADMIN_ACCOUNT_ID="adm_classpro" \
node scripts/create-demo-accounts.mjs

# 3. 匯入學生 132214221 的 45 筆歷年修課紀錄（共 84 學分）
STUDENT_ACCOUNT_ID="132214221" ADMIN_ACCOUNT_ID="adm_classpro" node scripts/seed-student-transcript.mjs
```

> **驗證第六步**：進 Supabase **Table Editor** 查看 `courses`（應有 8,875 筆）、`course_meetings`（9,886 筆）、`completed_courses`（45 筆）。

---

## 七、產生 Access Token 並部署 7 支 Edge Functions

### 7.1 產生最小權限 Access Token
1. 點 Supabase 右上角頭像 → **Account Preferences → Access Tokens**（或開 `https://supabase.com/dashboard/account/tokens`）。
2. 點 **Generate new token**：
   - **Name**：`classpro-deploy`
   - **Expiration**：建議選 `30 days` 或 `90 days`
   - **Permissions** 僅勾選以下 **6 項**（其餘維持 No access）：
     1. Project → **Project settings**：`Read only`
     2. Database → **Database**：`Read and write`
     3. Database → **Migrations**：`Read and write`
     4. Application services → **Edge Functions**：`Read and write`
     5. Application services → **Edge function secrets**：`Read and write`
     6. Account and organization → **Projects (account-wide)**：`Read only`
3. 產生後立刻複製 **`sbp_` 開頭**的 Token，貼進 `.env` 的 `SUPABASE_ACCESS_TOKEN=`。

### 7.2 設定伺服器 Secret 並部署 7 支後端函式

*(註：Supabase 會自動注入 `SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`，你只需設定 `ALLOWED_ORIGINS`。)*

#### Windows PowerShell
```powershell
Get-Content .env | ForEach-Object {
  if ($_ -match '^([^#=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim()) }
}

npx --yes supabase secrets set --yes --workdir backend --project-ref $env:SUPABASE_PROJECT_REF ALLOWED_ORIGINS="$($env:ALLOWED_ORIGINS)"

foreach ($fn in @("auth-login","courses","favorites","timetables","completed-courses","graduation-progress","admin")) {
  npx --yes supabase functions deploy $fn --yes --workdir backend --project-ref $env:SUPABASE_PROJECT_REF --no-verify-jwt
}
```

#### macOS / Linux Bash
```bash
set -a && . ./.env && set +a
npx --yes supabase secrets set --yes --workdir backend --project-ref "$SUPABASE_PROJECT_REF" ALLOWED_ORIGINS="$ALLOWED_ORIGINS"
for fn in auth-login courses favorites timetables completed-courses graduation-progress admin; do
  npx --yes supabase functions deploy "$fn" --yes --workdir backend --project-ref "$SUPABASE_PROJECT_REF" --no-verify-jwt
done
```

---

## 八、本機啟動網站測試與部署到 GitHub Pages

### 8.1 本機啟動與測試
```bash
npm run build:pages
npm run verify:pages
node scripts/dev-server.mjs
```
打開瀏覽器連到 **`http://127.0.0.1:8765/`**，輸入學號（`132214221`）或管理員帳號登入測試課程查詢、收藏、預排課表、畢業進度估算與後台功能。

### 8.2 部署到自己的 GitHub Pages
1. 將專案推送至你的 GitHub Repository（推送前確認 `git status` 中**不包含** `.env`、`dist/`、`課程查詢.xlsx`）。
2. 到 GitHub Repository **Settings → Secrets and variables → Actions**：
   - **Variables** 新增：
     - `SUPABASE_URL`
     - `SUPABASE_PUBLISHABLE_KEY`
     - `SUPABASE_PROJECT_REF`
   - **Secrets** 新增（若希望由 GitHub Actions 自動部署 Edge Functions／DB）：
     - `SUPABASE_ACCESS_TOKEN`
     - `SUPABASE_DB_PASSWORD`
3. 到 GitHub Repository **Settings → Pages → Build and deployment**，Source 選擇 **GitHub Actions**。
4. 推送至 `main` 分支後，`.github/workflows/deploy.yml` 與 `.github/workflows/security-scan.yml`（含 Gitleaks、Semgrep、npm audit、CodeQL、OWASP ZAP）會自動執行。

---

## 九、常見錯誤排查（Troubleshooting）

| 症狀或錯誤訊息 | 原因 | 解決方法 |
|---|---|---|
| 網頁跳出「系統連線參數尚未設定」 | 開到未注入設定的 `frontend/`，或建置 `dist/` 時沒讀到 `.env` | 確認 `.env` 填好後執行 `npm run build:pages`，再用 `node scripts/dev-server.mjs` 開啟並在瀏覽器按 `Ctrl + Shift + R` |
| 瀏覽器 Console 出現 `CORS` 錯誤 | `ALLOWED_ORIGINS` 沒包含目前瀏覽器網址的 origin | 確認 `ALLOWED_ORIGINS` 只有 `https://帳號.github.io`（**不要加 `/classpro/` 路徑與結尾斜線**），重新執行 `supabase secrets set` |
| 登入時輸入 Email 被拒絕 | 本系統依需求僅支援「學號／管理員帳號」登入 | 請直接輸入學號或管理員的 `account_id`（不可含 `@`） |
| `supabase` 指令報 `HostedMutationConsentRequiredError` | 新版 Supabase CLI 在非互動終端機要求明確授權 | 在 `supabase` 指令加上 `--yes` 參數 |
| `supabase` 指令報 `Invalid db.major_version` | `backend/supabase/config.toml` 版本與 CLI 不符 | 確認 `backend/supabase/config.toml` 中 `[db]` 為 `major_version = 17` |
| 學生登入後畢業進度顯示「尚未設定門檻」 | 該學生的 `department_id` 或 `admission_year` 為空，或無對應系所年度門檻 | 用管理員帳號登入後台 →「學生與修課紀錄」設定學生系所與入學年，或於「畢業學分門檻」新增該組合 |
