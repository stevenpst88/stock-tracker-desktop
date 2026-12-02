// 績效指標（純計算，前後端共用）：XIRR、總報酬、「同樣資金流改買基準」的對照。
// 現金流一律是投資人視角：買進為負，賣出／配息／期末市值為正。日期 'YYYY-MM-DD'。

export interface CashFlow {
  date: string;
  amount: number;
}

export interface BenchmarkResult {
  key: '0050' | 'taiex';
  label: string;
  /** 年化報酬率（小數，0.08 = 8%）；期間太短或算不出來為 null */
  xirr: number | null;
  /** 累計報酬率（小數）；null = 沒有可比較的資料 */
  returnPct: number | null;
  /** 只含價格、不含配息（加權指數） */
  priceOnly: boolean;
}

export interface PerformanceResult {
  asOf: string;           // YYYY-MM-DD
  since: string | null;   // 第一筆交易日
  days: number;           // since → asOf 的天數
  invested: number;       // 總投入（所有買進的現金合計）
  terminalValue: number;  // 目前持股淨值（已扣預估賣出費用）
  totalReturn: number | null;
  totalReturnPct: number | null;
  /** 含配息 */
  xirr: number | null;
  /** 不含配息 */
  xirrExDividends: number | null;
  benchmarks: BenchmarkResult[];
}

/** XIRR 太短的期間年化會失真（幾天賺 1% 變成年化幾千%），低於這個天數回 null */
export const MIN_XIRR_DAYS = 30;

const DAY_MS = 86_400_000;
const dayNum = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY_MS;

/** 兩個 YYYY-MM-DD 之間的天數 */
export function daysBetween(from: string, to: string): number {
  return Math.round(dayNum(to) - dayNum(from));
}

/**
 * 年化報酬率（money-weighted，Actual/365）。
 * 需要至少一正一負、期間 ≥ MIN_XIRR_DAYS；算不出來回 null。
 */
export function xirr(flows: CashFlow[]): number | null {
  const fs = flows.filter(f => Number.isFinite(f.amount) && f.amount !== 0);
  if (fs.length < 2) return null;
  if (!fs.some(f => f.amount > 0) || !fs.some(f => f.amount < 0)) return null;
  const t0 = Math.min(...fs.map(f => dayNum(f.date)));
  const t1 = Math.max(...fs.map(f => dayNum(f.date)));
  if (t1 - t0 < MIN_XIRR_DAYS) return null;
  const ts = fs.map(f => (dayNum(f.date) - t0) / 365);
  const npv = (r: number): number => fs.reduce((s, f, i) => s + f.amount / Math.pow(1 + r, ts[i]), 0);

  // NPV 對 r 單調（現金流由負轉正的常見形狀），用二分法比牛頓法穩：r ∈ (-0.9999, 1000]
  let lo = -0.9999;
  let hi = 1000;
  let fLo = npv(lo);
  const fHi = npv(hi);
  if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (!Number.isFinite(fMid)) return null;
    if (Math.abs(fMid) < 1e-7 || (hi - lo) / 2 < 1e-12) return mid;
    if (fLo * fMid <= 0) { hi = mid; } else { lo = mid; fLo = fMid; }
  }
  return (lo + hi) / 2;
}

/** 把同一天的現金流合併、依日期排序 */
export function mergeFlowsByDate(flows: CashFlow[]): CashFlow[] {
  const m = new Map<string, number>();
  for (const f of flows) m.set(f.date, (m.get(f.date) ?? 0) + f.amount);
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([date, amount]) => ({ date, amount }));
}

/** 總投入、總報酬金額、總報酬率（總報酬／總投入）。flows 不含期末市值。 */
export function summarizeFlows(flows: CashFlow[], terminalValue: number): {
  invested: number; totalReturn: number | null; totalReturnPct: number | null;
} {
  let invested = 0;
  let net = 0;
  for (const f of flows) {
    if (f.amount < 0) invested += -f.amount;
    net += f.amount;
  }
  if (invested <= 0) return { invested: 0, totalReturn: null, totalReturnPct: null };
  const totalReturn = net + terminalValue;
  return { invested, totalReturn, totalReturnPct: totalReturn / invested };
}

export interface Close { date: string; close: number }

/** 收盤序列（依日期遞增）中，date 當天或之前最近一筆；之前沒有資料就用第一筆 */
export function closeOnOrBefore(closes: Close[], date: string): number | null {
  if (closes.length === 0) return null;
  let found = closes[0].close;
  for (const c of closes) {
    if (c.date <= date) found = c.close;
    else break;
  }
  return found > 0 ? found : null;
}

/**
 * 「同樣時間、同樣金額改買基準」的對照：
 * - 買進現金流（負）→ 用當日收盤買進份數
 * - 賣出／配息現金流（正）→ 從份數扣（最多扣到 0，超出的視為現金領回）
 * - dividends（每股配息）→ 以當日收盤再投入（價格指數沒有就不傳）
 * 期末：份數 × 最新收盤。回傳含期末的現金流算出的 XIRR 與累計報酬率。
 */
export function simulateBenchmark(
  flows: CashFlow[],
  closes: Close[],
  asOf: string,
  dividends: Array<{ date: string; perShare: number }> = [],
): { xirr: number | null; returnPct: number | null } {
  if (closes.length === 0) return { xirr: null, returnPct: null };
  type Ev = { date: string; kind: 'flow' | 'div'; amount: number };
  const events: Ev[] = [
    ...flows.map(f => ({ date: f.date, kind: 'flow' as const, amount: f.amount })),
    ...dividends.map(d => ({ date: d.date, kind: 'div' as const, amount: d.perShare })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === 'div' ? -1 : 1));

  let units = 0;
  const cash: CashFlow[] = [];
  for (const e of events) {
    const px = closeOnOrBefore(closes, e.date);
    if (px == null) continue;
    if (e.kind === 'div') {
      units += (units * e.amount) / px; // 配息再投入
    } else if (e.amount < 0) {
      units += -e.amount / px;
      cash.push({ date: e.date, amount: e.amount });
    } else {
      const wanted = e.amount / px;
      const sold = Math.min(units, wanted);
      units -= sold;
      cash.push({ date: e.date, amount: e.amount }); // 現金照樣領回
    }
  }
  const last = closeOnOrBefore(closes, asOf);
  if (last == null) return { xirr: null, returnPct: null };
  const terminal = units * last;
  const { totalReturnPct } = summarizeFlows(cash, terminal);
  return { xirr: xirr([...cash, { date: asOf, amount: terminal }]), returnPct: totalReturnPct };
}
