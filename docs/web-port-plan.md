# Stock Tracker 網頁版改寫計畫（Vercel）— 2026-12-01

## 已定決策
| 項目 | 決定 | 來源 |
|---|---|---|
| 部署平台 | Vercel（Node runtime functions + Vite 靜態前端） | 使用者選 B |
| 資料庫 | Turso（libSQL，與 SQLite 語法相容） | 使用者確認選 Turso（2026-12-01）；可經 Vercel Marketplace `tursocloud/database` 建立 |
| 登入 | 程式內建登入頁；**所有 /api 路由都要在伺服器端驗證 session**，不能只擋頁面 | 使用者：「我會做登入頁面」 |
| 桌面版 | 保留，與網頁版共用邏輯 | 採建議預設 |
| 第一版範圍 | 總覽、持倉、交易紀錄、規則檢查、設定、JSON 匯出入 | 採建議預設 |
| 第二版 | 雷達（含 fetch-inst）、AI 分析代理 | 採建議預設 |
| 性質 | 個人記帳；不連券商、不下單 | 使用者說明 |

## 現況盤點摘要（main @ 8430f3c）
- DB：Node 內建 `node:sqlite` `DatabaseSync`（同步），13 張表；schema `CREATE TABLE IF NOT EXISTS` + `migration_*` 旗標遷移 v2–v5。
- 約 96 個 `.prepare()`、31 個 `.exec()`；約 25 個 helper + 30 個 handler 需改 async。
- 交易用手寫 `BEGIN/COMMIT`（6 處）；FIFO 賣出是「讀 lots → 迴圈寫入」，網頁版需要 **互動式寫入交易**（libSQL `client.transaction('write')`），並防止並發重複消耗 lots。
- SQLite 專屬語法約 40 處（INSERT OR REPLACE/IGNORE、ON CONFLICT、datetime('now')、PRAGMA、VACUUM INTO、sqlite_master）— Turso 大多直接支援；`VACUUM INTO`、WAL PRAGMA、開本機 .db 檔不適用。
- IPC 40 個 channel，`electron/ipc/handlers.ts` 1395 行，雷達佔約 790 行（第二版）。
- 前端 41 個 `window.electronAPI` 呼叫點、8 個檔案；無直接 Node/Electron 依賴。
- 外部呼叫：Yahoo（yahoo-finance2，需 Node runtime）、TWSE、TPEx（雷達用）。**Vercel 無台灣區域，海外 IP 可能被擋或限流。**
- localStorage：AI key、reserve-cash、radar preset、AI 快取等（第一版只需處理 reserve-cash）。
- 無背景排程；`usePortfolio` 每 60 秒 poll summary。
- 順帶發現的小 bug（另案）：`ai:rec-recent` 的 ISO（T）與 `datetime('now')`（空白）字串比較；快取年齡把 UTC 字串當本地時間解析，台灣差 8 小時。

## 階段
### Phase 0：可行性 spike（先做，決定 go/no-go）
1. 建 Turso DB（免費方案）與 Vercel 專案（region `hnd1`），兩者都需使用者帳號授權。
2. 部署一個最小 function：呼叫 yahoo-finance2 抓 2330.TW 與 ^TWII、對 Turso 做一次 transaction 讀寫。
3. 量測：Yahoo 成功率／延遲（連打數十次看會不會被限流）、Turso 往返延遲。
4. 若 Yahoo 被擋：評估備案（TWSE/TPEx 公開 API、或價格改由瀏覽器端抓）再決定。

### Phase 1：抽出共用核心（桌面版仍可用）
- 定義 async `Db` 介面（`all/get/run/transaction`），兩個 adapter：`node:sqlite`（桌面）與 `@libsql/client`（網頁）。
- 把 handlers 裡的業務邏輯搬到 `server/` 下與傳輸無關的 service 函式；IPC handler 與 HTTP route 都呼叫它們。
- schema／migration 改成兩邊共用、async 執行。
- 桌面版 lint + 既有 `scripts/test-*.mts` 必須持續通過；加 FIFO 並發測試。

### Phase 2：網頁 API 與前端
- Vercel `api/` routes（Node runtime）對應第一版需要的 channel。
- 前端 `src/api/httpClient.ts` 實作與 `electronAPI` 同形狀的介面 → `window.electronAPI ?? httpClient`，畫面幾乎不改。
- 登入：登入頁 + 簽章 httpOnly cookie；單一使用者，密碼雜湊放環境變數；中介層保護所有 `/api/*`（`/api/login` 除外）；登入失敗限流。
- 匯出：瀏覽器下載 JSON；匯入：上傳 JSON（`.db` 匯入延後）；匯入前備份改成「先自動匯出一份 JSON 存到 DB 或提供下載」。
- `reserve-cash` 從 localStorage 移到 DB settings。
- 60 秒 polling 放寬（例如 5 分鐘或僅在頁面可見時）。

