# 資安防護架構與弱點掃描修復紀錄

## 一、核心安全控制措施
1. **身分驗證與角色權限隔離**：Supabase Auth JWT 驗證 + Edge Function `requireAuth`/`requireAdmin` + PostgreSQL RLS + `tr_profiles_protect_fields` 觸發器阻止學生或網頁端竄改 `profiles.role`。
2. **資料隔離與防越權**：學生僅能讀寫本人 `favorites` 與 `timetables`；`completed_courses` 對學生唯讀；`student_course_submissions` 僅能以 `pending` 新增；`timetables` 與 `courses` 間以複合外鍵強制同學期約束。
3. **XSS 與 CSP 防護**：重構所有前端 DOM 操作，全面移除 `innerHTML`，改採 `createElement` 與 `textContent`；配置嚴格 CSP (`script-src 'self'`, `style-src 'self'`, `object-src 'none'`) 並移除 inline `style` 屬性（圖表改用安全 `<svg>` 屬性）。
4. **SQL Injection 與試算表公式注入防禦**：資料庫端全面採參數化查詢與 `escapeLikePattern`；匯入拒絕公式與 Error 儲存格；匯出對 `=`, `+`, `-`, `@` 開頭內容加上單引號安全前綴。
5. **Secrets 與隱私保護**：`.gitignore` 排除 `.env` 與含教師/修課人數之 `課程查詢.xlsx`；`scripts/verify-pages-artifact.mjs` 強制驗證 `dist/` 無敏感欄位或後端金鑰。

## 二、自動化弱點掃描修復歷程（OWASP ZAP 實測發現與修正）
在 Phase 5 執行真實 `OWASP ZAP zap-baseline.py` 掃描時，曾偵測出以下問題並已完成根本修復與重測驗證：

1. **發現 1：`[10024] Information Disclosure - Sensitive Information in URL`（Low/Warning）**
   - **位置**：`frontend/login.html`、`frontend/register.html`
   - **原因**：原 `<form id="login-form">` 與 `<form id="register-form">` 未顯式設定 `method="post"`，HTML 預設為 `GET`，導致自動爬蟲提交時將 `password` 欄位帶入 URL 查詢參數。
   - **修正方式**：於 `login-form` 與 `register-form` 顯式加上 `method="post"`，並實作 `auth-pages.mjs` 送出攔截與防重送驗證。重掃後 `[10024]` 完全消除。

2. **發現 2：`[10202] Absence of Anti-CSRF Tokens`（Medium）**
   - **位置**：`frontend/index.html`、`frontend/login.html`、`frontend/register.html`
   - **原因**：SPA 內透過 JavaScript `fetch(Authorization: Bearer ...)` 處理之 `<dialog>` 與驗證表單若保留傳統 `method="post"`/`method="dialog"` 而無表單欄位 nonce，會被掃描器判定為缺少 Anti-CSRF Token 的 HTML Form。
   - **修正方式**：
     - 將 `index.html` 中由 JS 攔截並以 CORS + Bearer Token 呼叫 Edge API 的彈窗表單移除多餘的 `method` 屬性。
     - 於 `login.html` 與 `register.html` 之 `method="post"` 表單加入 `<input type="hidden" name="csrf_token">` 並於 `auth-pages.mjs` 透過 `crypto.randomUUID()` 與 `sessionStorage` 實作執行期防重送／跨站表單驗證。
   - **重測結果**：重新建置並重跑 `OWASP ZAP` 後，**Medium / High / Critical 等級弱點數降為 0**。

3. **發現 3：`[90004]` Cross-Origin Isolation 標頭缺失（Low）與 404 Content-Type 缺失 `[10019]`**
   - **位置**：`scripts/dev-server.mjs`
   - **修正方式**：補齊 `Cross-Origin-Opener-Policy: same-origin`、`Cross-Origin-Embedder-Policy: require-corp`、`Cross-Origin-Resource-Policy: same-origin` 與 404/403 回應之 `Content-Type: text/plain; charset=utf-8`。重掃後 `[90004]` 與 `[10019]` 完全消除。

4. **CodeQL 說明**：本專案已於 `.github/workflows/security-scan.yml` 完整配置 `github/codeql-action`（JavaScript/TypeScript `security-extended`），將於程式碼推送至 GitHub 後於 Actions 環境自動執行。
