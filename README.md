# 北護課程查詢系統（classpro）

## 1. 專案名稱
**北護課程查詢系統（NTUNHS Course Query & Graduation Credit Progress System）**

## 2. 專案介紹
本系統將原純靜態版「北護課程查詢」網站重構升級為完整的**三層式架構（Three-Tier Architecture）**全端專題系統，在**保留原本校務視覺風格、藍色系配色、排版與操作習慣**的前提下，整合 **Supabase Auth**、**PostgreSQL + Row Level Security (RLS)**、**Supabase Edge Functions** 與自動化資安檢測流水線，提供課程查詢、個人雲端課表、收藏課程、歷年正式修課紀錄檢視與後端畢業學分進度估算功能。

## 3. 系統功能
### 學生功能（Student，由校方／管理員配發帳號登入）
- **課程查詢**：支援 11 項查詢條件（開課學期、科目名稱中英文模糊與 NFKC 全形查詢、系所代碼、課別、年級、星期、節次、班組、教室編號、科目編號、授課教師），支援登入即預載最新學期精簡快取包（`compact=1`）與即時前端篩選／排序／分頁、條件晶片單獨移除、已修過／衝堂標記、「只看可排（無衝堂）」篩選、課程詳情對話框預載完整中英文摘要與舊碼對照，及全結果完整 32 欄 `.xls` 匯出。
- **收藏課程**（僅限學生）：依登入學生帳號儲存感興趣課程，最新學期課程可直接加入預排或取消收藏；點擊課程名稱可查看完整詳情。
- **個人預排課表**（僅限學生）：依學生帳號隔離儲存於資料庫（僅開放規劃最新開課學期課程，歷史學期課表唯讀檢視／匯出／刪除），支援多份課表建立／重新命名／刪除、7 日 × 14 節週課表（支援全學期與第 1–18 週切換，點擊課程方塊可開啟完整詳情）、課程清單切換、前後端雙重時段衝堂檢查、完整 32 欄 `.xls` 匯出、`.ics` 行事曆匯出與 A4 橫式列印。
- **歷年修課與畢業學分進度估算**：
  - 學生僅可唯讀檢視由校方／管理員維護之「正式歷年修課紀錄」（含各學期實得學分與平均成績）。
  - 依學生所屬**系所 + 入學年度**動態取得門檻（不寫死 128 學分），呈現總學分、必修、選修進度條、統計卡片、SVG 組成圖表，並支援「計入目前預排課表模擬進度」切換試算，明確標示「畢業進度估算」。
- **帳號安全**：支援已登入使用者驗證目前密碼後自助變更密碼。

### 管理員後台（Admin）
- **課程管理**：檢索全目錄（防抖搜尋＋請求取消，含未下架／已關課／已下架）、新增／編輯課程與動態時段、軟下架／復原、匯出安全目錄 JSON。
- **試算表批次匯入**：提供完整 32 欄範本下載，解析並送後端建立預覽批次（單批上限 2 MB / 500 列，拒絕含試算表公式或未知欄位之資料），顯示新增／更新／略過／錯誤明細，確認無誤後原子提交。
- **學生帳號配發與修課紀錄管理**：於後台直接配發學校學生帳號（關閉公開註冊）、搜尋與分頁瀏覽學生、確認系所與入學年度，並新增／編輯／刪除或 CSV 批次匯入正式修課紀錄。
- **畢業門檻管理**：依「系所 + 入學年度」新增或編輯總學分、必修、選修、通識等擴充門檻與重修採計規則。
- **系統使用者與稽核**：分頁檢視系統帳號與角色（唯讀），並查閱 `audit_logs` 操作稽核紀錄。