### Phase 3：部署與資料搬家
- 環境變數：`TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN`、`AUTH_PASSWORD_HASH`、`SESSION_SECRET`。
- Preview 部署驗證 → Production。
- 使用者從桌面版「匯出全部資料（JSON）」→ 網頁版匯入。
- 用假資料重跑本次 UI 實測腳本（規則頁數字、匯出入一致）。

### 第二版（之後）
- 雷達：fetch-inst 改 Vercel Cron + 批次寫入（batch 每次數百列），注意 function 時限。
- AI：key 移到環境變數，經 server 代理呼叫。

## 績效指標（2026-12-02）
- 分析頁新增「績效」區塊：年化報酬率（XIRR，含／不含配息）、總報酬金額與累計報酬率，並對照「同樣買賣時間與金額改買 0050（配息再投入）／加權指數（僅價格）」。
- 純計算在 `shared/performance.ts`（`xirr` 二分法、`summarizeFlows`、`simulateBenchmark`）；`server/services/performance.ts` 用 `transactions.net_amount` 當現金流、`buildPortfolioSummary().totalValue` 當期末淨值；API `GET /api/portfolio/performance`（桌面 IPC 同名）。
- 基準資料（0050 日價與配息、加權日 K）記憶體快取 5 分鐘，頁面載入才抓；`MarketService.getBarsRange` 提供任意起迄日 K。
- 驗證：以正式資料的快照複本實跑，總報酬與分析頁既有「已實現＋配息＋未實現」一致，XIRR 與獨立的 Python 重算一致。
- 限制：配息日用除息日、未扣扣繳／二代健保；配股未建模；DB 之前的歷史不在內；期間 < 30 天不顯示年化。

## 開放問題（實作中遇到再問使用者）
- Vercel 方案（Hobby / Pro）→ 影響 function 時限與 Cron 次數。
- 自訂網域？

## Phase 0 結果（2026-12-01，Vercel hnd1）
| 項目 | 本機（台灣家用 IP） | Vercel hnd1 |
|---|---|---|
| Yahoo quote（6 檔批次） | 3/3 | 10/10、30/30、30/30（中位數 8–11ms，最大 423ms），無限流 |
| Yahoo chart 3mo / quoteSummary | — | 成功（124ms / 94ms） |
| TWSE T86 / MI_MARGN | 200 | 200（約 2.3s / 0.2s），列數與本機相同 |
| TPEx dailyTrade / margin | 200 | 200（1.2–9.2s / 0.3–2.2s），列數與本機相同 |
| Turso（aws-ap-northeast-1） | — | 3/3 輪全過：SELECT 1 冷啟動 237ms、之後 3–11ms；建表 15–47ms；batch 寫入 16–19ms；互動式寫入交易（FIFO 賣 1500 股）32–39ms，結果正確（1:0 2:500 3:1000） |

結論（價格與外部資料）：**Go**。Vercel 東京機房可正常抓 Yahoo、TWSE、TPEx，沒有被擋或限流跡象；TPEx 偶爾較慢（9s），雷達批次抓取時要留時限餘裕。
註：quote 延遲極低，可能是 yahoo-finance2 / 連線重用所致，正式版仍保留 DB price_cache。

部署注意：新專案第一次 `vercel deploy` 會直接成為 production，production 別名預設**不受** Vercel Authentication 保護。spike 已加上「只接受 VERCEL_URL」的防護，並已 promote 到 production（2026-12-01），公開別名的 /api/yahoo、/api/twse、/api/db 現在都回 403；正式版一開始就要有登入保護再部署。

## Phase 0 最終結論（2026-12-01）：**Go**
- 價格與外部資料：Vercel hnd1 可正常抓 Yahoo / TWSE / TPEx。
- 資料庫：Turso 東京延遲極低（個位數 ms），`client.transaction('write')` 可跑 FIFO 賣出模式，結果正確。
- 下一步：Phase 1（抽出共用核心 + async Db 介面）。
- spike 收尾：Turso token 設短效期；spike 專案與 DB 可在 Phase 3 前刪除或改用正式 DB。
- 教訓：Turso 對無效 token 回 HTTP 400（不是 401）；診斷時只看 token 形狀（長度、段數、ey 開頭），不印內容。

