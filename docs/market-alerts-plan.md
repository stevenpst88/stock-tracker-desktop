# 市場風險燈號：規劃與進度（起草 2026-12-03）

## 需求
打開 stock tracker 就能看到影響台股的因素警示：美債殖利率、恐慌指數、法人買賣超，
加上六大面向（美股科技/半導體、匯率資金、總經與貨幣政策、產業基本面、籌碼情緒、地緣政治與貿易）。

## 分類
A 自動數值燈號 / B 事件行事曆 / C 質化（不亮燈）

| 面向 | A | B | C |
|---|---|---|---|
| 美股科技半導體 | SOX、那斯達克、TSM ADR 與溢價 | Nvidia / CSP 財報 | AI 資本支出 |
| 匯率資金 | USD/TWD、DXY、10Y | | 台美利差（需利率手動維護） |
| 總經政策 | 10Y | FOMC、CPI、PCE、非農 | 點陣圖/聲明鷹鴿；景氣燈號、外銷訂單(月更) |
| 產業基本面 | 持股月營收年增 | 每月10日營收、法說會 | 庫存循環、AI 投報率 |
| 籌碼情緒 | 外資現貨、投信、台指期未平倉、融資餘額、成交值、VIX | | 融資維持率(來源未確認) |
| 地緣貿易 | 油價(代理指標) | | 關稅、管制、區域衝突 |

## 資料源實測 2026-12-03（僅本機，Vercel 端未測）
- OK Yahoo: ^TNX ^VIX ^SOX ^IXIC TWD=X DX-Y.NYB TSM 2330.TW NVDA MSFT
- OK TWSE: BFI82U、T86、MI_MARGN、openapi t187ap05_L(月營收)、t187ap03_L(產業別)、FMTQIK(成交值)
- OK TAIFEX openapi 三大法人期貨（實測時最新為 12/01，比現貨慢一天，原因未查）
- OK data.gov.tw 6099 景氣燈號（只驗到 metadata）
- 失敗 FRED CSV（逾時）；台版 VIX、融資維持率、外銷訂單未測
- 上櫃公司需另接櫃買資料（未測）

## 分階段（提案）
1. 總覽燈號卡＋自動數值指標＋持股產業曝險
2. 事件倒數（手動維護清單起步）、持股月營收、期貨/融資、景氣燈號
3. 質化面向（手動註記或 AI 新聞摘要）、推播、門檻回測

## 待決定
位置（建議總覽頁頂）、持股分析是否提前（建議是）、門檻可否自訂、質化面向作法

模擬畫面：docs/mockups/market-risk.html（版型 A 面向卡片 / B 左右分欄，已選 A）

## 2026-12-03 定案與第一階段
已核准：版型 A（資產三格放風險卡上方）、持股曝險併入第一階段、質化面向只做清單＋筆記、門檻第一版固定、點指標看依即時數值產生的解說。
第一階段已實作（分支 feat/market-risk）：shared/risk.ts、server/services/risk.ts、src/components/MarketRisk.tsx、API risk/board、risk/sectors、scripts/test-risk.mts。
解說為規則產生（非 AI），只列影響與可檢查事項，不給買賣建議。
未做：事件倒數、月營收、期貨/融資、油價燈號、景氣燈號（第二階段）；質化筆記、推播、回測（第三階段）。

## Jarvis AI 解讀（方案 B，2026-12-03 選定）
- 網頁版：POST /api/risk/commentary（Bearer JARVIS_INGEST_TOKEN，未設則 404，只能寫這一項）；GET 需登入。通過核對的「市場＋新聞綜合分析」附在同一筆的 analysis；沒通過就省略這個欄位。若當日指標解讀未通過核對但綜合分析通過，仍以 `text: ""` 附 `analysis` 回傳，畫面提示今日指標解讀未通過核對並顯示今日綜合分析，不卡在前一天。
- 產生器：`scripts/jarvis-risk-commentary.mts`（支援 `--dry-run`、`--retry-if-missing`）；設定檔 `~/.stock-tracker-jarvis.env`。核對失敗時會在 Obsidian 摘要與 `原文/data/YYYY-MM-DD.json` 留存每一版的退回規則與草稿，並在最後一行 stderr 列出各版退回摘要。
- 排程與自動重試（n8n + `~/jarvis-voice/agents/backtest-agent.py`）：
  - 主排程：週一至週六 07:30（Asia/Taipei）呼叫 `POST /risk-commentary`（`{"dry_run": false}`）。
  - 建議補跑排程（PR 合併後由幕僚長接線）：週一至週六 **08:00** 與 **08:30**（Asia/Taipei）各觸發一次重試，呼叫 `POST /risk-commentary` 帶 `{"dry_run": false, "retry_if_missing": true}`（對應 `backtest-agent.py` 加上 `--retry-if-missing` 旗標傳給 `scripts/jarvis-risk-commentary.mts`）。
  - 冪等行為：07:30 已產出通過核對的指標解讀時，08:00／08:30 會直接印出 `skipped: true` 並 `exit 0`，不呼叫 Ollama 也不覆寫存檔或網頁資料；僅在當日仍缺指標解讀時才重試，並沿用今日已通過核對的綜合分析。
