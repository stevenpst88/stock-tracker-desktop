// 網頁版：每個 function instance 只建一次 DB 連線＋跑一次 initSchema。
import type { Db } from '../db/types.ts';
import { initSchema } from '../db/migrate.ts';
import { PriceService } from '../services/prices.ts';
import type { IMarketDataProvider, IPriceProvider } from '../providers/IPriceProvider.ts';
import { RiskService } from '../services/risk.ts';
import { MarketService } from '../services/market.ts';
import { ensureWebTables } from './webTables.ts';
import type { ApiContext } from './router.ts';

/** 回傳 getContext()：第一次呼叫時建立並初始化；失敗會在下次請求重試 */
export function lazyContext(createDb: () => Db, createProvider: () => IPriceProvider & IMarketDataProvider): () => Promise<ApiContext> {
  let pending: Promise<ApiContext> | null = null;
  return () => {
    pending ??= (async () => {
      const db = createDb();
      try {
        await initSchema(db, m => console.log(`[DB] ${m}`));
        await ensureWebTables(db);
      } catch (e) {
        await db.close().catch(() => {});
        throw e;
      }
      const provider = createProvider();
      return { db, priceService: new PriceService(db, provider), marketService: new MarketService(provider), riskService: new RiskService(provider) };
    })().catch(e => {
      pending = null;
      throw e;
    });
    return pending;
  };
}