## Phase 1 結果（2026-12-01，未 commit）
- `server/db/`：`types.ts`（async `Db`：all/get/run/exec/transaction/close）、`sqliteAdapter.ts`（桌面，DatabaseSync 包 Promise，交易用程序內 mutex＋`BEGIN IMMEDIATE`，交易中外層查詢會等）、`libsqlAdapter.ts`（網頁，`client.transaction('write')`，程序內排隊＋SQLITE_BUSY 整筆重試）、`migrate.ts`（schema＋v2–v5 遷移，async、交易內再檢查旗標）、`schema.ts`。
- `server/services/`：settings、stocks、prices（PriceService 改吃 Db）、fifo、transactions（add/update/delete/calc-fees/importDividends）、portfolio（summary＋history）、dividends（sync 預覽）、rules、dataPortability（匯出入核心）。`server/providers/` 從 electron 搬來。
- `electron/ipc/handlers.ts` 1395→977 行：非雷達 handler 都是一行呼叫 service；雷達／AI 仍用同步 `getDb()`（AI_REC_SAVE 的 BEGIN 改走 `db.transaction`）。`electron/services/dataPortability.ts` 只剩桌面專屬（寫檔、讀 .db、VACUUM INTO 備份）。
- 規則：`server/` import 一律帶 `.ts`、型別用 `import type`（tsconfig 開 `allowImportingTsExtensions`），讓 `node --experimental-strip-types` 直接跑測試；service 不依賴外鍵／ON DELETE CASCADE。（更正，Phase 2：@libsql/client 連線預設 `foreign_keys = ON`，網頁版**會**強制外鍵，見下方 Phase 2 結果。）
- 刻意的行為差異：刪除仍有交易的股票、刪除已部分賣出的買入 → 明確錯誤訊息（原本是 SQLite 外鍵錯誤）。FIFO 扣庫存 UPDATE 帶「剩餘量足夠」條件（第二道防線）。
- 測試：`scripts/test-db-core.mts`（16 個，含並發賣出、worker_threads 模擬兩個 instance、libsql→sqlite 匯出入），既有 test-data-portability（改 async）、test-rules 全過；`npm run lint` 過；Node 22 桌面 smoke test（假資料 userData）IPC 與 UI 正常、重啟不重跑遷移。
- 注意：libsql 本機 `file:` 驅動是同步的，同一執行緒兩個 client 搶寫入鎖會互卡到 busy timeout；多 instance 測試要用 worker_threads。`:memory:` 不可用。
- Phase 2 待辦提醒：網頁端要 `createLibsqlDb({ url, authToken })` ＋ `initSchema(db)`（冷啟動只多一次 SELECT）；`.db` 匯入與 VACUUM 備份是桌面專屬。

## Phase 2 結果（2026-12-01，分支 claude/brave-fermat-a32581，未部署）
### 架構
- **單一 Vercel function**（Hobby 有 function 數量上限；共用冷啟動與 DB 連線）。用 Build Output API：`npm run build:web`（`scripts/build-web.mts`）→
  - `.vercel/output/static/`：Vite 建置的前端
  - `.vercel/output/functions/api.func/index.mjs`：rolldown 把 `server/http/vercelEntry.ts` 打包成單檔（nodejs22.x、hnd1、maxDuration 60、`shouldAddHelpers: false`）；`@libsql/client` 換成 `@libsql/client/http`（純 HTTP，不需 native 模組）
  - `config.json`：`/api/(.*)` → `/api?__path=$1`
  - `vercel.json`：`framework: null`、build `npm run build:web`、install `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci`