## 4. 使用技術
- **Presentation Layer**：HTML5、CSS3（含純 CSS 微動效與 `prefers-reduced-motion` 無障礙支援）、原生 ES Modules JavaScript（無重型前端框架）、自託管 `@supabase/supabase-js` v2.120.1 與按需延遲載入之 SheetJS CE 0.20.3（Apache-2.0）、GitHub Pages。
- **Application Layer**：Supabase Edge Functions（TypeScript / Deno Runtime）、本地 ES256/RS256 JWKS 簽章驗證與即時資料庫啟用檢查、Schema 嚴格請求驗證、RBAC 權限檢查、CORS 白名單與速率限制。
- **Data Layer**：Supabase PostgreSQL 16、Row Level Security (RLS)、PL/pgSQL 交易式 RPC 與觸發器、`pg_trgm` 索引。
- **Testing & Security**：Node.js 22 Test Runner、PostgreSQL 16 Docker 實機 RLS 測試、無頭 Chromium E2E 測試、Gitleaks、Semgrep、npm audit、CodeQL（GitHub Actions）、OWASP ZAP。

## 5. 三層式系統架構圖
```mermaid
flowchart TB
    subgraph Presentation["1. Presentation Layer（GitHub Pages）"]
        UI["HTML / CSS / ES Modules\n(index.html 單一入口)"]
        Vendor["Self-hosted Vendor\n(supabase.min.js, Lazy SheetJS)"]
    end

    subgraph Auth["Supabase Auth"]
        GoTrue["JWKS / JWT 驗證 / 帳號配發 / 登入 / 改密碼"]
    end

    subgraph Application["2. Application Layer（Supabase Edge Functions）"]
        FnAuth["auth-login（學號／帳號登入驗證）"]
        FnCourses["courses（查詢 / 精簡學期快取包 / 選項）"]
        FnFav["favorites（個人收藏）"]
        FnTT["timetables（個人課表 / 衝堂檢查）"]
        FnComp["completed-courses（正式修課紀錄唯讀）"]
        FnGrad["graduation-progress（個人資料 / 後端學分估算）"]
        FnAdmin["admin（課程 / 匯入 / 學生與紀錄 / 門檻 / 稽核）"]
    end

    subgraph Data["3. Data Layer（Supabase PostgreSQL + RLS）"]
        DB[("PostgreSQL 16\nFORCE RLS / 交易 RPC / 高速目錄 RPC")]
    end

    UI --> Vendor
    Vendor --> GoTrue
    UI -->|"HTTPS + Bearer JWT"| FnAuth & FnCourses & FnFav & FnTT & FnComp & FnGrad & FnAdmin
    FnAuth & FnCourses & FnFav & FnTT & FnComp & FnGrad & FnAdmin -->|"JWKS / Session 驗證"| GoTrue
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

    A->>FE: 登入後台配發學生帳號與維護正式修課紀錄
    FE->>Edge: POST /admin/students/:id/completed-courses (Bearer JWT)
    Edge->>Auth: 驗證 JWT 取得管理員 user_id
    Edge->>DB: 驗證 role='admin' & is_active=true 並呼叫交易 RPC
    DB-->>Edge: 寫入 completed_courses 與 audit_logs

    S->>FE: 以學號／密碼登入（不支援 Email 與訪客）
    FE->>Edge: POST /auth-login
    Edge->>Auth: 帳號對照與密碼驗證
    Edge-->>FE: 回傳 Session JWT 與使用者資料

    S->>FE: 查看畢業學分進度頁面
    FE->>Edge: GET /graduation-progress
    Edge->>DB: 讀取已確認系所/入學年門檻 + 未作廢正式紀錄
    Edge->>Edge: calculateGraduationProgress (排除 failed / 去重重修)
    Edge-->>FE: 回傳統計與「畢業進度估算」標示
```

