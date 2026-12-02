// 行情服務：匯率、原油、指數。記憶體快取（每個 process／serverless instance 各一份），
// 報價 60 秒、日 K 15 分鐘；不寫 DB（與持股的 price_cache 分開）。
import type { IMarketDataProvider } from '../providers/IPriceProvider.ts';
import { MARKET_TICKERS, marketInfo, rangeStart } from '../../shared/market.ts';
import type { MarketBar, MarketBoard, MarketKey, MarketRange } from '../../shared/market.ts';

const QUOTE_TTL_MS = 60_000;
const BARS_TTL_MS = 15 * 60_000;
/** K 線多抓的天數，讓 MA60 從畫面第一天就有值 */
export const MA_WARMUP_DAYS = 100;

export class MarketService {
  private readonly provider: IMarketDataProvider;
  private readonly now: () => number;
  private board: { at: number; value: MarketBoard } | null = null;
  private boardPending: Promise<MarketBoard> | null = null;
  private readonly bars = new Map<string, { at: number; value: MarketBar[] }>();

  constructor(provider: IMarketDataProvider, now: () => number = Date.now) {
    this.provider = provider;
    this.now = now;
  }

  async getBoard(): Promise<MarketBoard> {
    if (this.board && this.now() - this.board.at < QUOTE_TTL_MS) return this.board.value;
    // 同時多個請求只打一次 Yahoo
    this.boardPending ??= (async () => {
      const quotes: MarketBoard['quotes'] = {};
      const failed: MarketKey[] = [];
      await Promise.all(MARKET_TICKERS.map(async t => {
        const q = await this.provider.fetchTickerQuote(t.ticker).catch(() => null);
        if (q) quotes[t.key] = { key: t.key, value: q.value, change: q.change, changePct: q.changePct, fetchedAt: q.time };
        else failed.push(t.key);
      }));
      const value: MarketBoard = { quotes, failed, fetchedAt: new Date(this.now()).toISOString() };
      // 全部失敗時不快取，下次再試
      if (failed.length < MARKET_TICKERS.length) this.board = { at: this.now(), value };
      return value;
    })().finally(() => { this.boardPending = null; });
    return this.boardPending;
  }

  /** 日 K：含均線暖身期（rangeStart 往前 MA_WARMUP_DAYS 天）；前端畫圖時再切掉暖身段 */
  async getHistory(key: MarketKey, range: MarketRange): Promise<MarketBar[]> {
    const cacheKey = `${key}:${range}`;
    const hit = this.bars.get(cacheKey);
    if (hit && this.now() - hit.at < BARS_TTL_MS) return hit.value;
    const now = new Date(this.now());
    const value = await this.provider.fetchTickerBars(marketInfo(key).ticker, rangeStart(range, now, MA_WARMUP_DAYS), now);
    if (value.length > 0) this.bars.set(cacheKey, { at: this.now(), value });
    return value;
  }

  /** 任意起訖日的日 K（績效對照用，不加暖身期）；快取 key 含起迄日 */
  async getBarsRange(key: MarketKey, from: Date, to: Date): Promise<MarketBar[]> {
    const cacheKey = `${key}:range:${from.toISOString().slice(0, 10)}:${to.toISOString().slice(0, 10)}`;
    const hit = this.bars.get(cacheKey);
    if (hit && this.now() - hit.at < BARS_TTL_MS) return hit.value;
    const value = await this.provider.fetchTickerBars(marketInfo(key).ticker, from, to);
    if (value.length > 0) this.bars.set(cacheKey, { at: this.now(), value });
    return value;
  }
}
