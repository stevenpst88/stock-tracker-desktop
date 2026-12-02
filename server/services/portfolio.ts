import type { DbExecutor } from '../db/types.ts';
import { calcBrokerage, getLotsForStock, getRealizedPnl } from './fifo.ts';
import { getFeeConfig, taxRateFor } from './feeConfig.ts';
import type { FeeConfig } from './feeConfig.ts';
import { getTotalDividend } from './transactions.ts';
import type { PriceService } from './prices.ts';
import type { HoldingSummary, PortfolioSummary } from '../../shared/types.ts';

interface StockRow { code: string; name: string; market: string; }
interface LotAgg { stock_code: string; total_shares: number; }

/** 扣除預估賣出費用（含券商折扣與最低手續費）後的淨現值（與券商 App 的「現值／預估損益」一致） */
function calcNetValue(grossValue: number, cfg: FeeConfig, taxRate: number): number {
  const fee = calcBrokerage(grossValue, cfg.brokerageRate, cfg.discount, cfg.minFee);
  const tax = Math.floor(grossValue * taxRate + 1e-7);
  return grossValue - fee - tax;
}

export async function buildPortfolioSummary(db: DbExecutor, priceService: PriceService): Promise<PortfolioSummary> {
  const feeCfg = await getFeeConfig(db);

  const activeLots = await db.all<LotAgg>(`
    SELECT stock_code, SUM(remaining_shares) as total_shares
    FROM fifo_lots WHERE remaining_shares > 0
    GROUP BY stock_code
  `);

  if (activeLots.length === 0) {
    const totalRealizedPnl = (await getRealizedPnl(db)).reduce((s, r) => s + r.netProfit, 0);
    return {
      totalCost: 0, totalValue: 0, totalUnrealizedPnl: 0, totalUnrealizedPnlPct: 0,
      totalRealizedPnl, totalDividendIncome: await getTotalDividend(db),
      dayChange: 0, holdings: [], pricesLastUpdated: new Date().toISOString(),
    };
  }

  const codes = activeLots.map(l => l.stock_code);
  const priceMap = await priceService.getPrices(codes);

  const stockRows = await db.all<StockRow>(
    `SELECT code, name, market FROM stocks WHERE code IN (${codes.map(() => '?').join(',')})`, codes,
  );
  const stockMap = new Map(stockRows.map(s => [s.code, s]));

  const holdings: HoldingSummary[] = [];
  let totalCost = 0;
  let totalValue = 0;
  let totalDayChange = 0;

  for (const agg of activeLots) {
    const lots = await getLotsForStock(db, agg.stock_code);
    const activeLot = lots.filter(l => l.remainingShares > 0);
    const totalShares = activeLot.reduce((s, l) => s + l.remainingShares, 0);
    const weightedCost = activeLot.reduce((s, l) => s + l.remainingShares * l.costPerShare, 0);
    const avgCostPerShare = totalShares > 0 ? weightedCost / totalShares : 0;

    const stock = stockMap.get(agg.stock_code);
    const quote = priceMap.get(agg.stock_code);
    // price=0 代表抓取失敗（非交易時段或 API 問題），改用成本價避免顯示 -100%
    const priceIsFallback = !(quote && quote.price > 0);
    const currentPrice = priceIsFallback ? avgCostPerShare : quote!.price;
    const currentValueGross = totalShares * currentPrice;
    // 淨現值 = 扣除預估賣出手續費＋證交稅（與券商 App「預估損益」一致）
    // ETF 證交稅 0.1%；一般股票 0.3%
    const currentValue = calcNetValue(currentValueGross, feeCfg, taxRateFor(feeCfg, stock?.market));
    const unrealizedPnl = currentValue - weightedCost;
    const unrealizedPnlPct = weightedCost > 0 ? (unrealizedPnl / weightedCost) * 100 : 0;
    const dayChange = totalShares * (quote?.changeAbs ?? 0);

    totalCost += weightedCost;
    totalValue += currentValue;
    totalDayChange += dayChange;
    holdings.push({
      stockCode: agg.stock_code,
      stockName: stock?.name ?? agg.stock_code,
      market: (stock?.market ?? 'TWSE') as HoldingSummary['market'],
      totalShares,
      avgCostPerShare,
      totalCost: weightedCost,
      currentPrice,
      currentValue,
      unrealizedPnl,
      unrealizedPnlPct,
      dayChange,
      dayChangePct: quote?.changePct ?? 0,
      lots: activeLot,
      priceIsFallback,
    });
  }

  holdings.sort((a, b) => b.currentValue - a.currentValue);

  const totalUnrealizedPnl = totalValue - totalCost;
  const totalUnrealizedPnlPct = totalCost > 0 ? (totalUnrealizedPnl / totalCost) * 100 : 0;
  const totalRealizedPnl = (await getRealizedPnl(db)).reduce((s, r) => s + r.netProfit, 0);

  const lastUpdatedArr = [...priceMap.values()].map(q => q.fetchedAt).sort().reverse();

  return {
    totalCost,
    totalValue,
    totalUnrealizedPnl,
    totalUnrealizedPnlPct,
    totalRealizedPnl,
    totalDividendIncome: await getTotalDividend(db),
    dayChange: totalDayChange,
    holdings,
    pricesLastUpdated: lastUpdatedArr[0] ?? new Date().toISOString(),
    pricesDelayed: [...priceMap.values()].some(q => q.isDelayed),
  };
}

