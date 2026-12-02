import type { IPriceProvider } from '../providers/IPriceProvider.ts';
import type { QuoteData, PriceHistoryPoint } from '../../shared/types.ts';
import type { DbExecutor } from '../db/types.ts';
import { getSetting } from './settings.ts';
import { isQuoteStale } from '../../shared/twHours.ts';

interface CacheRow {
  stock_code: string;
  provider: string;
  price: number;
  change_abs: number | null;
  change_pct: number | null;
  volume: number | null;
  fetched_at: string;
}

function rowToQuote(r: CacheRow): QuoteData {
  return {
    stockCode: r.stock_code,
    price: r.price,
    changeAbs: r.change_abs ?? 0,
    changePct: r.change_pct ?? 0,
    volume: r.volume ?? 0,
    fetchedAt: r.fetched_at,
    isDelayed: true,
  };
}

export async function getCachedPrice(db: DbExecutor, stockCode: string, provider = 'yahoo'): Promise<QuoteData | null> {
  const row = await db.get<CacheRow>('SELECT * FROM price_cache WHERE stock_code = ? AND provider = ?', [stockCode, provider]);
  return row ? rowToQuote(row) : null;
}

export async function upsertCachedPrice(db: DbExecutor, data: QuoteData, provider = 'yahoo'): Promise<void> {
  await db.run(`
    INSERT OR REPLACE INTO price_cache
      (stock_code, provider, price, change_abs, change_pct, volume, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [data.stockCode, provider, data.price, data.changeAbs, data.changePct, data.volume, new Date().toISOString()]);
}

export async function getAllCachedPrices(db: DbExecutor): Promise<QuoteData[]> {
  return (await db.all<CacheRow>('SELECT * FROM price_cache')).map(rowToQuote);
}

export async function invalidatePriceCache(db: DbExecutor): Promise<void> {
  await db.exec('DELETE FROM price_cache');
}

/** 價格服務：DB price_cache（TTL 由 settings.cache_ttl_seconds 決定）＋ provider 即時抓取 */
export class PriceService {
  readonly db: DbExecutor;
  /** 雷達 fundamental 會透過 (priceService as any).provider 取用 YahooFinanceProvider 專屬方法 */
  readonly provider: IPriceProvider;

  constructor(db: DbExecutor, provider: IPriceProvider) {
    this.db = db;
    this.provider = provider;
  }

  private async getTtl(): Promise<number> {
    return Number((await getSetting(this.db, 'cache_ttl_seconds')) ?? '900');
  }

  /** 盤中 TTL 自動壓到 15 秒；盤中抓的快取收盤後視為過期（細節見 shared/twHours.ts） */
  private isStale(fetchedAt: string, ttl: number): boolean {
    return isQuoteStale(new Date(fetchedAt).getTime(), ttl);
  }

  async getPrice(stockCode: string): Promise<QuoteData> {
    const ttl = await this.getTtl();
    const cached = await getCachedPrice(this.db, stockCode, this.provider.name);
    if (cached && cached.price > 0 && !this.isStale(cached.fetchedAt, ttl)) {
      return cached;
    }
    const fresh = await this.provider.fetchQuote(stockCode);
    if (fresh.price > 0) {
      await upsertCachedPrice(this.db, fresh, this.provider.name);
      return fresh;
    }
    // 休市/API 回傳 0：用舊快取（不管是否過期），避免顯示 -100%
    if (cached && cached.price > 0) {
      console.log(`[PriceService] ${stockCode}: fresh price=0, using stale cache ${cached.price}`);
      return cached;
    }
    return fresh;
  }

  async getPrices(stockCodes: string[]): Promise<Map<string, QuoteData>> {
    const result = new Map<string, QuoteData>();
    const toFetch: string[] = [];
    const ttl = await this.getTtl();

    for (const code of stockCodes) {
      const cached = await getCachedPrice(this.db, code, this.provider.name);
      if (cached && cached.price > 0 && !this.isStale(cached.fetchedAt, ttl)) {
        result.set(code, cached);
      } else {
        toFetch.push(code);
      }
    }

    if (toFetch.length > 0) {
      const fresh = await this.provider.fetchQuotes(toFetch);
      for (const q of fresh) {
        if (q.price > 0) {
          await upsertCachedPrice(this.db, q, this.provider.name);
          result.set(q.stockCode, q);
        } else {
          // fresh price=0，降級用舊快取
          const stale = await getCachedPrice(this.db, q.stockCode, this.provider.name);
          if (stale && stale.price > 0) {
            console.log(`[PriceService] ${q.stockCode}: fresh=0, stale cache=${stale.price}`);
            result.set(q.stockCode, stale);
          }
          // 若連舊快取都沒有，就不加進 map（portfolio 會用成本價 fallback）
        }
      }
    }

    return result;
  }

  async getHistory(stockCode: string, from: Date, to: Date): Promise<PriceHistoryPoint[]> {
    return this.provider.fetchHistory(stockCode, from, to);
  }

  /** 抓大盤 + 美股期貨 + 匯率（不快取，每次都即時打）*/
  async getMarketContext() {
    const p = this.provider as { fetchMarketContext?: () => Promise<unknown> };
    if (typeof p.fetchMarketContext === 'function') {
      return await p.fetchMarketContext();
    }
    return { fetchedAt: new Date().toISOString() };
  }

  async getDividends(stockCode: string, from: Date, to: Date) {
    return this.provider.fetchDividends(stockCode, from, to);
  }
}
