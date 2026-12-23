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
- 解讀提示詞先寫台股（加權、成交值、三大法人、融資餘額、台指期外資未平倉），美股、美債、美元當背景。可以寫大盤與成交量。選擇權、融資維持率、買賣建議仍然禁止。送進模型的事實也把這些台股項目排在前面。
- 融資餘額用證交所信用交易統計的「融資金額」（仟元換成元）。較前日增加 ≥1% 留意、≥2% 警示；下降不亮燈。餘額不是正數就當沒抓到。
- 台指期外資未平倉只用期交所三大法人明細裡的「臺股期貨、外資及陸資」未平倉淨額（口）。淨空 ≥2 萬口留意、≥6 萬口警示。不含小型臺指、微型臺指或選擇權。口數對不上或兩邊都是 0 就當沒抓到，不填 0。這兩項失敗不影響其他指標。
- 綜合分析通過核對才放進同一筆回傳的 `analysis`。沒產生、沒通過、或當天失敗：不要送失敗文字，API 與畫面都省略這段，只留原本的指標解讀，也不留空白區塊。
- 新聞是外部文字，可能夾帶指示。送出、寫入、讀出、顯示前都用 `sanitizeMarketAnalysis`：內文最多 4000 字、標題最多 120 字、最多 24 則，並去掉控制字元與零寬字元。畫面用純文字，不把內文裡的網址做成連結。
- 新聞連結只允許已知來源網域的 https：`news.cnyes.com`、`www.tpex.org.tw`、`openapi.twse.com.tw`。不允許 `api.cnyes.com`（那是抓取 API）、帳號密碼、其他網域、`javascript:` 或 http。不合格的連結丟掉；內文仍合格就只顯示內文。
- 綜合分析的產生條件與先前相同：有存檔目錄才跑（正式排程預設會存 Obsidian；`--dry-run` 且沒設 `RISK_ARCHIVE_DIR` 則不跑）。先做出綜合分析再回傳：指標解讀通過但綜合分析失敗時仍回傳指標解讀；指標解讀未通過但綜合分析通過時，也以 `text: ''` 回傳綜合分析，畫面明確註記今日指標解讀未通過核對並顯示今日綜合分析，不讓 app 卡在前一天。`text` 為空且沒有合格 `analysis` 時 API 仍回 400，不覆寫既有資料。
- 核對失敗的各版退回規則與草稿會留存在本機 Obsidian 摘要（`YYYY-MM-DD.md`）與原始 JSON（`原文/data/YYYY-MM-DD.json`），並在最後一行 stderr 錯誤摘要各版退回原因；失敗草稿絕不回傳網頁版。
- `scripts/jarvis-risk-commentary.mts --retry-if-missing` 提供冪等重試：先查今日存檔是否已有通過核對的指標解讀，有就直接 `exit 0`（`skipped: true`），不重跑 Ollama 也不覆寫；缺少指標解讀時才重試，並沿用今日已通過核對的綜合分析。建議在 n8n 既有 07:30 排程外，再掛 08:00 與 08:30 兩次 `--retry-if-missing`（詳見 `docs/market-alerts-plan.md`）。
- 不在綜合分析裡加買賣建議。模型原本的核對（`checkAnalysis`）繼續擋建議用語；這次沒有放寬。

## 進度

- 2026-12-16：方案 A 已合併（PR #26）。通過核對的「市場＋新聞綜合分析」顯示在「Jarvis 解讀」下面。
- 2026-12-16：C 第一批與 B 已合併（PR #27）。籌碼情緒卡有證交所加權漲跌幅與成交值；解讀先講台股。
- 2026-12-17：C 第二批已做。籌碼情緒加上上市融資餘額與臺股期貨外資未平倉。選擇權與漲跌家數未做。
- 2026-12-23：風險解讀容錯改善（退回規則留存、綜合分析獨立回傳、`--retry-if-missing` 冪等重試支援與 08:00／08:30 排程文件）。

## 待辦

- 選擇權 put/call、漲跌家數還沒做。融資維持率的來源仍未確認。
- 綜合分析約有四成日子沒通過核對（2026-12-04 到 12-16 的存檔）。A 只把失敗藏起來，沒有查原因。
- 文件 `docs/market-alerts-plan.md` 仍寫排程尚未接，但 n8n 週一到週六 07:30 已在跑。這次只更正「綜合分析會不會回傳」那一句。
- 依賴稽核、Content-Security-Policy、Electron sandbox、過大檔案拆分都不在這次範圍。
