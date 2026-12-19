# 北護課程查詢系統（classpro）

## 1. 專案名稱
**北護課程查詢系統（NTUNHS Course Query & Graduation Credit Progress System）**

## 2. 專案介紹
本系統將原純靜態版「北護課程查詢」網站重構升級為完整的**三層式架構（Three-Tier Architecture）**全端專題系統，在**保留原本校務視覺風格、藍色系配色、排版與操作習慣**的前提下，整合 **Supabase Auth**、**PostgreSQL + Row Level Security (RLS)**、**Supabase Edge Functions** 與自動化資安檢測流水線，提供課程查詢、個人雲端課表、收藏課程、歷年修課申報與後端畢業學分進度估算功能。

## 3. 系統功能
### 學生功能（Student，由校方／管理員配發帳號登入）
- **課程查詢**：支援 11 項以上查詢條件（開課學期、科目名稱中英文模糊與 NFKC 全形查詢、系所代碼/名稱、課別、年級、星期、節次、班組、教室編號、科目編號、課別名稱），支援單學期高速快取與即時前端篩選／排序／分頁及全結果 31 欄 `.xls` 匯出。
- **收藏課程**：依登入使用者儲存感興趣課程，可一鍵加入預排或取消收藏。
- **個人預排課表**：依使用者隔離儲存於資料庫，支援多份課表建立／重新命名／刪除、7 日 × 14 節週課表（支援全學期與第 1–18 週切換）、課程清單切換、前後端雙重時段衝堂檢查、31 欄 `.xls` 匯出與 A4 橫式列印。
- **歷年修課與畢業學分進度估算**：
  - 學生僅可唯讀檢視由校方／管理員維護之「正式歷年修課紀錄」（含各學期實得學分與平均成績）。
  - 依學生所屬**系所 + 入學年度**動態取得門檻（不寫死 128 學分），呈現總學分、必修、選修進度條、統計卡片與 SVG 組成圖表，明確標示「畢業進度估算」。

### 管理員後台（Admin）
- **課程管理**：檢索全目錄（含未下架／已關課／已下架）、新增／編輯課程與動態時段、軟下架／復原、匯出安全目錄 JSON。
- **試算表批次匯入**：前端僅讀取公開 18 欄並先送後端建立預覽批次（單批上限 2 MB / 500 列，拒絕含公式或敏感欄位之資料），顯示新增／更新／略過／錯誤明細，確認無誤後原子提交。
- **學生帳號配發與修課紀錄管理**：於後台直接配發學校學生帳號（關閉公開註冊）、搜尋學生、確認系所與入學年度，並新增／編輯／刪除正式修課紀錄。
- **畢業門檻管理**：依「系所 + 入學年度」新增或編輯總學分、必修、選修、通識等擴充門檻與重修採計規則。
- **系統使用者與稽核**：檢視系統帳號與角色（唯讀），並查閱 `audit_logs` 操作稽核紀錄。

## 4. 使用技術
- **Presentation Layer**：HTML5、CSS3、原生 ES Modules JavaScript（無重型前端框架）、自託管 `@supabase/supabase-js` v2.120.1 與 SheetJS CE 0.20.3（Apache-2.0）、GitHub Pages。
- **Application Layer**：Supabase Edge Functions（TypeScript / Deno Runtime）、Zod/Schema 嚴格請求驗證、RBAC 權限檢查、CORS 白名單與速率限制。
- **Data Layer**：Supabase PostgreSQL 16、Row Level Security (RLS)、PL/pgSQL 交易式 RPC 與觸發器、`pg_trgm` 索引。
- **Testing & Security**：Node.js 22 Test Runner、PostgreSQL 16 Docker 實機 RLS 測試、無頭 Chromium E2E 測試、Gitleaks、Semgrep、npm audit、CodeQL（GitHub Actions）、OWASP ZAP。

