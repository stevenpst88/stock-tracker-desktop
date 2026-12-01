import type { DividendSyncItem } from '../../shared/types.ts';
import type { DbExecutor } from '../db/types.ts';
import type { PriceService } from './prices.ts';

/** 配息同步預覽：依 Yahoo 配息紀錄＋當日持股數，列出尚未記錄的配息（唯讀） */
export async function previewDividendSync(db: DbExecutor, priceService: PriceService): Promise<DividendSyncItem[]> {
  // 取得所有有買賣紀錄的股票及其名稱
  interface StockCodeRow { stock_code: string; }
  interface StockNameRow { code: string; name: string; }
  const traded = await db.all<StockCodeRow>(`
    SELECT DISTINCT stock_code FROM transactions WHERE type IN ('BUY','SELL')
  `);

  if (traded.length === 0) return [];

  // 最早交易日（作為查詢起始）
  interface EarliestRow { earliest: string; }
  const earliest = (await db.get<EarliestRow>(`
    SELECT MIN(date) as earliest FROM transactions WHERE type IN ('BUY','SELL')
  `))!.earliest;

  const from = new Date(earliest);
  const to = new Date();

  const stockNames = await db.all<StockNameRow>(
    `SELECT code, name FROM stocks WHERE code IN (${traded.map(() => '?').join(',')})`,
    traded.map(r => r.stock_code),
  );
  const nameMap = new Map(stockNames.map(s => [s.code, s.name]));

  const pending: DividendSyncItem[] = [];

  for (const { stock_code } of traded) {
    const rawDivs = await priceService.getDividends(stock_code, from, to);
    if (rawDivs.length === 0) continue;

    for (const div of rawDivs) {
      // 跳過已記錄的（同股票 + 同日期的 DIVIDEND 交易）
      const existing = await db.get(
        `SELECT id FROM transactions WHERE stock_code = ? AND type = 'DIVIDEND' AND date = ?`,
        [stock_code, div.date],
      );
      if (existing) continue;

      // 計算該日期的累積持股數
      interface SharesRow { total: number; }
      const { total: sharesHeld } = (await db.get<SharesRow>(`
        SELECT COALESCE(SUM(CASE WHEN type='BUY' THEN shares ELSE -shares END), 0) as total
        FROM transactions
        WHERE stock_code = ? AND type IN ('BUY','SELL') AND date <= ?
      `, [stock_code, div.date]))!;

      if (sharesHeld <= 0) continue;

      pending.push({
        stockCode: stock_code,
        stockName: nameMap.get(stock_code) ?? stock_code,
        date: div.date,
        perShare: div.perShare,
        sharesHeld,
        total: Math.round(div.perShare * sharesHeld * 100) / 100,
      });
    }
  }

  // 依日期排序
  return pending.sort((a, b) => a.date.localeCompare(b.date));
}
