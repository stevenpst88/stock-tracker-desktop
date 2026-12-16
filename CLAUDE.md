# stock-tracker-desktop

台股資產管理。同一套畫面有 Electron 桌面版與網頁版（Vercel）；持股、交易、對帳、市場風險燈號與 Jarvis 解讀共用 `shared/` 與 `server/`。

這個 repo 是公開的。可見性要不要改由 Steven 決定，程式改動不要自行把 repo 改成 private。

## 架構

- `src/`：React 畫面。總覽的市場風險卡在 `src/components/MarketRisk.tsx`。
- `shared/`：桌面與網頁共用的型別與純函式（風險燈號、綜合分析送出前的清理）。
- `server/`：API、驗證、SQLite／libsql。Jarvis 寫入 `POST /api/risk/commentary`，存在 `settings.risk_commentary`；讀取要登入。
- `electron/`：桌面行程。解讀走同一支 `readCommentary`。
- `scripts/jarvis-risk-commentary.mts`：每天在 Jarvis 主機跑。本機 Ollama 產生指標解讀；有存檔目錄時才產生「市場＋新聞綜合分析」。新聞來源是證交所、櫃買、鉅亨（`scripts/lib/news.mts`）。綜合分析的核對在 `scripts/lib/news-analysis.mts`。Obsidian 筆記在 `scripts/lib/news-archive.mts`。
- 本機驗證用 `npm test` 與 `npm run lint`。不靠 GitHub Actions 的 PR CI。

## 重要決定

- 指標解讀（`buildPrompt`、`checkCommentary`、`RiskCommentary.text`）只看風險指標，不含新聞，也不給買賣建議。綜合分析是另外一段，不得改這段的內容或核對規則。
- 上市加權漲跌幅與成交值放在既有的「籌碼情緒」面向，不另開第五面向。資料是證交所 FMTQIK（`www.twse.com.tw` 公開 JSON）：這個月抓不到就兩項都顯示無資料，不用上個月冒充今天，也不填 0。這個月有資料時才併上個月，讓月初能算前 5 日均量。其他指標各自抓、互不拖垮。
- 成交值燈號只看「今日 ÷ 前 5 日平均」：≤70% 留意、≤50% 警示；高於均量只顯示比例。加權沿用指數跌幅門檻（≤ -2% 留意、≤ -3.5% 警示）。門檻是固定值，沒有回測。
- 解讀提示詞先寫台股（加權、成交值、三大法人），美股、美債、美元當背景。可以寫大盤與成交量。融資、期貨、買賣建議仍然禁止。送進模型的事實也把這幾項台股排在前面。
- 綜合分析通過核對才放進同一筆回傳的 `analysis`。沒產生、沒通過、或當天失敗：不要送失敗文字，API 與畫面都省略這段，只留原本的指標解讀，也不留空白區塊。
- 新聞是外部文字，可能夾帶指示。送出、寫入、讀出、顯示前都用 `sanitizeMarketAnalysis`：內文最多 4000 字、標題最多 120 字、最多 24 則，並去掉控制字元與零寬字元。畫面用純文字，不把內文裡的網址做成連結。
- 新聞連結只允許已知來源網域的 https：`news.cnyes.com`、`www.tpex.org.tw`、`openapi.twse.com.tw`。不允許 `api.cnyes.com`（那是抓取 API）、帳號密碼、其他網域、`javascript:` 或 http。不合格的連結丟掉；內文仍合格就只顯示內文。
- 綜合分析的產生條件與先前相同：有存檔目錄才跑（正式排程預設會存 Obsidian；`--dry-run` 且沒設 `RISK_ARCHIVE_DIR` 則不跑）。先做出綜合分析再回傳，失敗仍回傳指標解讀。
- 不在綜合分析裡加買賣建議。模型原本的核對（`checkAnalysis`）繼續擋建議用語；這次沒有放寬。

## 進度

- 2026-12-16：方案 A 已合併（PR #26）。通過核對的「市場＋新聞綜合分析」顯示在「Jarvis 解讀」下面。
- 2026-12-16：C 第一批與 B 已做。籌碼情緒卡加上證交所加權漲跌幅與成交值（對前 5 日均量）；解讀提示詞改為先講台股。融資與台指期未做。

## 待辦

- C 第二批（還沒做，等這個 PR 合併後）：融資餘額、台指期外資未平倉。選擇權 put/call、漲跌家數也還沒做。
- 綜合分析約有四成日子沒通過核對（2026-12-04 到 12-16 的存檔）。A 只把失敗藏起來，沒有查原因。
- 文件 `docs/market-alerts-plan.md` 仍寫排程尚未接，但 n8n 週一到週六 07:30 已在跑。這次只更正「綜合分析會不會回傳」那一句。
- 依賴稽核、Content-Security-Policy、Electron sandbox、過大檔案拆分都不在這次範圍。