## 5. 三層式系統架構圖
```mermaid
flowchart TB
    subgraph Presentation["1. Presentation Layer（GitHub Pages）"]
        UI["HTML / CSS / ES Modules\n(index.html, login.html, register.html)"]
        Vendor["Self-hosted Vendor\n(supabase.min.js, SheetJS)"]
    end

    subgraph Auth["Supabase Auth"]
        GoTrue["JWT 驗證 / 註冊 / 登入 / 登出"]
    end

    subgraph Application["2. Application Layer（Supabase Edge Functions）"]
        FnAuth["auth-login（學號／帳號登入驗證）"]
        FnCourses["courses（查詢 / 選項 / 匯出）"]
        FnFav["favorites（個人收藏）"]
        FnTT["timetables（個人課表 / 衝堂檢查）"]
        FnComp["completed-courses（正式紀錄 / 申報）"]
        FnGrad["graduation-progress（個人資料 / 後端學分估算）"]
        FnAdmin["admin（課程 / 匯入 / 審核 / 門檻 / 稽核）"]
    end

    subgraph Data["3. Data Layer（Supabase PostgreSQL + RLS）"]
        DB[("PostgreSQL 16\n14+ 資料表 / FORCE RLS / 交易 RPC")]
    end

    UI --> Vendor
    Vendor --> GoTrue
    UI -->|"HTTPS + Bearer JWT"| FnAuth & FnCourses & FnFav & FnTT & FnComp & FnGrad & FnAdmin
    FnAuth & FnCourses & FnFav & FnTT & FnComp & FnGrad & FnAdmin -->|"驗證 JWT"| GoTrue
    FnAuth & FnCourses & FnFav & FnTT & FnComp & FnGrad & FnAdmin -->|"Service Role + 交易 RPC / 參數化查詢"| DB
```

## 6. 系統資料流程圖
```mermaid
sequenceDiagram
    actor S as 學生 (Student)
    actor A as 管理員 (Admin)
    participant FE as 前端 (GitHub Pages)
    participant Auth as Supabase Auth
    participant Edge as Edge Functions
    participant DB as PostgreSQL + RLS

    S->>FE: 填寫申報歷年修課表單
    FE->>Edge: POST /completed-courses/submissions (Bearer JWT)
    Edge->>Auth: 驗證 JWT 取得真實 user_id
    Edge->>DB: 寫入 student_course_submissions (強制 review_status='pending')
    DB-->>Edge: 回傳待審核紀錄（未影響 completed_courses）

    A->>FE: 登入後台檢視待審核清單並點擊核可
    FE->>Edge: POST /admin/submissions/:id/review (Bearer JWT)
    Edge->>DB: 查詢 profiles 驗證 role='admin' & is_active=true
    Edge->>DB: 呼叫 rpc_review_submission (單一交易鎖定與審計)
    DB-->>Edge: 核可申報 + 建立 completed_courses + 寫入 audit_logs

    S->>FE: 查看畢業學分進度頁面
    FE->>Edge: GET /graduation-progress
    Edge->>DB: 讀取已確認系所/入學年門檻 + 未作廢正式紀錄
    Edge->>Edge: calculateGraduationProgress (排除 failed / 去重重修)
    Edge-->>FE: 回傳統計與「畢業進度估算」標示
```

## 7. 資料庫架構說明
完整 DDL 位於 [database/schema.sql](database/schema.sql)、RLS 政策位於 [database/policies.sql](database/policies.sql)、初始系所與示範門檻位於 [database/seed.sql](database/seed.sql)，對應版控遷移位於 `backend/supabase/migrations/`：
- `departments`：75 個北護真實系所代碼（支援英數混合碼如 `1D120`）與系所名稱對照。
- `profiles`：綁定 `auth.users(id)`，含 `role`（`student`/`admin`，觸發器強制註冊為 `student` 並禁止網頁端修改 `role`）、`department_id`、`admission_year`（民國年）、`is_active`。
- `course_subjects` & `course_subject_aliases`：科目標準身分與等價對照，確保重修課程不重複計入畢業學分。
- `courses` & `course_meetings`：課程主表（保留 `semester:full_code` 唯一識別鍵與下架旗標 `is_archived`）與一對多上課時段（`weekday`、`periods[]`、`weeks[]`、`classroom`）。
- `favorites`、`timetables`、`timetable_courses`：依登入使用者隔離之收藏與預排課表；以 `(timetable_id, semester)` 與 `(course_id, semester)` 複合外鍵在資料庫層阻止跨學期選課。
- `student_course_submissions` & `completed_courses`：明確分離「學生申報（待審核）」與「管理員確認之正式紀錄（支援作廢保留追蹤）」。
- `graduation_requirements`：依 `(department_id, admission_year)` 管理總學分、必修、選修與可擴充之通識／校訂／系訂／專業選修門檻及重修採計規則。
- `catalog_state`、`catalog_import_batches`、`catalog_import_rows`：批次試算表匯入預覽暫存與樂觀鎖版本控制。
- `audit_logs`：記錄管理員寫入操作與未授權拒絕事件（Append-only）。