- `server/http/`：`router.ts`（路由表：驗證參數 → 呼叫 service）、`validate.ts`、`auth.ts`、`webTables.ts`（網頁專屬表，底線開頭 → 不進匯出入）、`context.ts`（每個 instance 只 init 一次 DB）、`vercelEntry.ts`。
- API：`stocks`（GET/POST、DELETE `:code`、PATCH `:code/meta`）、`transactions`（GET 篩選、POST、PUT/DELETE `:id`、POST `calc-fees`）、`portfolio/{summary,history,realized,yearly}`、`prices/{:code,batch,history,invalidate,market-context}`、`settings/:key`（GET；PUT 只允許白名單 key）、`dividends/{sync,import}`、`rules/check`、`data/export`（下載）、`data/import`（上傳 JSON，≤4.4MB）、`data/backups[/:id]`、`login`、`logout`、`me`。
### 登入與安全
- 單一使用者：`AUTH_PASSWORD_HASH`（scrypt，`npm run web:hash-password` 產生，同時給一組 `SESSION_SECRET`）。
- Session：HMAC-SHA256 簽章 cookie `st_session`（HttpOnly、SameSite=Strict、Secure、7 天），內含密碼雜湊指紋 → 換密碼即全部登出。
- 除 `/api/login` 外所有 `/api/*` 都在伺服器端驗證 cookie（含 `/api/logout`）；env 缺或 secret < 32 字 → 500，不放行。
- CSRF：非 GET 請求必須帶 `X-Requested-With: stock-tracker`。
- 限流（存在 DB `_web_login_attempts`）：同 IP 15 分鐘 5 次、全域 15 分鐘 20 次；先記錄再驗證密碼，並發也不會超過；被擋時不驗密碼、回 429＋Retry-After。
- 匯入前自動備份目前資料到 `_web_import_backups`（保留 3 份），匯入結果附下載連結。
### 前端
- `src/api/httpClient.ts`（與 `window.electronAPI` 同形狀）、`src/api/index.ts`：`api = window.electronAPI ?? httpClient`、`isWeb`；畫面改用 `api.`。
- 網頁版：登入頁（`AuthGate`，任何 401 都回登入頁）、側欄隱藏雷達＋登出鈕、`/radar` 顯示「僅桌面版」、設定頁匯出入文案與備份連結。
- 戰備現金：`reserve_cash_twd` 存 DB settings（桌面／網頁共用），舊 localStorage `reserve-cash` 第一次開分析視窗時自動搬入；輸入 500ms 防抖寫入。
- `usePortfolio`：5 分鐘輪詢、只在頁面可見時；切回前景且超過 60 秒立即刷新。
### 修掉的共用核心 bug（網頁匯入）
1. libsql 連線預設強制外鍵、交易中關不掉 → `foreignKeysOff` 在 libsql 改用 `PRAGMA defer_foreign_keys = ON`；部分匯入造成不一致 → COMMIT 失敗、整筆還原並提示。
2. `defer_foreign_keys` 不會擋 `ON DELETE CASCADE` → 原本「逐表清空＋寫入」會在清 `transactions` 時把剛寫入的 `fifo_lots`/`realized_pnl` 刪掉（回報成功但持股消失）。`importTables` 改成「先全部清空、再全部寫入」（桌面版行為不變）。
### 驗證
- `npm run lint`、`npm test`（5 支：data-portability 9、db-core 16、rules 13、**web-api 18**、**web-bundle 18**）全過。web-api 用本機 `file:` libsql＋假價格；web-bundle 先建置再對打包後的 function 跑同一套測試。另以打包後的 Yahoo provider 實打 2330／0050／大盤成功。
- 本機網頁版：`npm run web:dev`（Vite＋原始碼 API）或 `npm run build:web && npm run web:preview`（建置結果＋打包 function，模擬 Vercel 路由）；env 檔用 `--env-file`，DB 預設 `file:~/stock-tracker-test/web/dev.db`，非 `file:` 需加 `--allow-remote`。以假資料走過：登入（錯／對）、新增交易、總覽、分類＋現金、規則數字、匯出、匯入（含備份下載）、登出後 API 全 401。
- 桌面版 smoke（假資料 userData）：無登入頁、雷達在、IPC 正常、reserve-cash 搬移與儲存正常；預設 dev DB checksum 未變。
### Phase 3 要先確認（未驗證）
- Vercel 是否直接採用建置產生的 `.vercel/output`（Build Output API）、`.vc-config.json` 的 `regions`、`dest` 帶查詢字串的行為 → 先部署 Preview 驗證。
- Vercel 專案 Node 版本設 22（建置腳本用 `--experimental-strip-types`）。
- 匯入檔上限約 4.4MB（Vercel 請求上限 4.5MB）；真實資料若含大量雷達快取可能超過 → 屆時評估匯出時排除快取表或分段上傳。

## Phase 3 進度（2026-12-01 晚）
- PR stevenpst88/stock-tracker-desktop#3 已合併（merge commit 403b17e）。
- Vercel 專案 `stock-tracker-web`（team stevens-projects-d974539b），用本機已登入的 Vercel CLI 建立（Vercel MCP 連接器沒有寫入權限，403）。**尚未連 Git**。新增 `.vercelignore`（CLI 上傳時排除本機產物與資料檔）。
- 已在 Vercel 上驗證（Phase 2 列的未知數都解了）：
  - 建置指令產生的 `.vercel/output`（Build Output API）會被直接採用；遠端建置約 25 秒。
  - `/api/(.*)` → function 的路由、`__path`、安全標頭（X-Frame-Options 等）、非 GET 缺標頭 403 都正常。
  - Function 跑在 hnd1（`x-vercel-id: hkg1::hnd1::…`）。
  - Preview 部署預設受 Vercel Authentication 保護（未授權 302）；以 `vercel curl` 測：`/api/me` → 401、登入 → 500「尚未設定 TURSO_DATABASE_URL」（預期，Preview 沒接 DB）。
