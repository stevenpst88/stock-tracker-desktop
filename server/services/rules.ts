import { checkRules } from '../../shared/rules.ts';
import type { RulePosition, RulesCheckResponse } from '../../shared/rules.ts';
import type { Stock } from '../../shared/types.ts';
import type { DbExecutor } from '../db/types.ts';
import type { PriceService } from './prices.ts';
import { buildPortfolioSummary } from './portfolio.ts';
import { listStocks } from './stocks.ts';
import { getSetting } from './settings.ts';

/** 規則檢查（唯讀，不產生任何買賣建議） */
export async function runRulesCheck(db: DbExecutor, priceService: PriceService): Promise<RulesCheckResponse> {
  const summary = await buildPortfolioSummary(db, priceService);
  const stockMap = new Map<string, Stock>((await listStocks(db)).map(s => [s.code, s]));
  const positions: RulePosition[] = summary.holdings.map(h => {
    const st = stockMap.get(h.stockCode);
    return {
      code: h.stockCode,
      name: h.stockName,
      market: h.market,
      category: st?.category ?? null,
      industry: st?.industry ?? null,
      shares: h.totalShares,
      // 以「股數 × 現價」的市值計算占比（未扣預估賣出費用）；抓不到股價時交給規則以成本估算
      marketValue: h.priceIsFallback ? null : h.totalShares * h.currentPrice,
      costValue: h.totalCost,
    };
  });
  const rawCash = await getSetting(db, 'rules_holding_cash_twd');
  const cashNum = rawCash == null || rawCash.trim() === '' ? NaN : Number(rawCash);
  const cashConfigured = Number.isFinite(cashNum);
  const result = checkRules(positions, cashConfigured ? cashNum : 0);
  return { ...result, pricesLastUpdated: summary.pricesLastUpdated, cashConfigured };
}
