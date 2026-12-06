// 資產走勢圖的 B（買進）／S（賣出）／H（高點）標記：純函式，與畫面無關，方便測試。
export interface MarkerTxn { date: string; type: string }
export interface MarkerPoint { fullDate: string; value: number }

export interface ChartMark {
  /** 該點有買進（同日多筆合併成一個） */
  buy: boolean;
  sell: boolean;
  /** 走勢最高點 */
  high: boolean;
  buyCount: number;
  sellCount: number;
}

/**
 * 回傳與 points 等長的陣列：沒有標記的點為 null。
 * - 交易日期對齊到「同日；若該日不在圖上（休市日）就對到之後第一個點」，早於圖起點或晚於圖終點的交易不標。
 * - 同日多筆買（賣）合併成一個標記，買賣同日兩者並存。
 * - 高點取市值最高的點（同值取最早）；只有一個點或全為 0 時不標。
 */
export function buildMarks(points: MarkerPoint[], txns: MarkerTxn[]): (ChartMark | null)[] {
  const marks: (ChartMark | null)[] = points.map(() => null);
  if (points.length === 0) return marks;
  const get = (i: number): ChartMark =>
    (marks[i] ??= { buy: false, sell: false, high: false, buyCount: 0, sellCount: 0 });

  const first = points[0].fullDate;
  const last = points[points.length - 1].fullDate;
  for (const t of txns) {
    if (t.type !== 'BUY' && t.type !== 'SELL') continue;
    if (t.date < first || t.date > last) continue;
    const idx = points.findIndex(p => p.fullDate >= t.date);
    if (idx < 0) continue;
    const m = get(idx);
    if (t.type === 'BUY') { m.buy = true; m.buyCount++; } else { m.sell = true; m.sellCount++; }
  }

  if (points.length > 1) {
    let hi = 0;
    points.forEach((p, i) => { if (p.value > points[hi].value) hi = i; });
    if (points[hi].value > 0) get(hi).high = true;
  }
  return marks;
}

export type MarkerKey = 'B' | 'S' | 'H';
export const MARKER_STORAGE_KEY = 'asset-chart-markers';
export const ALL_MARKERS: Record<MarkerKey, boolean> = { B: true, S: true, H: true };

export function loadMarkerPrefs(storage?: Pick<Storage, 'getItem'>): Record<MarkerKey, boolean> {
  try {
    const raw = (storage ?? localStorage).getItem(MARKER_STORAGE_KEY);
    if (!raw) return { ...ALL_MARKERS };
    const o = JSON.parse(raw) as Partial<Record<MarkerKey, unknown>>;
    return {
      B: typeof o.B === 'boolean' ? o.B : true,
      S: typeof o.S === 'boolean' ? o.S : true,
      H: typeof o.H === 'boolean' ? o.H : true,
    };
  } catch {
    return { ...ALL_MARKERS };
  }
}

export function saveMarkerPrefs(p: Record<MarkerKey, boolean>, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(MARKER_STORAGE_KEY, JSON.stringify(p));
  } catch { /* 隱私模式或空間滿：忽略，只是不記住 */ }
}