- 注意：新專案第一次 `vercel deploy` 即使沒加 `--prod` 也會成為 production（Phase 0 也遇過）。目前 production（stock-tracker-web-pied.vercel.app）沒有任何環境變數 → 所有 API 回 500，只露出前端靜態檔，沒有資料。之後部署請一律明確指定 `--target preview` 或 `--prod`。
- 環境變數現況：Preview 有測試用 `AUTH_PASSWORD_HASH`／`SESSION_SECRET`（測試密碼在 `~/stock-tracker-test/web/vercel-preview-password.txt`）；Production 全空。
- 待使用者：建 Turso 正式 DB（東京 aws-ap-northeast-1）＋ token；設定正式登入密碼；決定是否連 Git 自動部署；之後 `vercel deploy --prod` → 從桌面版匯出 JSON → 網頁版匯入。
- Turso 正式 DB：`stock-tracker`（org stevennlee，group default = AWS AP NorthEast Tokyo，一般 libSQL，非 TursoDB beta），2026-12-01 在 Turso 網頁建立。`TURSO_DATABASE_URL` 已設進 Vercel Production。token 由使用者在 Turso 網頁建立、經 `scripts/vercel-setup-prod-env.sh` 直接寫入（不經手）。
- 2026-12-01 22:35：Production 正式部署（stock-tracker-web-pied.vercel.app）。登入保護正常（未登入 401、偽造 cookie 401、function 在 hnd1）。但第一次連 Turso 回 HTTP 400（initSchema 第一句就失敗）→ 與 Phase 0 相同症狀，推斷 token 貼錯。`scripts/vercel-setup-prod-env.sh token` 加了只重設 token 的模式與形狀檢查（eyJ 開頭、3 段、長度 ≥100；貼成網址會直接提示），請使用者重貼。
- 2026-12-01 22:45：使用者重貼 token（形狀檢查通過）後重新部署，Production 連上 Turso：錯誤密碼回 401「密碼錯誤」（initSchema＋登入限流寫入成功）。`vercelEntry.ts` 加了 `diagnoseTurso()`：DB 初始化失敗時以原始 HTTP 請求重打 Turso，把伺服器訊息與 token 形狀（長度／段數，不含內容）寫進日誌（libsql HTTP client 會丟掉非 JSON 錯誤內容，只剩「HTTP status 400」）。
- 下一步（使用者操作）：桌面版「設定 → 匯出全部資料（JSON）」→ 網頁版登入 →「設定 → 匯入（JSON）」→ 對照總覽／持倉／交易紀錄。匯入檔上限約 4.4MB。
- 資料搬移：使用者決定直接在網頁版重新建立資料（原資料在舊 Windows 單機版）。備案：若還找得到 Windows 版的 `stock-tracker.db`（含 -wal/-shm），可用 Mac 桌面版「匯入（JSON 或 .db）」讀進來 → 匯出 JSON → 網頁版匯入。

## Google 帳號登入（2026-12-01 晚，取代密碼登入）
- 使用者決定：只留 Google 登入；白名單只有使用者自己的 Gmail；Google Cloud 由 Claude 在 Chrome 建立。
- 流程：`/api/auth/google/start` → Google（授權碼＋PKCE S256＋state＋nonce，只要 `openid email`，`prompt=select_account`）→ `/api/auth/google/callback` 用授權碼向 token endpoint 換 id_token，檢查 iss／aud／exp／nonce／email_verified，Email 必須在 `ALLOWED_GOOGLE_EMAILS` → 發 session cookie（`sub = google:<email>`，每次請求重查白名單，移出白名單立即失效）。OAuth 暫存 cookie `st_oauth`（SameSite=Lax、Path=/api/auth/google、10 分鐘）。callback 回一個同站頁面再跳首頁，讓 SameSite=Strict 的 session cookie 在下一次導覽就帶上。失敗導回 `/?login_error=<code>`。
- 密碼登入保留在程式裡，但只有設了 `AUTH_PASSWORD_HASH` 才開放（本機開發與測試用）；正式環境已移除該變數。`/api/auth/config`（不需登入）回報可用的登入方式。
- 環境變數（Production）：`SESSION_SECRET`、`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`ALLOWED_GOOGLE_EMAILS`、`PUBLIC_BASE_URL`（固定導回網址基底）、`TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN`。
- Google Cloud：專案 `stock-tracker-web`；Google Auth Platform 外部、**測試**狀態、測試使用者只有使用者本人（等於 Google 端再一層白名單）；Web 用戶端導回網址：正式網址＋`http://localhost:5174/api/auth/google/callback`。測試狀態下 Google 會顯示「尚未驗證」提示，按繼續即可。
- 設定腳本：`sh scripts/vercel-setup-prod-env.sh google`（ID＋密鑰）或 `google-secret`（只貼密鑰），含格式檢查。
- 測試：`scripts/lib/web-api-suite.mts` 加 7 個 Google 測試（模擬 token endpoint：PKCE verifier 對 challenge、state／過期／取消、白名單外、未驗證 Email、aud／nonce／iss／exp 錯誤、換 token 失敗、白名單移除即失效、只留 Google），原始碼與打包版各 25/25。
- 實測：使用者在正式網站用 Google 登入成功；移除 `AUTH_PASSWORD_HASH` 後 `/api/auth/config` = `{google:true,password:false}`、密碼登入 404。
- 未清：Preview 環境還留著 Phase 3 驗證用的測試 `AUTH_PASSWORD_HASH`／`SESSION_SECRET`（Preview 受 Vercel Authentication 保護且沒接 DB）。