## 8. 使用者角色與權限說明
| 功能項目 | 未登入訪客 | 學生 (Student) | 管理員 (Admin) |
|---|---|---|---|
| 登入系統（限學號／管理員帳號） | ✅（首頁即登入） | ✅ | ✅ |
| 自行註冊帳號 | ❌（帳號由校方／管理員配發） | ❌ | ✅（於後台配發學生帳號） |
| 查詢／篩選／排序／匯出課程 | ❌（須先登入） | ✅ | ✅ |
| 收藏課程／個人預排課表 CRUD | ❌ | ✅（僅限本人） | ❌（不巡覽學生私人課表） |
| 檢視個人正式修課紀錄與畢業進度 | ❌ | ✅（唯讀，僅限本人） | ✅（管理與維護學生紀錄） |
| 課程 CRUD／下架／批次匯入 | ❌ | ❌ | ✅（後端＋RPC 二次驗證） |
| 管理系所畢業門檻／查看使用者與稽核 | ❌ | ❌ | ✅（不可透過網頁改 `role`） |

## 9. Supabase 設定方式
> 若需從零接手建置獨立的 Supabase 環境（給組員／其他帳號使用），請直接參閱圖文步驟更完整的 **[docs/supabase-handover-guide.md](docs/supabase-handover-guide.md)**。

1. 於 Supabase 建立新專案，記錄 `Project URL`、`Project Ref` 與 `Publishable / Anon Key`（**不可將 `service_role` 金鑰或資料庫密碼放入前端或 Git**）。
2. 於 Supabase Authentication → URL Configuration 設定 `Site URL` 與 `Redirect URLs`（加入 GitHub Pages 公開網址與本機預覽網址）。
3. 本機需安裝 Supabase CLI（執行前請確認已安裝 `supabase` 與 `deno`）。

