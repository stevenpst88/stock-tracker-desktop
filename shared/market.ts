// 行情（匯率、油價、指數）：桌面與網頁共用的設定、型別與純計算。

export type MarketKey = 'usdTwd' | 'wti' | 'brent' | 'taiex' | 'nasdaq';

export interface MarketTickerInfo {
  key: MarketKey;
  /** Yahoo Finance 代號 */
  ticker: string;
  label: string;
  unit: string;
  decimals: number;
  /** 疊加圖的線條顏色 */
  color: string;
  /** 可以畫 K 線（有成交量的指數） */
  candles: boolean;
}

export const MARKET_TICKERS: readonly MarketTickerInfo[] = [
  { key: 'usdTwd', ticker: 'TWD=X', label: '美元／台幣', unit: 'TWD', decimals: 3, color: '#f59e0b', candles: false },
  { key: 'wti',    ticker: 'CL=F',  label: 'WTI 原油',   unit: 'USD/桶', decimals: 2, color: '#a855f7', candles: false },
  { key: 'brent',  ticker: 'BZ=F',  label: 'Brent 原油', unit: 'USD/桶', decimals: 2, color: '#ec4899', candles: false },
  { key: 'taiex',  ticker: '^TWII', label: '加權指數',   unit: '點', decimals: 2, color: '#3b82f6', candles: true },
  { key: 'nasdaq', ticker: '^IXIC', label: '那斯達克',   unit: '點', decimals: 2, color: '#10b981', candles: true },
];

export const MARKET_KEYS: readonly MarketKey[] = MARKET_TICKERS.map(t => t.key);

export function marketInfo(key: MarketKey): MarketTickerInfo {
  return MARKET_TICKERS.find(t => t.key === key)!;
}

export type MarketRange = '1mo' | '3mo' | '6mo' | '1y';
export const MARKET_RANGES: readonly MarketRange[] = ['1mo', '3mo', '6mo', '1y'];
export const MARKET_RANGE_LABELS: Record<MarketRange, string> = { '1mo': '1 個月', '3mo': '3 個月', '6mo': '6 個月', '1y': '1 年' };

/** 區間起點（含 K 線均線暖身：多抓 90 天讓 MA60 從畫面第一天就有值） */
export function rangeStart(range: MarketRange, now = new Date(), warmupDays = 0): Date {
  const months = { '1mo': 1, '3mo': 3, '6mo': 6, '1y': 12 }[range];
  const d = new Date(now);
  d.setMonth(d.getMonth() - months);
  d.setDate(d.getDate() - warmupDays);
  return d;
}

export interface MarketQuote {
  key: MarketKey;
  value: number;
  change: number;
  changePct: number;
  /** 報價時間（ISO） */
  fetchedAt: string;
}

export interface MarketBoard {
  quotes: Partial<Record<MarketKey, MarketQuote>>;
  /** 抓失敗的項目（其餘照常顯示） */
  failed: MarketKey[];
  fetchedAt: string;
}

export interface MarketBar {
  date: string; // YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** 簡單移動平均；前 n-1 筆為 null */
export function sma(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
}

export type OverlayRow = { date: string } & Partial<Record<MarketKey, number>>;
type OverlaySeries = Partial<Record<MarketKey, { date: string; close: number }[]>>;

/**
 * 依日期聯集對齊各序列的「實際收盤價」：台股與美股、原油假日不同 → 某序列當天沒資料時
 * 沿用前一筆（forward-fill）；序列開始之前保持空白；忽略 0 與非數字。
 */
export function alignCloses(series: OverlaySeries): OverlayRow[] {
  const keys = (Object.keys(series) as MarketKey[]).filter(k => (series[k]?.length ?? 0) > 0);
  const byKey = new Map<MarketKey, Map<string, number>>();
  const dates = new Set<string>();
  for (const k of keys) {
    const m = new Map<string, number>();
    for (const p of series[k]!) {
      if (Number.isFinite(p.close) && p.close > 0) {
        m.set(p.date, p.close);
        dates.add(p.date);
      }
    }
    byKey.set(k, m);
  }
  const last = new Map<MarketKey, number>();
  return [...dates].sort().map(date => {
    const row: OverlayRow = { date };
    for (const k of keys) {
      const v = byKey.get(k)!.get(date);
      if (v !== undefined) last.set(k, v);
      const cur = last.get(k);
      if (cur !== undefined) row[k] = cur;
    }
    return row;
  });
}

/**
 * 疊加比較：每條序列以「區間內自己的第一筆收盤」為基準換成漲跌 %（對齊規則同 alignCloses）。
 */
export function normalizeOverlay(series: OverlaySeries): OverlayRow[] {
  const base = new Map<MarketKey, number>();
  return alignCloses(series).map(raw => {
    const row: OverlayRow = { date: raw.date };
    for (const k of Object.keys(raw) as (MarketKey | 'date')[]) {
      if (k === 'date') continue;
      const v = raw[k]!;
      if (!base.has(k)) base.set(k, v);
      row[k] = Math.round((v / base.get(k)! - 1) * 10000) / 100;
    }
    return row;
  });
}