## 7. 資料庫架構說明
完整 DDL 位於 [database/schema.sql](database/schema.sql)、RLS 政策位於 [database/policies.sql](database/policies.sql)、初始系所與示範門檻位於 [database/seed.sql](database/seed.sql)，對應版控遷移位於 `backend/supabase/migrations/`：
- `departments`：75 個北護真實系所代碼（支援英數混合碼如 `1D120`）與系所名稱對照。
- `profiles`：綁定 `auth.users(id)`，含 `role`（`student`/`admin`，觸發器強制註冊為 `student` 並禁止網頁端修改 `role`）、`account_id`、`department_id`、`admission_year`（民國年）、`is_active`。
- `course_subjects` & `course_subject_aliases`：科目標準身分與等價對照，確保重修課程不重複計入畢業學分。
- `courses` & `course_meetings`：課程主表（保留 `semester:full_code` 唯一識別鍵與下架旗標 `is_archived`）與一對多上課時段（`weekday`、`periods[]`、`weeks[]`、`classroom`）。
- `favorites`、`timetables`、`timetable_courses`：依登入使用者隔離之收藏與預排課表；以 `(timetable_id, semester)` 與 `(course_id, semester)` 複合外鍵在資料庫層阻止跨學期選課。
- `completed_courses`：由校方／管理員確認並維護之正式歷年修課紀錄（支援作廢保留追蹤與樂觀鎖版本控制，學生端唯讀）。
- `graduation_requirements`：依 `(department_id, admission_year)` 管理總學分、必修、選修與可擴充之通識／校訂／系訂／專業選修門檻及重修採計規則。
- `catalog_state`、`catalog_import_batches`、`catalog_import_rows`：批次試算表匯入預覽暫存與樂觀鎖版本控制。
- `audit_logs`：記錄管理員寫入操作與未授權拒絕事件（Append-only）。

## 8. 使用者角色與權限說明
| 功能項目 | 未登入訪客 | 學生 (Student) | 管理員 (Admin) |
|---|---|---|---|
| 登入系統（限學號／管理員帳號） | ✅（首頁即登入） | ✅ | ✅ |
| 自行註冊帳號 | ❌（帳號由校方／管理員配發） | ❌ | ✅（於後台配發學生帳號） |
| 查詢／篩選／排序／匯出課程 | ❌（須先登入） | ✅ | ✅ |
| 收藏課程／個人預排課表 CRUD / `.ics` 匯出 | ❌ | ✅（僅限本人） | ❌（管理員無個人收藏與預排課表功能，亦不可巡覽學生資料） |
| 檢視個人正式修課紀錄與畢業進度模擬 | ❌ | ✅（唯讀，僅限本人） | ✅（管理與維護學生紀錄） |
| 修改個人密碼 | ❌ | ✅ | ✅ |
| 課程 CRUD／下架／批次匯入 | ❌ | ❌ | ✅（後端＋RPC 二次驗證） |
| 管理系所畢業門檻／查看使用者與稽核 | ❌ | ❌ | ✅（不可透過網頁改 `role`） |

## 9. Supabase 設定方式
> 若需**不用 AI、從零獨立接手**建置自己的 Supabase 環境並上架到 GitHub Pages，請直接參閱步驟教學：**[docs/supabase-handover-guide.md](docs/supabase-handover-guide.md)**（含圖形介面權限勾選對照與完整操作步驟）。

1. 於 Supabase 建立新專案，記錄 `Project URL`、`Project Ref` 與 `Publishable / Anon Key`（**不可將 `service_role` / `sb_secret_` 金鑰或資料庫密碼放入前端或 Git**）。
2. 於 Supabase Authentication → URL Configuration 設定 `Site URL` 與 `Redirect URLs`（加入 GitHub Pages 公開網址與本機預覽網址），並關閉 **Allow new users to sign up**。
3. 本機需安裝 Node.js 22+（Supabase CLI 可直接透過 `npx --yes supabase` 執行，無須另行全域安裝）。

