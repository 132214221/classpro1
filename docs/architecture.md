# 系統架構文件（Architecture Specification）

## 1. 總覽與三層式職責切分
本系統將舊版純靜態單層網站拆分為三個清楚隔離的層級，並保留原前端視覺、色票、導覽結構與使用者操作習慣：

```mermaid
flowchart LR
    Browser["瀏覽器 (Presentation)"] -->|"公開與認證請求"| Edge["Edge Functions (Application)"]
    Browser -->|"Auth SDK"| SupaAuth["Supabase Auth"]
    Edge -->|"JWT 驗證"| SupaAuth
    Edge -->|"受限 RPC / 參數化查詢"| PG[("PostgreSQL + RLS (Data)")]
```

### Presentation Layer (`frontend/`)
- **Core (`frontend/js/core/`)**：`course-schema.mjs`、`catalog-validator.mjs`、`dom.mjs`（純安全 DOM API，禁用 `innerHTML`）、`schedule-logic.mjs`、`xls-export.mjs`（含 `=+-@` 公式前綴防禦）、`app-shell.mjs`。
- **Services (`frontend/js/services/`)**：集中管理所有 API 與 Auth 呼叫（`auth-service.mjs`、`api-client.mjs`、`catalog-service.mjs`、`student-service.mjs`、`admin-service.mjs`）。
- **Student Views (`frontend/js/student/`)**：課程查詢（11 條件＋排序＋分頁＋收藏）、收藏管理、預排課表、畢業進度估算與申報表單。
- **Admin Views (`frontend/js/admin/`)**：課程維護與批次預覽、學生與正式修課紀錄維護、申報審核、畢業門檻管理、使用者與稽核紀錄檢視。

### Application Layer (`backend/supabase/functions/`)
- 共用基礎模組位於 `_shared/`（`http.ts`、`validation.ts`、`auth.ts`、`rate-limit.ts`、`edge-runner.ts`、`supabase-adapter.ts`、`graduation-calc.ts`、`conflict-check.ts`、`workbook-import.ts`）。
- 6 支獨立部署之 Edge Functions：
  1. `courses`：公開課程選項、多條件查詢、單筆詳情、匯出資料源。
  2. `favorites`：需登入之個人收藏 CRUD。
  3. `timetables`：需登入之個人課表 CRUD 與呼叫 `rpc_add_timetable_course` 交易式衝堂檢查。
  4. `completed-courses`：學生唯讀正式紀錄與提交 `pending` 申報。
  5. `graduation-progress`：個人安全資料讀寫與後端畢業學分估算。
  6. `admin`：逐端點強制 `requireAdmin`，所有跨表寫入呼叫交易式 RPC 並同步寫入 `audit_logs`。

### Data Layer (`database/` & `backend/supabase/migrations/`)
- 所有 14 張業務資料表皆啟用並強制 `ROW LEVEL SECURITY (FORCE ROW LEVEL SECURITY)`。
- 重要交易（加課衝堂、審核核可轉正式紀錄、課程與時段同步更新、批次匯入提交）皆封裝為 `SECURITY DEFINER` RPC，並限制僅 `service_role` 可呼叫。
- `profiles.role` 與特權欄位由 `tr_profiles_protect_fields` 觸發器保護，任何學生或網頁 API 皆無法提權。

## 2. 畢業學分估算演算法說明 (`_shared/graduation-calc.ts`)
1. 僅採計 `voided_at IS NULL` 且 `status = 'passed'` 之 `completed_courses` 正式紀錄；`failed` 與 `student_course_submissions` 皆不計入。
2. 透過 `subject_id`（必要時由管理員透過 `course_subject_aliases` 映射等價課程）將同一科目之跨學期修習分組，依該系所門檻之 `retake_policy`（預設 `highest_credits_latest`）僅採計 1 筆通過紀錄，杜絕重修重複灌水。
3. 必修（`required`）與選修（`elective`）分開統計；通識／校訂／系訂／專業細項僅作為輔助統計，不重複加總至總學分。
4. 尚缺少學分固定為 `max(0, 門檻 - 已取得)`，確保不出現負數；無系所或入學年度對應門檻時回傳 `hasRequirement: false`，絕不以固定值 128 代替。
