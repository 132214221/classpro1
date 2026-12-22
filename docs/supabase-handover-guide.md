# 同學接手指南：免 AI 從零建置 Supabase 與上架 GitHub Pages

這份手冊專門給接手專題的同學使用，**不需要任何 AI 工具協助**，只要依序完成以下 8 個步驟，即可獨立建立全新的 **Supabase** 後端、匯入完整 32 欄課表與修課紀錄、部署 7 支 Edge Functions，並透過 GitHub Actions 上架到你自己的 **GitHub Pages**。

> [!IMPORTANT]
> **資安黃金原則**：絕對不要把你自己的 `.env`、`Secret Key`（`sb_secret_...`）、`Access Token`（`sbp_...`）、資料庫密碼或原始 `課程查詢.xlsx` 提交到 GitHub。

---

## 目錄
1. [事前準備](#一事前準備)
2. [建立 Supabase 專案與取得連線設定值](#二建立-supabase-專案與取得連線設定值)
3. [建立資料表、安全規則（RLS）與 75 個系所](#三建立資料表安全規則rls與-75-個系所)
4. [設定 Authentication（關閉公開註冊＋網址白名單＋建帳號）](#四設定-authentication關閉公開註冊網址白名單建帳號)
5. [在本機設定 `.env` 環境變數](#五在本機設定-env-環境變數)
6. [匯入完整課程目錄與學生歷年修課紀錄](#六匯入完整課程目錄與學生歷年修課紀錄)
7. [產生最小權限 Access Token 並部署 7 支 Edge Functions](#七產生最小權限-access-token-並部署-7-支-edge-functions)
8. [本機預覽與上架到 GitHub Pages](#八本機預覽與上架到-github-pages)
9. [常見問題排查](#九常見問題排查)

---

## 一、事前準備

1. **安裝 Node.js（v22 以上 LTS 版）**：
   - 前往 [Node.js 官網](https://nodejs.org/) 下載安裝，完成後於終端機執行 `node -v` 確認顯示 `v22.x.x` 以上。
2. **安裝 Git**：
   - Windows 請安裝 [Git for Windows](https://git-scm.com/downloads)；macOS／Linux 確認 `git --version` 可執行。
3. **整理資料夾擺放位置**：
   - 將 `classpro/` 資料夾與原始 `課程查詢.xlsx` **分開放在同一外層目錄內**（例如桌面建立 `ntunhs/`，裡面放 `classpro/` 與 `課程查詢.xlsx`）。如此推送 `classpro/` 上 GitHub 時絕不會誤傳 `課程查詢.xlsx`。
4. **安裝本機專案套件**：
   ```bash
   cd classpro
   npm ci
   ```

---

## 二、建立 Supabase 專案與取得連線設定值

1. 前往 [Supabase 官網](https://supabase.com/) 登入 → 點 **New Project**。
2. 填寫專案設定：
   - **Name**：例如 `classpro`
   - **Database Password**：設定一組強密碼並**記錄下來**（使用 CLI `db push` 時會用到；若改用網頁 SQL Editor 執行則不須密碼）
   - **Region**：建議選 **`Northeast Asia (Tokyo)`**、**`Northeast Asia (Seoul)`** 或 **`Southeast Asia (Singapore)`**
3. 等待專案建置完成後，點左側 **Project Settings（齒輪圖示）**：
   - **General / Data API** → 記下 **Project URL**（例：`https://abcdefghijklmnopqrst.supabase.co`）與中間 20 碼英數 **Project Ref**。
   - **API Keys** → 記下 **Publishable Key**（`sb_publishable_...`）與 **Secret Key**（`sb_secret_...`，或舊稱 `service_role`）。

---

## 三、建立資料表、安全規則（RLS）與 75 個系所

1. 點 Supabase 左側選單 **SQL Editor → New query**。
2. 依序開啟專案中的這 **3 份 SQL 檔**，每次開一個新分頁、全選貼上並點擊 **Run**（務必依序 1 → 2 → 3）：
   1. `database/schema.sql`：建立 15 張資料表、索引、觸發器與交易式 RPC（含 32 欄課程、摘要快取 RPC、學生限定預排檢查）。
   2. `database/policies.sql`：為全部資料表啟用並強制 **Row Level Security (RLS)** 與角色防竄改保護。
   3. `database/seed.sql`：寫入 75 個系所代碼與 15 筆系所／入學年度畢業門檻基準。
3. **驗證**：點左側 **Table Editor**，確認 `departments` 有 **75 筆**、`graduation_requirements` 有 **15 筆**。

*(若偏好多用指令列且已備妥資料庫密碼與第 7.1 節之 Access Token，也可跳過上方網頁貼上步驟，改執行：`npx --yes supabase db push --workdir backend --remote="<你的PROJECT_REF>" --password "<你的DB密碼>" --yes`。)*

---

## 四、設定 Authentication（關閉公開註冊＋網址白名單＋建帳號）

1. 點左側 **Authentication → Sign In / Providers** → 關閉 **Allow new users to sign up**（本系統僅允許管理員或腳本配發帳號）。
2. 點 **Authentication → URL Configuration**：
   - **Site URL**：先填 `http://127.0.0.1:8765`
   - **Redirect URLs**：加入 `http://127.0.0.1:8765/**` 與 `https://<你的GitHub帳號>.github.io/<repo名稱>/**`
3. 系統帳號將於第 6 步透過官方腳本安全建立（同時自動寫入 `profiles` 與 `account_id` 學號／管理員帳號）。

---

## 五、在本機設定 `.env` 環境變數

在 `classpro/` 目錄（或外層目錄）複製 `.env.example` 為 **`.env`**，填入實際設定值：
```env
SUPABASE_URL=https://<你的PROJECT_REF>.supabase.co
SUPABASE_PUBLISHABLE_KEY=<你的Publishable_Key>
SUPABASE_SERVICE_ROLE_KEY=<你的Secret_Key>
SUPABASE_PROJECT_REF=<你的PROJECT_REF>
ALLOWED_ORIGINS=https://<你的GitHub帳號>.github.io,http://127.0.0.1:8765,http://localhost:8765
```
> [!WARNING]
> `ALLOWED_ORIGINS` **只能填寫網域（origin）**，不可包含 `/classpro/` 子路徑或結尾 `/`，否則瀏覽器會發生 CORS 阻擋。

---

## 六、匯入完整課程目錄與學生歷年修課紀錄

專案腳本（`scripts/sync-courses-to-supabase.mjs`、`scripts/create-demo-accounts.mjs`、`scripts/seed-student-transcript.mjs`）均會**自動讀取 `.env` 或 `../.env`**。切進 `classpro/` 依序執行（以較安全的環境變數注入方式指定示範帳號密碼）：

### macOS / Linux Bash
```bash
# 1. 匯入全部 8,875 門完整 32 欄課程與 9,886 筆時段
node scripts/sync-courses-to-supabase.mjs ../課程查詢.xlsx

# 2. 建立示範學生與管理員帳號（密碼請自訂 8 碼以上強密碼）
DEMO_STUDENT_EMAIL="113214001@student.classpro.local" \
DEMO_STUDENT_ACCOUNT_ID="113214001" \
DEMO_STUDENT_PASSWORD="<自訂學生密碼>" \
DEMO_ADMIN_EMAIL="adm_classpro@admin.classpro.local" \
DEMO_ADMIN_ACCOUNT_ID="adm_classpro" \
DEMO_ADMIN_PASSWORD="<自訂管理員強密碼>" \
node scripts/create-demo-accounts.mjs

# 3. 匯入學生 45 筆歷年修課紀錄範例（共 84 學分）
STUDENT_ACCOUNT_ID="113214001" ADMIN_ACCOUNT_ID="adm_classpro" node scripts/seed-student-transcript.mjs
```

### Windows PowerShell
```powershell
# 1. 匯入全部 8,875 門完整 32 欄課程與 9,886 筆時段
node scripts/sync-courses-to-supabase.mjs ..\課程查詢.xlsx

# 2. 建立示範學生與管理員帳號（密碼請自訂 8 碼以上強密碼）
$env:DEMO_STUDENT_EMAIL="113214001@student.classpro.local"
$env:DEMO_STUDENT_ACCOUNT_ID="113214001"
$env:DEMO_STUDENT_PASSWORD="<自訂學生密碼>"
$env:DEMO_ADMIN_EMAIL="adm_classpro@admin.classpro.local"
$env:DEMO_ADMIN_ACCOUNT_ID="adm_classpro"
$env:DEMO_ADMIN_PASSWORD="<自訂管理員強密碼>"
node scripts/create-demo-accounts.mjs

# 3. 匯入學生 45 筆歷年修課紀錄範例
$env:STUDENT_ACCOUNT_ID="113214001"
$env:ADMIN_ACCOUNT_ID="adm_classpro"
node scripts/seed-student-transcript.mjs
```

---

## 七、產生最小權限 Access Token 並部署 7 支 Edge Functions

### 7.1 產生最小權限 Access Token
1. 前往 Supabase 右上角頭像 → **Account Preferences → Access Tokens**（`https://supabase.com/dashboard/account/tokens`）→ 點 **Generate new token**。
2. Permissions 勾選以下 **8 項**（其餘維持 `No access`）：
   1. Project → **Project settings**：`Read only`
   2. Database → **Database**：`Read and write`
   3. Database → **Migrations**：`Read and write`
   4. Database → **Connection pooling**：`Read only`
   5. Application services → **Edge Functions**：`Read and write`
   6. Application services → **Edge function secrets**：`Read and write`
   7. Application services → **API keys**：`Read only`
   8. Infrastructure and delivery → **Production branches**：`Read only`

### 7.2 設定 Edge Secrets 與部署 7 支函式

### macOS / Linux Bash
```bash
export SUPABASE_ACCESS_TOKEN="<你的Access_Token>"
export SUPABASE_PROJECT_REF="<你的PROJECT_REF>"

npx --yes supabase secrets set --workdir backend --remote="$SUPABASE_PROJECT_REF" --yes \
  ALLOWED_ORIGINS="https://<你的GitHub帳號>.github.io,http://127.0.0.1:8765,http://localhost:8765"

for fn in auth-login courses favorites timetables completed-courses graduation-progress admin; do
  npx --yes supabase functions deploy "$fn" --workdir backend --remote="$SUPABASE_PROJECT_REF" --no-verify-jwt --yes
done
```

### Windows PowerShell
```powershell
$env:SUPABASE_ACCESS_TOKEN="<你的Access_Token>"
$env:SUPABASE_PROJECT_REF="<你的PROJECT_REF>"

npx --yes supabase secrets set --workdir backend --remote="$env:SUPABASE_PROJECT_REF" --yes `
  ALLOWED_ORIGINS="https://<你的GitHub帳號>.github.io,http://127.0.0.1:8765,http://localhost:8765"

foreach ($fn in @("auth-login","courses","favorites","timetables","completed-courses","graduation-progress","admin")) {
  npx --yes supabase functions deploy $fn --workdir backend --remote="$env:SUPABASE_PROJECT_REF" --no-verify-jwt --yes
}
```

---

## 八、本機預覽與上架到 GitHub Pages

1. **本機測試與預覽**：
   ```bash
   npm run build:pages
   npm run verify:pages
   npm test
   npm run preview
   ```
   瀏覽器打開 `http://127.0.0.1:8765/`，輸入學號（如 `113214001`）或管理員帳號（如 `adm_classpro`）即可完整測試。
2. **推送至 GitHub**：
   在 GitHub 建立新的 Public Repository，於 `classpro/` 執行（`.gitignore` 會自動排除 `.env`、`node_modules/`、`dist/` 與 `*.xlsx`）：
   ```bash
   git init -b main
   git add .
   git commit -m "Deploy ntunhs-classpro"
   git remote add origin https://github.com/<你的GitHub帳號>/<repo名稱>.git
   git push -u origin main
   ```
3. **設定 GitHub Repository Variables 與 Pages**：
   - **Settings → Secrets and variables → Actions → Variables → New repository variable**，新增這兩個公開變數：
     - `SUPABASE_URL`：`https://<你的PROJECT_REF>.supabase.co`
     - `SUPABASE_PUBLISHABLE_KEY`：你的 Publishable Key（`sb_publishable_...`）
     *(已完成上方手動 SQL 與 Edge Functions 部署時，不須再填寫 `SUPABASE_PROJECT_REF`、`SUPABASE_ACCESS_TOKEN` 或 `SUPABASE_DB_PASSWORD`。)*
   - **Settings → Pages → Build and deployment → Source**：選擇 **GitHub Actions**。
4. **重新觸發工作流程與檢視成果**：
   到 GitHub **Actions → Deploy Frontend & Backend → Run workflow**（或推送任意新 commit），等待綠燈完成後即可打開 `https://<你的GitHub帳號>.github.io/<repo名稱>/`！

---

## 九、常見問題排查

| 症狀 | 原因 | 解決方式 |
|---|---|---|
| 網頁顯示「系統連線參數尚未設定」 | GitHub Repo Variables 未設好 `SUPABASE_URL`／`SUPABASE_PUBLISHABLE_KEY`，或本機開到未建置的 `frontend/` | 補上兩個 GitHub Variables 後重跑 **Deploy Frontend & Backend**；本機請先跑 `npm run build:pages` 再跑 `npm run preview` |
| 瀏覽器 Console 出現 `CORS` 錯誤 | `ALLOWED_ORIGINS` 多填了子路徑或斜線 | 確認 `ALLOWED_ORIGINS` 僅填 `https://<你的GitHub帳號>.github.io` 並重設 Edge Secret |
| `supabase` CLI 權限不足 (403) | Access Token 少勾選權限 | 依 7.1 節確認已勾齊 8 項權限再重新產生 Token |
| 找不到 `課程查詢.xlsx` | 檔案路徑與指令不符 | 確認 `課程查詢.xlsx` 放在 `classpro/` 外層（`../課程查詢.xlsx`）再執行匯入 |