## Vercel 連 GitHub 自動部署（2026-12-01）
- `stock-tracker-web` 已用 `vercel git connect` 連上 `stevenpst88/stock-tracker-desktop`，Production Branch = `main`：合併進 main 自動部署正式版；其他分支與 PR 自動產生 Preview（受 Vercel Authentication 保護、沒接資料庫，只用來看建置是否成功）。
- 建置設定以 repo 內的 `vercel.json` 為準（`ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci`、`npm run build:web`）；專案頁顯示的 Framework 預設值會被它覆蓋。注意 `package.json` 的 `build` 是 electron-forge，不能拿掉 `vercel.json` 的 buildCommand。
- 手動部署仍可用：`npx vercel deploy --prod --scope stevens-projects-d974539b`（一律明寫 `--prod` 或 `--target preview`）。

## 行情功能（2026-12-01）
- 內容：美元／台幣（TWD=X）、WTI（CL=F）、Brent（BZ=F）、加權指數（^TWII）、那斯達克綜合指數（^IXIC），資料來源 Yahoo Finance。
- 畫面：總覽頁最上方一排行情小卡（每 60 秒自動更新、頁面隱藏時暫停）；側欄新「行情」頁：
  - 疊加比較：可勾選序列，各自以區間第一個交易日為 0% 換成漲跌 %，台美假日不同時沿用前一日收盤（`normalizeOverlay`）。
  - K 線：加權／那斯達克切換，K 棒＋MA5/20/60＋成交量（日 K 多抓 100 天暖身，讓 MA60 從畫面第一天就有值）。
- 程式：`shared/market.ts`（代號設定、`sma`、`normalizeOverlay`）、`YahooFinanceProvider.fetchTickerQuote/fetchTickerBars`（日期用交易所 gmtoffset 換算當地日）、`server/services/market.ts`（記憶體快取：報價 60 秒、日 K 15 分鐘，不寫 DB）、`/api/market/board`、`/api/market/history?key=&range=`（需登入）、IPC `market:board`／`market:history`。
- Yahoo 注意：^TWII 當天那根成交量為 0（盤後才補），畫面照樣顯示。
- 2026-12-02 補：疊加圖滑鼠提示同時顯示 % 與實際數字（`alignCloses` 對齊實際收盤）；行情頁新增「美元／台幣匯率（1 美元兌台幣）」走勢圖，Y 軸為匯率金額，附最新／區間變化／最高／最低。
- 測試：`scripts/test-market.mts`（6）、web-api 套件加行情路由（原始碼／打包版各 26）。

## 回測用：把雲端資料拉到本機（2026-12-01）
- 決策（使用者同意）：資料只在網頁版（Turso）維護一份；回測前單向拉快照到本機，不做雙向同步、不在本機另存一份正本。
- 指令：第一次 `npm run snapshot -- --setup`（貼上 Turso **Read Only** token，存在 `~/.stock-tracker/snapshot.env`，權限 600）；之後 `npm run snapshot`。
- 產出：`~/stock-tracker-snapshots/`（資料夾 700、檔案 600）
  - `stock-tracker-YYYYMMDD-HHmm.db`：與 app 相同 schema 的 SQLite，回測程式（Python sqlite3 / pandas）直接讀；`latest.db` 永遠是最新一份。
  - 同名 `.json`：app 匯出格式，可在桌面版「匯入」。
- 只讀：對雲端只做 SELECT／PRAGMA（`dumpTables`），本機用 `initSchema`＋`importTables` 重建；token 是 Turso Read Only，實測寫入會被 Turso 擋（`SQL write operations are forbidden`）。
- 注意：快照只有帳務資料（股票、交易、FIFO 批次、已實現損益、配息、設定）；歷史股價不在 DB 裡，回測需另抓（可沿用 `YahooFinanceProvider.fetchTickerBars`）。
- 程式：`scripts/pull-snapshot.mts`、`scripts/lib/snapshot.mts`；測試 `scripts/test-snapshot.mts`（4）。

