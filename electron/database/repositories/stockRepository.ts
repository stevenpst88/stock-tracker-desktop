import { getDb } from '../index';
import { STOCK_CATEGORIES } from '../../../shared/types';
import type { Stock, StockCategory, AddStockInput, UpdateStockMetaInput } from '../../../shared/types';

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

export function listStocks(): Stock[] {
  const rows = getDb().prepare('SELECT * FROM stocks ORDER BY code').all() as unknown as StockRow[];
  return rows.map(rowToStock);
}

export function getStock(code: string): Stock | null {
  const row = getDb().prepare('SELECT * FROM stocks WHERE code = ?').get(code) as unknown as StockRow | undefined;
  return row ? rowToStock(row) : null;
}

export function addStock(input: AddStockInput): Stock {
  getDb()
    .prepare('INSERT OR IGNORE INTO stocks(code, name, market) VALUES (?, ?, ?)')
    .run(input.code, input.name, input.market);
  return getStock(input.code)
    ?? { code: input.code, name: input.name, market: input.market, currency: 'TWD', category: null, industry: null };
}

/** 更新標的分類／產業。category 只接受白名單值或 null；industry trim 後空字串 → null */
export function updateStockMeta(input: UpdateStockMetaInput): Stock {
  const code = String(input?.code ?? '').trim();
  if (!code) throw new Error('缺少股票代號');

  const rawCat = input.category ?? null;
  if (rawCat !== null && !(STOCK_CATEGORIES as readonly string[]).includes(rawCat)) {
    throw new Error(`不允許的分類：${String(rawCat)}`);
  }

  let industry: string | null = input.industry == null ? null : String(input.industry).trim();
  if (industry === '') industry = null;
  if (industry && industry.length > 50) throw new Error('產業名稱過長（上限 50 字）');

  const res = getDb()
    .prepare('UPDATE stocks SET category = ?, industry = ? WHERE code = ?')
    .run(rawCat, industry, code);
  if (Number(res.changes) === 0) throw new Error(`找不到股票：${code}`);
  return getStock(code)!;
}

export function deleteStock(code: string): void {
  getDb().prepare('DELETE FROM stocks WHERE code = ?').run(code);
}