## 10. 環境變數設定
複製 `.env.example` 為 `.env`（已被 `.gitignore` 排除，不會進版控）：
- 前端公開變數：`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`ALLOWED_ORIGINS`
- 後端 Secrets（設定於 Supabase Edge Functions Secrets）：`ALLOWED_ORIGINS`（`SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY` 由 Supabase 平台自動注入）
- 維運／示範帳號腳本：`SUPABASE_PROJECT_REF`、`SUPABASE_ACCESS_TOKEN`、`SUPABASE_DB_PASSWORD`、`DEMO_STUDENT_EMAIL`、`DEMO_STUDENT_ACCOUNT_ID`、`DEMO_STUDENT_PASSWORD`、`DEMO_ADMIN_EMAIL`、`DEMO_ADMIN_ACCOUNT_ID`、`DEMO_ADMIN_PASSWORD`

## 11. 本機執行方式
複製 `.env.example` 為 `.env` 並填入公開與維運設定後，依序執行建置、安全驗證、測試與本機預覽：
```bash
npm ci
npm run build:pages
npm run verify:pages
npm test
npm run preview
```
若要匯入 `課程查詢.xlsx`（放置於專案外層 `../課程查詢.xlsx`，完整保留全部 32 欄課程細項、授課教師、上課人數、課表備註、中英文摘要與舊碼欄位）：
```bash
node scripts/sync-courses-to-supabase.mjs ../課程查詢.xlsx
```

## 12. GitHub Pages 部署方式
本專案已附 `.github/workflows/deploy.yml`：
1. 在 GitHub Repository Settings → Variables 設定 `SUPABASE_URL` 與 `SUPABASE_PUBLISHABLE_KEY`。
2. Settings → Pages 選擇 **GitHub Actions** 作為來源。
3. 推送至 `main` 分支後，工作流程會執行單元與整合測試、`npm run build:pages`（僅從白名單複製 `frontend/` 與注入公開設定至 `dist/`）、`npm run verify:pages`（確保無 `.xlsx` 與私密憑證），再發佈至 GitHub Pages。

## 13. Supabase Edge Functions 部署方式
```bash
npx --yes supabase secrets set --yes --workdir backend --remote="<YOUR_PROJECT_REF>" \
  ALLOWED_ORIGINS="https://<YOUR_GITHUB_USERNAME>.github.io,http://127.0.0.1:8765,http://localhost:8765"
for fn in auth-login courses favorites timetables completed-courses graduation-progress admin; do
  npx --yes supabase functions deploy "$fn" --yes --workdir backend --remote="<YOUR_PROJECT_REF>" --no-verify-jwt
done
```
*(註：7 支函式皆於程式碼內部透過 `requireAuth` / `requireAdmin` 嚴格驗證 Supabase JWT 與 CORS 白名單；`SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY` 由 Supabase 平台自動注入。)*

## 14. 資料庫 Migration 執行方式
```bash
# 推送完整 Schema、RLS 規則、RPC、75 系所與示範畢業門檻基準：
npx --yes supabase db push --workdir backend --remote="<YOUR_PROJECT_REF>" --yes
# 匯入全部 8,875 筆完整 32 欄課程與 9,886 筆時段：
node scripts/sync-courses-to-supabase.mjs ../課程查詢.xlsx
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

## 17. 系統帳號配發方式
帳號密碼**絕不硬編碼於前端或 Git Repository**。請於本機安全注入環境變數後執行帳號建置與修課紀錄匯入腳本：
```bash
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
DEMO_STUDENT_EMAIL=113214001@student.classpro.local DEMO_STUDENT_ACCOUNT_ID=113214001 DEMO_STUDENT_PASSWORD='<StrongStudentPassword!>' \
DEMO_ADMIN_EMAIL=adm_classpro@admin.classpro.local DEMO_ADMIN_ACCOUNT_ID=adm_classpro DEMO_ADMIN_PASSWORD='<StrongAdminPassword!>' \
node scripts/create-demo-accounts.mjs
```
課堂展示時請從登入畫面直接輸入學號或管理員帳號（例如 `113214001` 或管理員 `account_id`，不可輸入 Email）登入。

## 18. 專案限制及未來擴充方向
- **專案限制**：
  1. 畢業學分進度屬「估算參考」，尚未對接校務教務系統即時成績與轉系／抵免人工核定流程。
  2. GitHub Pages 屬靜態託管，無法自訂 HTTP 回應標頭（`frame-ancestors` 需透過自訂域名或反向代理補齊，前端已配置嚴格 Meta CSP 與 `dev-server.mjs` 安全標頭）。
  3. 課程目錄包含授課教師、上課人數、課表備註、中英文摘要與舊碼等全部 32 欄詳細資訊，並僅供正式登入後查詢（不對未登入訪客公開）；公開註冊已關閉，須由管理員帳號統一配發。
- **未來擴充**：支援多領域通識細分檢核（人文／自然／社會）、擋修／先修課程檢核、教師課表查詢（需學校授權開放）、以及匯入學生修課 Excel 批次核對。