## 漲跌顏色可自訂（2026-12-02）
- 預設改為台股慣例「紅漲綠跌」；設定頁「漲跌顏色」可一鍵切換「綠漲紅跌（美股慣例）」或用顏色選擇器自訂，停手 0.4 秒自動儲存。
- 存在 DB settings `color_up` / `color_down`（#RRGGBB；網頁版寫入白名單＋格式驗證）。桌面與網頁各自的資料庫各記一份。
- 實作：`src/theme/UpDownColors.tsx`（Provider 讀設定 → 設 CSS 變數 `--up`/`--down`；`useUpDown()` 給 SVG 圖表用）、`src/index.css` 以 Tailwind `@theme` 定義 `text-up`／`text-down`／`bg-up/15`…。套用處：金額顯示（CurrencyDisplay）、行情小卡、行情頁（匯率區間變化、K 棒、成交量、提示框）、分析頁（期間／今日漲跌、每日損益長條）、雷達（漲跌 %、法人買賣超、K 棒）。
- 不屬於漲跌的紅綠維持原樣：規則符合／不符合、交易類型（賣出）、雷達訊號好壞（勝率、RSI、法人訊號）、錯誤訊息。

## 手續費折扣與對帳（2026-12-02）
- 起因：使用者用券商「證券未實現彙總」CSV 對帳，發現成本與現值有落差。比對後：券商手續費為 **2.8 折**（`floor(成交金額 × 0.1425% × 0.28)`，5 檔反推全吻合）；券商現值＝市值－預估賣出手續費（同折扣）－證交稅（ETF 0.1%、個股 0.3%），app 原本已扣賣出費用但用全額費率。
- 新設定（設定頁「手續費（券商折扣）」）：`brokerage_discount`（0.01～1，UI 以「折」輸入）、`brokerage_min_fee`（整數元）。新增交易試算、總覽現值都套用。
- 「重算現有交易手續費」：預覽會變動的交易與合計差額 → 確認 → 先備份（網頁：DB 內備份可下載；桌面：VACUUM INTO 到 userData/backups）→ 更新手續費並 `rebuildLedger` 依日期重建全部 FIFO 批次與已實現損益（避開「已部分賣出的買入不能改」的限制）。只重算手續費；證交稅保持使用者輸入值，與規定試算不同的賣出另外列出提醒。
- 用使用者快照複本驗證：設 2.8 折＋修正一筆資料後，6 檔的成本與現值與券商完全一致（個別現值差 1～4 元為券商捨入差）。
- 程式：`server/services/feeConfig.ts`、`server/services/fees.ts`、`fifo.ts` `calcBrokerage`、`transactions.ts` `rebuildLedger`；API `GET/POST /api/fees/recalc`、IPC `fees:recalc-preview/apply`；測試 `scripts/test-fees.mts`（6）。
## PWA＋手機版面（2026-12-02）
- PWA：`public/manifest.webmanifest`（standalone、深色主題、繁中）、`public/icons/`（由 `resources/icon.icns` 產生；原圖最大 256px，之後可換更清晰的大圖）、`public/sw.js`、`index.html` iOS meta（apple-touch-icon、black-translucent 狀態列、viewport-fit=cover）。只在網頁版正式建置註冊 service worker（Electron、開發模式不註冊）。
- Service worker 策略：`/api/*` 一律不攔截、不快取（帳務與登入必須即時）；頁面網路優先、離線才用快取；`/assets/*`（檔名含雜湊）快取優先；圖示／manifest 先回快取再背景更新。`sw.js`、manifest 在 Vercel 設 `Cache-Control: no-cache`。
- 手機版面（< 768px，Tailwind `md`）：側欄隱藏 → 底部導覽列（總覽／持倉／行情／交易／更多；更多＝分析、規則檢查、設定、登出）；網頁版手機隱藏頂部標題列；`h-dvh`＋safe-area 內距；頁面內距 `p-4 md:p-6`；持倉、交易紀錄改卡片列表；年度損益、規則檢查表格可左右滑動；Modal 限高可捲動；交易表單手機兩欄。
- 驗證：內建瀏覽器手機尺寸截圖（持倉、總覽、交易、新增交易表單、更多選單、行情）；Chrome 實測 service worker 註冊並啟用、快取只有外殼、沒有任何 `/api`（測完已取消註冊）；1280px 版面不變；桌面版（最小寬 900px）維持側欄。內建瀏覽器本身不支援 service worker（註冊失敗是它的限制）。
- 安裝：iPhone Safari →「分享」→「加入主畫面」；Android Chrome → 選單「安裝應用程式」。

## 編輯交易可改股票（2026-12-02）
- 使用者要把記錯檔的交易（0056 → 0050）改回來，但編輯視窗的「股票」欄位是鎖住的灰色框。改成下拉選單，可換成其他已建立的股票，並提示「會把這筆交易從 A 移到 B；持股與損益會一併重算」。
- 後端 `updateTransaction` 本來就會先還原舊 FIFO 影響、更新股票、再用新股票重建；已被部分賣出的買入仍會被擋下並說明原因。新增 API 測試（移動後持股在新股票、舊股票沒有）。

