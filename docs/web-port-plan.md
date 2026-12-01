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
- 規則：`server/` import 一律帶 `.ts`、型別用 `import type`（tsconfig 開 `allowImportingTsExtensions`），讓 `node --experimental-strip-types` 直接跑測試；service 不依賴外鍵／ON DELETE CASCADE（Turso 預設不強制外鍵）。
- 刻意的行為差異：刪除仍有交易的股票、刪除已部分賣出的買入 → 明確錯誤訊息（原本是 SQLite 外鍵錯誤）。FIFO 扣庫存 UPDATE 帶「剩餘量足夠」條件（第二道防線）。
- 測試：`scripts/test-db-core.mts`（16 個，含並發賣出、worker_threads 模擬兩個 instance、libsql→sqlite 匯出入），既有 test-data-portability（改 async）、test-rules 全過；`npm run lint` 過；Node 22 桌面 smoke test（假資料 userData）IPC 與 UI 正常、重啟不重跑遷移。
- 注意：libsql 本機 `file:` 驅動是同步的，同一執行緒兩個 client 搶寫入鎖會互卡到 busy timeout；多 instance 測試要用 worker_threads。`:memory:` 不可用。
- Phase 2 待辦提醒：網頁端要 `createLibsqlDb({ url, authToken })` ＋ `initSchema(db)`（冷啟動只多一次 SELECT）；`.db` 匯入與 VACUUM 備份是桌面專屬。
