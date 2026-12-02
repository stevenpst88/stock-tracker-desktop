// 台股報價：先用證交所即時行情，查不到的代碼（或整個端點失敗）才退回 Yahoo（延遲）。
// 繼承 YahooFinanceProvider 是為了保留它的歷史價、配息、雷達與行情方法；
// name 維持 'yahoo'，price_cache 與既有資料不用動。
import { YahooFinanceProvider } from './yahooFinanceProvider.ts';
import { fetchTwseMisQuotes } from './twseMisProvider.ts';
import type { FetchLike } from './twseMisProvider.ts';
import type { QuoteData } from '../../shared/types.ts';

export class TwQuoteProvider extends YahooFinanceProvider {
  private readonly misFetch?: FetchLike;

  constructor(opts: { fetchImpl?: FetchLike } = {}) {
    super();
    this.misFetch = opts.fetchImpl;
  }

  override async fetchQuotes(stockCodes: string[]): Promise<QuoteData[]> {
    const live = await fetchTwseMisQuotes(stockCodes, this.misFetch);
    const got = new Set(live.map(q => q.stockCode));
    const missing = stockCodes.filter(c => !got.has(c));
    if (missing.length === 0) return live;
    if (live.length > 0) console.warn(`[TwQuote] 證交所沒有 ${missing.join(',')}，改用 Yahoo`);
    // 不能呼叫 super.fetchQuotes：它內部用 this.fetchQuote（已被覆寫）會無限遞迴，直接逐檔走 Yahoo 原本的 fetchQuote
    const fallback = await Promise.all(missing.map(c => YahooFinanceProvider.prototype.fetchQuote.call(this, c)));
    return [...live, ...fallback];
  }

  override async fetchQuote(stockCode: string): Promise<QuoteData> {
    return (await this.fetchQuotes([stockCode]))[0]
      ?? { stockCode, price: 0, changeAbs: 0, changePct: 0, volume: 0, fetchedAt: new Date().toISOString(), isDelayed: true };
  }
}