/** 每日總市值／成本基準／純市場損益（扣除當日買賣金額） */
export async function buildPortfolioHistory(
  db: DbExecutor, priceService: PriceService, days = 90,
): Promise<Array<{ date: string; value: number; cost: number; dailyChange: number }>> {
  // 取得所有買賣交易（用來還原歷史持股數）
  interface TxnRow { stock_code: string; date: string; type: string; shares: number; }
  const allTxns = await db.all<TxnRow>(`
    SELECT stock_code, date, type, shares
    FROM transactions
    WHERE type IN ('BUY', 'SELL')
    ORDER BY date ASC, id ASC
  `);

  if (allTxns.length === 0) return [];

  // 依股票分組，建立 (date, delta) 序列
  const txnsByStock = new Map<string, Array<{ date: string; delta: number }>>();
  for (const t of allTxns) {
    const delta = t.type === 'BUY' ? t.shares : -t.shares;
    if (!txnsByStock.has(t.stock_code)) txnsByStock.set(t.stock_code, []);
    txnsByStock.get(t.stock_code)!.push({ date: t.date, delta });
  }

  const from = new Date();
  from.setDate(from.getDate() - days);
  const to = new Date();
  const fromStr = from.toISOString().slice(0, 10);

  // 取各股歷史收盤價
  const stockPrices = new Map<string, Map<string, number>>(); // code → date → close
  await Promise.allSettled(
    [...txnsByStock.keys()].map(async code => {
      const history = await priceService.getHistory(code, from, to);
      if (history.length === 0) return;
      const m = new Map<string, number>();
      for (const pt of history) m.set(pt.date, pt.close);
      stockPrices.set(code, m);
    })
  );

  // 彙整所有日期（取聯集）
  const allDates = new Set<string>();
  for (const m of stockPrices.values()) for (const d of m.keys()) allDates.add(d);
  const sortedDates = [...allDates].sort();

  if (sortedDates.length === 0) return [];

  // 逐日計算總市值：
  //   1. 歷史持股數按交易日期累加（非使用目前庫存）
  //   2. 缺價格的日期沿用前一天（forward fill）
  const dateMap = new Map<string, number>();

  for (const [code, txns] of txnsByStock.entries()) {
    const priceMap = stockPrices.get(code);
    if (!priceMap) continue;

    // 計算查詢期間開始前已累積的持股數
    let sharesHeld = 0;
    let txnIdx = 0;
    for (; txnIdx < txns.length && txns[txnIdx].date < fromStr; txnIdx++) {
      sharesHeld += txns[txnIdx].delta;
    }

    let lastPrice: number | null = null;

    for (const date of sortedDates) {
      // 套用這一天及之前的交易
      while (txnIdx < txns.length && txns[txnIdx].date <= date) {
        sharesHeld += txns[txnIdx].delta;
        txnIdx++;
      }

      // forward fill：有價格就更新，沒有就沿用上次
      const p = priceMap.get(date);
      if (p !== undefined) lastPrice = p;

      if (sharesHeld > 0 && lastPrice !== null) {
        dateMap.set(date, (dateMap.get(date) ?? 0) + sharesHeld * lastPrice);
      }
    }
  }

  const sorted = [...dateMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value: Math.round(value) }));

  // ── 計算每日成本基準（cost basis）──
  // 買入時成本增加，賣出時扣除已賣部分的成本
  interface LotCostRow { purchase_date: string; total_cost: number; }
  interface SellCostRow { sell_date: string; total_removed: number; }

  const lotCostRows = await db.all<LotCostRow>(`
    SELECT purchase_date, SUM(original_shares * cost_per_share) as total_cost
    FROM fifo_lots GROUP BY purchase_date ORDER BY purchase_date
  `);

  const sellCostRows = await db.all<SellCostRow>(`
    SELECT sell_date, SUM(shares_sold * cost_per_share) as total_removed
    FROM realized_pnl GROUP BY sell_date ORDER BY sell_date
  `);

  // 建立 date → 累計成本 快速查詢陣列（已排序）
  let runningLotCost = 0;
  const lotCumulative: Array<{ date: string; cost: number }> = [];
  for (const r of lotCostRows) {
    runningLotCost += r.total_cost;
    lotCumulative.push({ date: r.purchase_date, cost: runningLotCost });
  }
  let runningSellCost = 0;
  const sellCumulative: Array<{ date: string; cost: number }> = [];
  for (const r of sellCostRows) {
    runningSellCost += r.total_removed;
    sellCumulative.push({ date: r.sell_date, cost: runningSellCost });
  }

  // 二分搜尋取「≤ date 的最後一個累計值」
  function cumAt(arr: Array<{ date: string; cost: number }>, date: string): number {
    let lo = 0, hi = arr.length - 1, result = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].date <= date) { result = arr[mid].cost; lo = mid + 1; }
      else hi = mid - 1;
    }
    return result;
  }

  // ── 當日交易現金流（用來把買賣行為從 dailyChange 剝離出來）──
  // 原本 dailyChange = value_today − value_yesterday，但這會把買賣行為污染進去：
  //   買 100 股 @ $100 → value 升 $10k，但這不是「賺到」
  //   賣 50 股 @ $200 → value 降 $10k，但這不是「虧到」
  // 真正想看的「純市場 P&L」= (value_today − value_yesterday) − (買進金額 − 賣出金額)
  interface TxCashRow { date: string; type: 'BUY' | 'SELL'; gross: number; }
  const txCashRows = await db.all<TxCashRow>(`
    SELECT date, type, SUM(shares * price_per_share) as gross
    FROM transactions
    WHERE type IN ('BUY', 'SELL')
    GROUP BY date, type
  `);

  // date → net inflow（買 - 賣，正值=當日新增資金到組合）
  const netInflowByDate = new Map<string, number>();
  for (const r of txCashRows) {
    const delta = r.type === 'BUY' ? r.gross : -r.gross;
    netInflowByDate.set(r.date, (netInflowByDate.get(r.date) ?? 0) + delta);
  }

  return sorted.map((d, i) => {
    const rawDelta = i > 0 ? d.value - sorted[i - 1].value : 0;
    const netInflow = netInflowByDate.get(d.date) ?? 0;
    return {
      date: d.date,
      value: d.value,
      cost: Math.round(cumAt(lotCumulative, d.date) - cumAt(sellCumulative, d.date)),
      // 純市場 P&L：扣除當日買賣金額影響
      dailyChange: Math.round(rawDelta - netInflow),
    };
  });
}
