// FIFO 批次（fifo_lots）與已實現損益（realized_pnl）。
// processBuy / processSell / undoBuy / undoSell 都必須在呼叫端的 db.transaction 內執行（傳入 tx）。
import type { FifoLot, RealizedPnlRecord } from '../../shared/types.ts';
import type { DbExecutor } from '../db/types.ts';

const EPS = 0.0001;

interface FifoLotRow {
  id: number;
  transaction_id: number;
  stock_code: string;
  purchase_date: string;
  original_shares: number;
  remaining_shares: number;
  cost_per_share: number;
}

function rowToLot(row: FifoLotRow): FifoLot {
  return {
    id: row.id,
    transactionId: row.transaction_id,
    stockCode: row.stock_code,
    purchaseDate: row.purchase_date,
    originalShares: row.original_shares,
    remainingShares: row.remaining_shares,
    costPerShare: row.cost_per_share,
  };
}

/** 手續費＝無條件捨去(成交金額 × 費率 × 折扣)，且不低於最低手續費（成交金額為 0 時為 0） */
export function calcBrokerage(gross: number, brokerageRate = 0.001425, discount = 1, minFee = 0): number {
  if (!(gross > 0)) return 0;
  // 加極小值避免 0.1425% × 0.28 之類的浮點誤差把整數邊界捨掉
  return Math.max(minFee, Math.floor(gross * brokerageRate * discount + 1e-7));
}

export function calcFees(
  type: 'BUY' | 'SELL' | 'DIVIDEND',
  shares: number,
  pricePerShare: number,
  brokerageRate = 0.001425,
  taxRate = 0.003,
  discount = 1,
  minFee = 0,
): { brokerageFee: number; transactionTax: number; netAmount: number } {
  const gross = shares * pricePerShare;
  // 配息不需要手續費與證交稅
  const brokerageFee = type === 'DIVIDEND' ? 0 : calcBrokerage(gross, brokerageRate, discount, minFee);
  const transactionTax = type === 'SELL' ? Math.floor(gross * taxRate + 1e-7) : 0;
  // BUY：實際付出 = 股票金額 + 手續費
  // SELL：實際收入 = 金額 - 手續費 - 證交稅
  // DIVIDEND：實際收入 = perShare × shares（全額）
  const netAmount = type === 'BUY'
    ? -(gross + brokerageFee)
    : gross - brokerageFee - transactionTax;
  return { brokerageFee, transactionTax, netAmount };
}

export async function processBuy(
  tx: DbExecutor, txnId: number, stockCode: string, date: string,
  shares: number, pricePerShare: number, brokerageFee: number,
): Promise<void> {
  const costPerShare = (shares * pricePerShare + brokerageFee) / shares;
  await tx.run(`
    INSERT INTO fifo_lots (transaction_id, stock_code, purchase_date, original_shares, remaining_shares, cost_per_share)
    VALUES (?, ?, ?, ?, ?, ?)
  `, [txnId, stockCode, date, shares, shares, costPerShare]);
}

/**
 * FIFO 賣出：依 purchase_date, id 由舊到新消耗批次，逐批寫 realized_pnl。
 * 防重複消耗：扣庫存的 UPDATE 帶「剩餘量仍足夠」條件，影響 0 列就代表批次已被別的交易動過 → 丟例外回滾。
 * （正常情況下 db.transaction 已序列化寫入，這是第二道防線。）
 */