## 券商 CSV 對帳與修正（2026-12-02）
- 起因：用券商「證券未實現」CSV 對帳時，總表只能看出股數與總成本不符；逐批明細才抓得出日期（年份打錯）、單價打錯、記錯檔等輸入錯誤。使用者要求能直接用券商 CSV 修正資料。決定：逐項預覽、勾選後套用；逐批明細＋彙總都支援。
- 位置：設定頁「券商 CSV 對帳」。選檔（UTF-8，失敗改 Big5）→ 前端解析（`shared/brokerCsv.ts`，合計列與非現股略過）→ `reconcile.preview` 唯讀產生計畫 → 勾選 → `reconcile.apply`（先備份：網頁＝DB 內備份可下載；桌面＝VACUUM INTO）→ 同一筆寫入交易修改後 `rebuildLedger` 整本重建 FIFO → 套用後自動再對一次。
- 逐批明細的配對（`server/services/reconcile.ts`）：委託書號（備註 `委託書:xxx`）→ 同日同股數 → 同股數同價 → 同日同價 → 同股數（日期最近）。建議類型：修正（日期／單價／股數／手續費，手續費取券商「付出成本－股數×成交價」）、移到正確股票（券商有、app 這檔沒有，而別檔有同日同股數或價格相近的買入）、新增買入（app 沒有這批）、刪除配息。
- 配息連帶：修正後，若自動同步的配息股數與「該除息日當天（買賣日期 ≤ 除息日）持股」對不上，列為「刪除後重新同步」（預設勾選）；手動輸入的配息只提醒。檢查範圍包含 CSV 內所有股票，所以先套用買入、之後才處理配息也不會漏。
- 不自動處理（只在「請自行確認」列出）：app 有、券商沒有的批次；已被部分賣出的批次有差異；找不到名稱對應的股票；彙總的差異（彙總沒有日期，只比股數與總成本）。
- API `POST /api/reconcile/preview|apply`（輸入驗證、CSRF 標頭）、IPC `reconcile:preview|apply`；測試 `scripts/test-reconcile.mts`（7）＋ API 套件新增 1 項。

## 台股即時報價（2026-12-02）

**問題**：網頁股價最壞落後約半小時。三層延遲疊加：Yahoo 台股本身延遲（開盤 15 分鐘後仍無當日資料）＋後端 price_cache TTL 15 分鐘＋頁面每 5 分鐘輪詢。

**做法**
- 報價來源：`server/providers/twseMisProvider.ts` 抓證交所即時行情（mis.twse.com.tw，tse／otc 一次批次查）；`twQuoteProvider.ts`（繼承 Yahoo provider，name 仍為 `yahoo`，快取與雷達等其他方法不變）對證交所查不到的代碼或整個端點失敗時逐檔退回 Yahoo。證交所端點無官方文件，格式若改只會退回 Yahoo，不會壞掉。
- 現價判讀：`z` 是最新一個撮合 tick 的成交價，該 tick 沒成交時為 `-`（盤中常見）。依序退 `trade.z` → 最佳買賣價中間值 → 昨收。
- 盤中縮短：`shared/twHours.ts`。台北時間週一至週五 09:00–13:35 為盤中：後端快取 TTL 取 min(設定值, 15 秒)、頁面每 20 秒刷新；盤後與假日維持設定值與 5 分鐘。盤中抓的快取收盤後視為過期（再抓一次最終收盤價）。不維護國定假日表（假日只是多打幾次、拿到的仍是上個交易日收盤）。
- 畫面：總覽「股價更新」旁標示「證交所即時」，有任何一檔退回 Yahoo 時改標「部分延遲報價」（`PortfolioSummary.pricesDelayed`）。

**免費方案限制（單人使用，估算）**
- Vercel Hobby：每次刷新約 1 次 function 呼叫；盤中每 20 秒一次、每天 4.6 小時約 830 次，一個月約 2 萬次，遠低於免費額度（百萬等級）；function 單次上限 10 秒，一次刷新約 1–3 秒。Hobby 限非商業用途。
- Turso 免費：每次刷新讀約數百列、寫 9 列快取；一個月讀約數百萬列、寫約 20 萬列，遠低於免費額度。
- 證交所 MIS：非正式 API，無登入也無公開額度；後端快取 15 秒＋批次查詢，一次刷新只打 1 個請求。曾有大量請求被封 IP 的紀錄，單人用量遠低於會被擋的程度，但 Vercel 共用出口 IP 是否被擋要靠上線後觀察（被擋會自動退回 Yahoo）。
- Yahoo：非官方，僅作備援與歷史資料、美股與匯率。
