import type { AddTransactionInput, CalcFeesInput, DividendSyncItem, FeeCalculation, Transaction, TxnFilter } from '../../shared/types.ts';
import type { Db, DbExecutor } from '../db/types.ts';
import { calcFees, processBuy, processSell, undoBuy, undoSell } from './fifo.ts';
import { getSetting } from './settings.ts';
import { getFeeConfig, taxRateFor } from './feeConfig.ts';

interface TxnRow {
  id: number;
  stock_code: string;
  type: string;
  date: string;
  shares: number;
  price_per_share: number;
  brokerage_fee: number;
  transaction_tax: number;
  net_amount: number;
  notes: string | null;
  created_at: string;
}

function rowToTxn(row: TxnRow): Transaction {
  return {
    id: row.id,
    stockCode: row.stock_code,
    type: row.type as Transaction['type'],
    date: row.date,
    shares: row.shares,
    pricePerShare: row.price_per_share,
    brokerageFee: row.brokerage_fee,
    transactionTax: row.transaction_tax,
    netAmount: row.net_amount,
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
  };
}

export async function listTransactions(db: DbExecutor, filter: TxnFilter = {}): Promise<Transaction[]> {
  let sql = 'SELECT * FROM transactions WHERE 1=1';
  const params: (string | number)[] = [];

  if (filter.stockCode) { sql += ' AND stock_code = ?'; params.push(filter.stockCode); }
  if (filter.type)      { sql += ' AND type = ?'; params.push(filter.type); }
  if (filter.dateFrom)  { sql += ' AND date >= ?'; params.push(filter.dateFrom); }
  if (filter.dateTo)    { sql += ' AND date <= ?'; params.push(filter.dateTo); }

  sql += ' ORDER BY date DESC, id DESC';
  return (await db.all<TxnRow>(sql, params)).map(rowToTxn);
}

export interface InsertTransactionData {
  stockCode: string;
  type: string;
  date: string;
  shares: number;
  pricePerShare: number;
  brokerageFee: number;
  transactionTax: number;
  netAmount: number;
  notes?: string;
}

