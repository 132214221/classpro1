# 系統架構文件（Architecture Specification）

## 1. 總覽與三層式職責切分
本系統將舊版純靜態單層網站拆分為三個清楚隔離的層級，並保留原前端視覺、色票、導覽結構與使用者操作習慣：

```mermaid
flowchart LR
    Browser["瀏覽器 (Presentation)"] -->|"HTTPS + Bearer JWT"| Edge["Edge Functions (Application)"]
    Browser -->|"Auth SDK"| SupaAuth["Supabase Auth"]
    Edge -->|"JWKS / Session 驗證"| SupaAuth
    Edge -->|"受限 RPC / 參數化查詢"| PG[("PostgreSQL + RLS (Data)")]
```

### Presentation Layer (`frontend/`)
- **Core (`frontend/js/core/`)**：`course-schema.mjs`（含共用節次／週次解析）、`catalog-validator.mjs`、`dom.mjs`（純安全 DOM API 禁用 `innerHTML`，含 SheetJS 按需延遲載入）、`schedule-logic.mjs`、`xls-export.mjs`（含 `=+-@` 公式前綴防禦）、`ics-export.mjs`、`app-shell.mjs`。
- **Services (`frontend/js/services/`)**：集中管理所有 API 與 Auth 呼叫（`auth-service.mjs`、`api-client.mjs`、`catalog-service.mjs` 含進行中請求去重與精簡包展開、`student-service.mjs`、`admin-service.mjs`）。
- **Student Views (`frontend/js/student/`)**：課程查詢（11 條件含授課教師＋排序＋分頁＋條件晶片單一移除＋已修過／衝堂標記＋無衝堂篩選＋單學期精簡快取包＋預載 32 欄摘要與舊碼；管理員瀏覽時隱藏收藏／預排／無衝堂控制）、收藏管理（僅限學生）、預排課表（僅限學生且僅開放最新學期規劃，支援 `.xls` / `.ics` 匯出＋列印＋點選課表方塊檢視詳情）、正式歷年修課紀錄檢視與畢業進度估算（支援預排課表模擬試算，進度條僅初始動畫一次）。
- **Admin Views (`frontend/js/admin/`)**：課程維護（防抖搜尋與請求取消）與批次預覽／範本下載、學生帳號配發與正式修課紀錄維護（含 CSV 批次匯入與分頁）、畢業門檻管理、使用者與稽核紀錄分頁檢視。
- **Styling (`frontend/css/`)**：外連樣式表 + `animations.css`（純 CSS 微動效、骨架載入、支援 `prefers-reduced-motion`）。

### Application Layer (`backend/supabase/functions/`)
- 共用基礎模組位於 `_shared/`（`http.ts`、`validation.ts`、`auth.ts`、`rate-limit.ts`、`edge-runner.ts`、`supabase-adapter.ts` 支援 ES256/RS256 JWKS 本地驗簽、`graduation-calc.ts`、`conflict-check.ts`、`workbook-import.ts`）。
- 7 支獨立部署之 Edge Functions：
  1. `auth-login`：僅接受 `account_id`（學號／管理員帳號）與密碼登入，拒絕 Email 與匿名訪客。
  2. `courses`：需登入驗證之課程選項、單學期精簡快取包 (`/courses/bundle?compact=1`)、多條件查詢、單筆詳情與匯出資料源。
  3. `favorites`：透過 `requireStudent` 限制僅學生可管理個人收藏。
  4. `timetables`：透過 `requireStudent` 限制僅學生可管理個人課表、僅允許最新學期規劃並呼叫 `rpc_add_timetable_course` 交易式衝堂檢查。
  5. `completed-courses`：學生唯讀正式修課紀錄（由管理員於後台維護）。
  6. `graduation-progress`：個人資料唯讀／有限更新與後端畢業學分估算。
  7. `admin`：逐端點強制 `requireAdmin`（即時 Session 驗證），支援配發學生帳號與直接維護正式修課紀錄，所有跨表寫入呼叫交易式 RPC 並同步寫入 `audit_logs`。

### Data Layer (`database/` & `backend/supabase/migrations/`)
- 所有業務資料表皆啟用並強制 `ROW LEVEL SECURITY (FORCE ROW LEVEL SECURITY)`。
- 重要交易（加課衝堂、管理員新增／編輯／作廢正式修課紀錄、課程與時段同步更新、批次匯入提交）皆封裝為 `SECURITY DEFINER` RPC，並限制僅 `service_role` 可呼叫；另提供 `rpc_get_catalog_options`、`rpc_get_semester_courses` 與 `rpc_get_semester_course_details` 降低高延遲連線往返。
- `profiles.role` 與特權欄位由 `tr_profiles_protect_fields` 觸發器保護，任何學生或網頁 API 皆無法提權。

## 2. 畢業學分估算演算法說明 (`_shared/graduation-calc.ts`)
1. 僅採計 `voided_at IS NULL` 且 `status = 'passed'` 之 `completed_courses` 正式紀錄；`failed` 與已作廢紀錄皆不計入。
2. 透過 `subject_id`（必要時由管理員透過 `course_subject_aliases` 映射等價課程）將同一科目之跨學期修習分組，依該系所門檻之 `retake_policy`（預設 `highest_credits_latest`）僅採計 1 筆通過紀錄，杜絕重修重複灌水。
3. 必修（`required`）與選修（`elective`）分開統計；通識／校訂／系訂／專業細項僅作為輔助統計，不重複加總至總學分。
4. 尚缺少學分固定為 `max(0, 門檻 - 已取得)`，確保不出現負數；無系所或入學年度對應門檻時回傳 `hasRequirement: false`，絕不以固定值 128 代替。