export async function processSell(
  tx: DbExecutor, txnId: number, stockCode: string, date: string,
  shares: number, sellPrice: number, brokerageFee: number, transactionTax: number,
): Promise<void> {
  const lots = await tx.all<FifoLotRow>(`
    SELECT * FROM fifo_lots
    WHERE stock_code = ? AND remaining_shares > 0
    ORDER BY purchase_date ASC, id ASC
  `, [stockCode]);

  let remaining = shares;
  const totalFees = brokerageFee + transactionTax;

  for (const lot of lots) {
    if (remaining <= 0) break;
    const taken = Math.min(lot.remaining_shares, remaining);
    const feeProportion = taken / shares;
    const attributedFee = totalFees * feeProportion;
    const grossProfit = (sellPrice - lot.cost_per_share) * taken;
    const attributedBrokerage = brokerageFee * feeProportion;
    const attributedTax = transactionTax * feeProportion;
    const netProfit = grossProfit - attributedFee;

    const upd = await tx.run(
      'UPDATE fifo_lots SET remaining_shares = remaining_shares - ? WHERE id = ? AND remaining_shares >= ?',
      [taken, lot.id, taken - 1e-9],
    );
    if (upd.changes !== 1) {
      throw new Error(`庫存批次已被其他交易變動（${stockCode} lot ${lot.id}），請重試`);
    }

    await tx.run(`
      INSERT INTO realized_pnl
        (sell_txn_id, lot_id, stock_code, sell_date, shares_sold, cost_per_share,
         sell_price, gross_profit, brokerage_fee, transaction_tax, net_profit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [txnId, lot.id, stockCode, date, taken, lot.cost_per_share,
        sellPrice, grossProfit, attributedBrokerage, attributedTax, netProfit]);

    remaining -= taken;
  }

  if (remaining > EPS) {
    throw new Error(`庫存不足：${stockCode} 尚缺 ${remaining.toFixed(2)} 股`);
  }
}

/** 還原賣出：把消耗的股數加回批次，刪除對應 realized_pnl */
export async function undoSell(tx: DbExecutor, txnId: number): Promise<void> {
  const records = await tx.all<{ lot_id: number; shares_sold: number }>(
    'SELECT lot_id, shares_sold FROM realized_pnl WHERE sell_txn_id = ?', [txnId],
  );
  for (const r of records) {
    await tx.run('UPDATE fifo_lots SET remaining_shares = remaining_shares + ? WHERE id = ?', [r.shares_sold, r.lot_id]);
  }
  await tx.run('DELETE FROM realized_pnl WHERE sell_txn_id = ?', [txnId]);
}

/**
 * 還原買入：刪除該筆買入的批次。
 * requireUnconsumed=true（修改交易）時，若批次已部分賣出則拒絕。
 */
export async function undoBuy(tx: DbExecutor, txnId: number, requireUnconsumed: boolean): Promise<void> {
  if (requireUnconsumed) {
    const lot = await tx.get<{ original_shares: number; remaining_shares: number }>(
      'SELECT original_shares, remaining_shares FROM fifo_lots WHERE transaction_id = ?', [txnId],
    );
    if (lot && lot.remaining_shares < lot.original_shares - EPS) {
      throw new Error('此筆買入已部分賣出，請先刪除對應的賣出交易才能修改');
    }
  }
  await tx.run('DELETE FROM fifo_lots WHERE transaction_id = ?', [txnId]);
}

export async function getLotsForStock(db: DbExecutor, stockCode: string): Promise<FifoLot[]> {
  const rows = await db.all<FifoLotRow>(
    'SELECT * FROM fifo_lots WHERE stock_code = ? ORDER BY purchase_date ASC, id ASC', [stockCode],
  );
  return rows.map(rowToLot);
}

export async function getRealizedPnl(
  db: DbExecutor, stockCode?: string, dateFrom?: string, dateTo?: string,
): Promise<RealizedPnlRecord[]> {
  let sql = 'SELECT * FROM realized_pnl WHERE 1=1';
  const params: (string | number)[] = [];
  if (stockCode) { sql += ' AND stock_code = ?'; params.push(stockCode); }
  if (dateFrom)  { sql += ' AND sell_date >= ?'; params.push(dateFrom); }
  if (dateTo)    { sql += ' AND sell_date <= ?'; params.push(dateTo); }
  sql += ' ORDER BY sell_date DESC';

  interface PnlRow {
    id: number; sell_txn_id: number; lot_id: number; stock_code: string;
    sell_date: string; shares_sold: number; cost_per_share: number;
    sell_price: number; gross_profit: number; brokerage_fee: number;
    transaction_tax: number; net_profit: number;
  }
  const rows = await db.all<PnlRow>(sql, params);
  return rows.map(r => ({
    id: r.id, sellTxnId: r.sell_txn_id, lotId: r.lot_id, stockCode: r.stock_code,
    sellDate: r.sell_date, sharesSold: r.shares_sold, costPerShare: r.cost_per_share,
    sellPrice: r.sell_price, grossProfit: r.gross_profit, brokerageFee: r.brokerage_fee,
    transactionTax: r.transaction_tax, netProfit: r.net_profit,
  }));
}

export async function getYearlyPnl(
  db: DbExecutor,
): Promise<Array<{ year: number; realizedPnl: number; dividendIncome: number; totalTxns: number }>> {
  const pnlRows = await db.all<{ year: string; total: number }>(`
    SELECT strftime('%Y', sell_date) as year, SUM(net_profit) as total
    FROM realized_pnl GROUP BY year ORDER BY year DESC
  `);
  const divRows = await db.all<{ year: string; total: number }>(`
    SELECT strftime('%Y', date) as year, SUM(net_amount) as total
    FROM transactions WHERE type = 'DIVIDEND' GROUP BY year
  `);
  const txnRows = await db.all<{ year: string; cnt: number }>(`
    SELECT strftime('%Y', date) as year, COUNT(*) as cnt
    FROM transactions WHERE type != 'DIVIDEND' GROUP BY year
  `);

  const years = new Set([
    ...pnlRows.map(r => r.year),
    ...divRows.map(r => r.year),
    ...txnRows.map(r => r.year),
  ]);

  return [...years].sort((a, b) => b.localeCompare(a)).map(year => ({
    year: Number(year),
    realizedPnl: pnlRows.find(r => r.year === year)?.total ?? 0,
    dividendIncome: divRows.find(r => r.year === year)?.total ?? 0,
    totalTxns: txnRows.find(r => r.year === year)?.cnt ?? 0,
  }));
}