export async function insertTransaction(tx: DbExecutor, data: InsertTransactionData): Promise<number> {
  const result = await tx.run(`
    INSERT INTO transactions
      (stock_code, type, date, shares, price_per_share, brokerage_fee, transaction_tax, net_amount, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [data.stockCode, data.type, data.date, data.shares, data.pricePerShare,
      data.brokerageFee, data.transactionTax, data.netAmount, data.notes ?? null]);
  return result.lastInsertRowid;
}

export async function getTotalDividend(db: DbExecutor, stockCode?: string): Promise<number> {
  let sql = "SELECT COALESCE(SUM(net_amount), 0) as total FROM transactions WHERE type = 'DIVIDEND'";
  const params: string[] = [];
  if (stockCode) { sql += ' AND stock_code = ?'; params.push(stockCode); }
  const row = await db.get<{ total: number }>(sql, params);
  return row?.total ?? 0;
}

/** 依使用者輸入的費用算淨額（BUY 為負＝付出） */
function netAmountOf(input: AddTransactionInput): number {
  const gross = input.shares * input.pricePerShare;
  return input.type === 'BUY'
    ? -(gross + input.brokerageFee)
    : gross - input.brokerageFee - input.transactionTax;
}

async function applyFifo(tx: DbExecutor, id: number, input: AddTransactionInput): Promise<void> {
  if (input.type === 'BUY') {
    await processBuy(tx, id, input.stockCode, input.date, input.shares, input.pricePerShare, input.brokerageFee);
  } else if (input.type === 'SELL') {
    await processSell(tx, id, input.stockCode, input.date, input.shares, input.pricePerShare,
      input.brokerageFee, input.transactionTax);
  }
}

/**
 * 依交易紀錄（日期、id 順序）重建全部 FIFO 批次與已實現損益。
 * 必須在呼叫端的 db.transaction 內執行。用於手續費重算等「改了已被賣出批次成本」的情境。
 */
export async function rebuildLedger(tx: DbExecutor): Promise<void> {
  await tx.exec('DELETE FROM realized_pnl');
  await tx.exec('DELETE FROM fifo_lots');
  const rows = await tx.all<{
    id: number; stock_code: string; type: 'BUY' | 'SELL'; date: string; shares: number; price_per_share: number;
    brokerage_fee: number; transaction_tax: number;
  }>(`
    SELECT id, stock_code, type, date, shares, price_per_share, brokerage_fee, transaction_tax
    FROM transactions WHERE type IN ('BUY', 'SELL')
    ORDER BY date, CASE type WHEN 'BUY' THEN 0 ELSE 1 END, id
  `);
  for (const r of rows) {
    await applyFifo(tx, r.id, {
      stockCode: r.stock_code, type: r.type, date: r.date, shares: r.shares, pricePerShare: r.price_per_share,
      brokerageFee: r.brokerage_fee, transactionTax: r.transaction_tax,
    });
  }
}

/** 新增交易＋FIFO（同一筆寫入交易）；回傳新交易 id */
export async function addTransaction(db: Db, input: AddTransactionInput): Promise<number> {
  const netAmount = netAmountOf(input);
  return db.transaction(async tx => {
    const txnId = await insertTransaction(tx, { ...input, netAmount });
    await applyFifo(tx, txnId, input);
    return txnId;
  });
}

/** 修改交易：還原舊的 FIFO 影響 → 更新紀錄 → 依新資料重新套用 FIFO */
export async function updateTransaction(db: Db, id: number, input: AddTransactionInput): Promise<void> {
  const netAmount = netAmountOf(input);
  await db.transaction(async tx => {
    const txn = await tx.get<{ type: string }>('SELECT type FROM transactions WHERE id = ?', [id]);
    if (!txn) throw new Error('找不到交易紀錄');

    if (txn.type === 'BUY') await undoBuy(tx, id, true);
    else if (txn.type === 'SELL') await undoSell(tx, id);

    await tx.run(`
      UPDATE transactions SET
        stock_code = ?, type = ?, date = ?, shares = ?, price_per_share = ?,
        brokerage_fee = ?, transaction_tax = ?, net_amount = ?, notes = ?
      WHERE id = ?
    `, [input.stockCode, input.type, input.date, input.shares, input.pricePerShare,
        input.brokerageFee, input.transactionTax, netAmount, input.notes ?? null, id]);

    await applyFifo(tx, id, input);
  });
}

/**
 * 刪除交易＋還原 FIFO。不存在時靜默略過。
 * 買入批次若已部分賣出則拒絕（桌面版原本由外鍵擋下；Turso 不強制外鍵，所以明確檢查）。
 */
export async function deleteTransaction(db: Db, id: number): Promise<void> {
  await db.transaction(async tx => {
    const txn = await tx.get<{ type: string }>('SELECT type FROM transactions WHERE id = ?', [id]);
    if (!txn) return;
    if (txn.type === 'SELL') await undoSell(tx, id);
    if (txn.type === 'BUY') {
      const lot = await tx.get<{ original_shares: number; remaining_shares: number }>(
        'SELECT original_shares, remaining_shares FROM fifo_lots WHERE transaction_id = ?', [id],
      );
      if (lot && lot.remaining_shares < lot.original_shares - 0.0001) {
        throw new Error('此筆買入已部分賣出，請先刪除對應的賣出交易');
      }
      await undoBuy(tx, id, false);
    }
    await tx.run('DELETE FROM transactions WHERE id = ?', [id]);
  });
}

/** 依設定的費率／折扣／最低手續費試算費用；ETF 證交稅 0.1%，一般股票依設定（預設 0.3%） */
export async function calcFeesForInput(db: DbExecutor, input: CalcFeesInput): Promise<FeeCalculation> {
  const cfg = await getFeeConfig(db);
  const stock = input.stockCode
    ? await db.get<{ market: string }>('SELECT market FROM stocks WHERE code = ?', [input.stockCode])
    : undefined;
  return calcFees(input.type, input.shares, input.pricePerShare, cfg.brokerageRate, taxRateFor(cfg, stock?.market), cfg.discount, cfg.minFee);
}

/** 匯入配息同步的結果（同一筆寫入交易） */
export async function importDividends(db: Db, items: DividendSyncItem[]): Promise<{ imported: number }> {
  return db.transaction(async tx => {
    for (const item of items) {
      await insertTransaction(tx, {
        stockCode: item.stockCode,
        type: 'DIVIDEND',
        date: item.date,
        shares: item.sharesHeld,
        pricePerShare: item.perShare,
        brokerageFee: 0,
        transactionTax: 0,
        netAmount: item.total,
        notes: '自動同步',
      });
    }
    return { imported: items.length };
  });
}