## 10. 環境變數設定
複製 `.env.example` 為 `.env`（已被 `.gitignore` 排除，不會進版控）：
- 前端公開變數：`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`ALLOWED_ORIGINS`
- 後端 Secrets（設定於 Supabase Edge Functions Secrets）：`SUPABASE_SERVICE_ROLE_KEY`、`ALLOWED_ORIGINS`
- 維運／示範帳號腳本：`SUPABASE_PROJECT_REF`、`SUPABASE_ACCESS_TOKEN`、`SUPABASE_DB_PASSWORD`、`DEMO_STUDENT_EMAIL`、`DEMO_STUDENT_PASSWORD`、`DEMO_ADMIN_EMAIL`、`DEMO_ADMIN_PASSWORD`

## 11. 本機執行方式
```bash
npm install
npm run build:pages
npm run verify:pages
npm test
npm run preview
```
若要匯入 `課程查詢.xlsx`（僅取 18 欄公開欄位，自動排除教師與修課人數等 13 欄敏感欄位）：
```bash
node scripts/import-course-workbook.mjs --sql 課程查詢.xlsx database/generated/seed-courses.sql
```

## 12. GitHub Pages 部署方式
本專案已附 `.github/workflows/deploy.yml`：
1. 在 GitHub Repository Settings → Variables 設定 `SUPABASE_URL` 與 `SUPABASE_PUBLISHABLE_KEY`。
2. Settings → Pages 選擇 **GitHub Actions** 作為來源。
3. 推送至 `main` 分支後，工作流程會執行測試、`npm run build:pages`（僅從白名單複製 `frontend/` 與注入公開設定至 `dist/`）、`npm run verify:pages`（確保無 `.xlsx` 與私密憑證），再發佈至 GitHub Pages。

## 13. Supabase Edge Functions 部署方式
```bash
supabase login
supabase link --workdir backend --project-ref <YOUR_PROJECT_REF>
supabase secrets set --workdir backend SUPABASE_SERVICE_ROLE_KEY=<SECRET> ALLOWED_ORIGINS=https://<USER>.github.io
supabase functions deploy auth-login --workdir backend --no-verify-jwt
supabase functions deploy courses --workdir backend --no-verify-jwt
supabase functions deploy favorites --workdir backend --no-verify-jwt
supabase functions deploy timetables --workdir backend --no-verify-jwt
supabase functions deploy completed-courses --workdir backend --no-verify-jwt
supabase functions deploy graduation-progress --workdir backend --no-verify-jwt
supabase functions deploy admin --workdir backend --no-verify-jwt
```
*(註：6 支函式皆於程式碼內部透過 `requireAuth` / `requireAdmin` 嚴格驗證 Supabase JWT，並支援公開匿名查課與 CORS 白名單。)*

## 14. 資料庫 Migration 執行方式
```bash
supabase db push --workdir backend
# 匯入 75 系所與示範可調整畢業門檻：
psql "$SUPABASE_DB_URL" -f database/seed.sql
# 匯入去敏後之全部 8,875 筆公開課程：
node scripts/import-course-workbook.mjs --sql 課程查詢.xlsx database/generated/seed-courses.sql
psql "$SUPABASE_DB_URL" -f database/generated/seed-courses.sql
```

## 15. 資安檢測方式
整合 GitHub Actions（`.github/workflows/security-scan.yml`）與本機可重現檢測指令：
- **Gitleaks**：偵測程式碼與 Git 歷史中的密鑰／Token 洩漏（設定於 `.gitleaks.toml`）。
- **Semgrep**：搭配社群規則與 `.semgrep.yml` 檢查危險 DOM (`innerHTML`)、動態執行與未授權寫入。
- **npm audit**：以 `--audit-level=moderate` 檢查套件漏洞（目前為 0 漏洞）。
- **CodeQL**：於 GitHub Actions 執行 `javascript-typescript` 安全資料流分析。
- **OWASP ZAP**：針對安全預覽伺服器上的 `dist/` 執行 `zap-baseline.py` 掃描 HTTP 標頭與 Web 弱點。

## 16. 掃描報告位置
- 原始碼與靜態掃描報告：`reports/source-code-scan/`（`gitleaks-report.json`、`semgrep-report.json`、`code-quality-gate.json`、`SCAN_SUMMARY.md`）
- 套件與網站弱點掃描報告：`reports/vulnerability-scan/`（`npm-audit.json`、`zap-report.json`、`zap-report.html`、`SCAN_SUMMARY.md`）

## 17. 示範帳號使用方式
示範帳號密碼**絕不硬編碼於前端或 Git Repository**。請於本機安全注入環境變數後執行：
```bash
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
DEMO_STUDENT_EMAIL=student.demo@example.edu.tw DEMO_STUDENT_PASSWORD='StrongStudentPassword!' \
DEMO_ADMIN_EMAIL=admin.demo@example.edu.tw DEMO_ADMIN_PASSWORD='StrongAdminPassword!' \
node scripts/create-demo-accounts.mjs
```
課堂展示時請從系統「登入」頁輸入上述設定之示範帳號密碼即可分別示範學生端與管理員後台。

## 18. 專案限制及未來擴充方向
- **專案限制**：
  1. 畢業學分進度屬「估算參考」，尚未對接校務教務系統即時成績與轉系／抵免人工核定流程。
  2. GitHub Pages 屬靜態託管，無法自訂 HTTP 回應標頭（`frame-ancestors` 需透過自訂域名或反向代理補齊，前端已配置嚴格 Meta CSP 與 `dev-server.mjs` 安全標頭）。
  3. 本環境尚未建立外部 Supabase 線上專案，因此線上雲端部署步驟須待補充 `SUPABASE_URL`、`SUPABASE_PROJECT_REF` 與金鑰後執行。
- **未來擴充**：支援多領域通識細分檢核（人文／自然／社會）、擋修／先修課程檢核、教師課表查詢（需學校授權開放）、以及匯入學生修課 Excel 批次核對。
