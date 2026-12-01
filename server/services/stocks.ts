import { STOCK_CATEGORIES } from '../../shared/types.ts';
import type { Stock, StockCategory, AddStockInput, UpdateStockMetaInput } from '../../shared/types.ts';
import type { DbExecutor } from '../db/types.ts';

interface StockRow {
  code: string;
  name: string;
  market: string;
  currency: string;
  category: string | null;
  industry: string | null;
}

function rowToStock(row: StockRow): Stock {
  const category = (STOCK_CATEGORIES as readonly string[]).includes(row.category ?? '')
    ? (row.category as StockCategory)
    : null;
  return {
    code: row.code,
    name: row.name,
    market: row.market as Stock['market'],
    currency: 'TWD',
    category,
    industry: row.industry ?? null,
  };
}

export async function listStocks(db: DbExecutor): Promise<Stock[]> {
  const rows = await db.all<StockRow>('SELECT * FROM stocks ORDER BY code');
  return rows.map(rowToStock);
}

export async function getStock(db: DbExecutor, code: string): Promise<Stock | null> {
  const row = await db.get<StockRow>('SELECT * FROM stocks WHERE code = ?', [code]);
  return row ? rowToStock(row) : null;
}

export async function addStock(db: DbExecutor, input: AddStockInput): Promise<Stock> {
  await db.run('INSERT OR IGNORE INTO stocks(code, name, market) VALUES (?, ?, ?)', [input.code, input.name, input.market]);
  return (await getStock(db, input.code))
    ?? { code: input.code, name: input.name, market: input.market, currency: 'TWD', category: null, industry: null };
}

/** 更新標的分類／產業。category 只接受白名單值或 null；industry trim 後空字串 → null */
export async function updateStockMeta(db: DbExecutor, input: UpdateStockMetaInput): Promise<Stock> {
  const code = String(input?.code ?? '').trim();
  if (!code) throw new Error('缺少股票代號');

  const rawCat = input.category ?? null;
  if (rawCat !== null && !(STOCK_CATEGORIES as readonly string[]).includes(rawCat)) {
    throw new Error(`不允許的分類：${String(rawCat)}`);
  }

  let industry: string | null = input.industry == null ? null : String(input.industry).trim();
  if (industry === '') industry = null;
  if (industry && industry.length > 50) throw new Error('產業名稱過長（上限 50 字）');

  const res = await db.run('UPDATE stocks SET category = ?, industry = ? WHERE code = ?', [rawCat, industry, code]);
  if (res.changes === 0) throw new Error(`找不到股票：${code}`);
  return (await getStock(db, code))!;
}

/**
 * 刪除股票。仍有交易紀錄時拒絕（桌面版原本靠外鍵擋；Turso 不強制外鍵，所以明確檢查）。
 */
export async function deleteStock(db: DbExecutor, code: string): Promise<void> {
  const used = await db.get('SELECT 1 AS x FROM transactions WHERE stock_code = ? LIMIT 1', [code]);
  if (used) throw new Error(`股票 ${code} 仍有交易紀錄，請先刪除相關交易`);
  await db.run('DELETE FROM stocks WHERE code = ?', [code]);
}
