// 績效指標：用交易紀錄的現金流（transactions.net_amount，買進為負、賣出與配息為正）
// 加上目前持股淨值，算年化報酬率（XIRR）、總報酬，並和「同樣資金流改買 0050／加權」對照。
import type { DbExecutor } from '../db/types.ts';
import type { PriceService } from './prices.ts';
import type { MarketService } from './market.ts';
import { buildPortfolioSummary } from './portfolio.ts';
import {
  daysBetween, mergeFlowsByDate, simulateBenchmark, summarizeFlows, xirr,
} from '../../shared/performance.ts';
import type { BenchmarkResult, CashFlow, Close, PerformanceResult } from '../../shared/performance.ts';

const BENCH_TTL_MS = 5 * 60_000;
const BENCH_CODE = '0050';

interface BenchData {
  closes0050: Close[];
  divs0050: Array<{ date: string; perShare: number }>;
  closesTaiex: Close[];
}
// 基準資料與使用者無關，整個 process 共用；頁面載入才會打到，不跟報價輪詢綁在一起
const benchCache = new Map<string, { at: number; value: BenchData }>();

/** 台北時間的今天 YYYY-MM-DD */
function taipeiToday(nowMs: number): string {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
}

async function loadBenchmarks(
  priceService: PriceService, marketService: MarketService, from: string, asOf: string, nowMs: number,
): Promise<BenchData> {
  const key = `${from}:${asOf}`;
  const hit = benchCache.get(key);
  if (hit && nowMs - hit.at < BENCH_TTL_MS) return hit.value;
  const fromD = new Date(`${from}T00:00:00Z`);
  const toD = new Date(nowMs);
  const [h, d, t] = await Promise.all([
    priceService.getHistory(BENCH_CODE, fromD, toD).catch(() => []),
    priceService.getDividends(BENCH_CODE, fromD, toD).catch(() => []),
    marketService.getBarsRange('taiex', fromD, toD).catch(() => []),
  ]);
  const value: BenchData = {
    closes0050: h.map(p => ({ date: p.date, close: p.close })).sort((a, b) => (a.date < b.date ? -1 : 1)),
    divs0050: d.map(x => ({ date: x.date, perShare: x.perShare })),
    closesTaiex: t.map(b => ({ date: b.date, close: b.close })).sort((a, b) => (a.date < b.date ? -1 : 1)),
  };
  // 都抓不到就不快取，下次再試
  if (value.closes0050.length > 0 || value.closesTaiex.length > 0) benchCache.set(key, { at: nowMs, value });
  return value;
}

export async function buildPerformance(
  db: DbExecutor, priceService: PriceService, marketService: MarketService, now: () => number = Date.now,
): Promise<PerformanceResult> {
  const nowMs = now();
  const asOf = taipeiToday(nowMs);

  const rows = await db.all<{ date: string; type: string; amount: number }>(
    'SELECT date, type, SUM(net_amount) AS amount FROM transactions GROUP BY date, type ORDER BY date',
  );
  const all: CashFlow[] = rows.map(r => ({ date: r.date, amount: r.amount }));
  const exDiv: CashFlow[] = rows.filter(r => r.type !== 'DIVIDEND').map(r => ({ date: r.date, amount: r.amount }));
  const empty: PerformanceResult = {
    asOf, since: null, days: 0, invested: 0, terminalValue: 0,
    totalReturn: null, totalReturnPct: null, xirr: null, xirrExDividends: null, benchmarks: [],
  };
  if (all.length === 0) return empty;

  const flows = mergeFlowsByDate(all);
  const since = flows[0].date;
  const summary = await buildPortfolioSummary(db, priceService);
  const terminalValue = summary.totalValue;

  const withEnd = (fs: CashFlow[]): CashFlow[] => [...mergeFlowsByDate(fs), { date: asOf, amount: terminalValue }];
  const { invested, totalReturn, totalReturnPct } = summarizeFlows(flows, terminalValue);

  const bench = await loadBenchmarks(priceService, marketService, since, asOf, nowMs);
  const benchmarks: BenchmarkResult[] = [];
  if (bench.closes0050.length > 0) {
    benchmarks.push({ key: '0050', label: '0050（含息再投入）', priceOnly: false, ...simulateBenchmark(flows, bench.closes0050, asOf, bench.divs0050) });
  }
  if (bench.closesTaiex.length > 0) {
    benchmarks.push({ key: 'taiex', label: '加權指數（僅價格）', priceOnly: true, ...simulateBenchmark(flows, bench.closesTaiex, asOf) });
  }

  return {
    asOf, since, days: daysBetween(since, asOf), invested, terminalValue,
    totalReturn, totalReturnPct,
    xirr: xirr(withEnd(all)),
    xirrExDividends: xirr(withEnd(exDiv)),
    benchmarks,
  };
}

/** 測試用：清掉基準資料快取 */
export function clearPerformanceCache(): void {
  benchCache.clear();
}
