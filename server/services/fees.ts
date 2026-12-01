// 手續費設定（費率、券商折扣、最低手續費）與「依目前設定重算所有交易手續費」。
import type { Db, DbExecutor } from '../db/types.ts';
import { calcFees } from './fifo.ts';
import { rebuildLedger } from './transactions.ts';
import { getFeeConfig, taxRateFor } from './feeConfig.ts';
import type { FeeConfig } from './feeConfig.ts';

export { getFeeConfig, taxRateFor, ETF_TAX_RATE } from './feeConfig.ts';
export type { FeeConfig } from './feeConfig.ts';

export interface FeeChange {
  id: number;
  date: string;
  stockCode: string;
  type: 'BUY' | 'SELL';
  oldFee: number;
  newFee: number;
  oldTax: number;
  newTax: number;
}

export interface FeeRecalcPreview {
  config: FeeConfig;
  changes: FeeChange[];
  /** 新－舊（負數＝費用減少） */
  feeDiff: number;
  taxDiff: number;
  /** 證交稅與依規定試算不同的賣出（不會自動改，只提醒） */
  taxMismatches: { id: number; date: string; stockCode: string; recorded: number; expected: number }[];
}

/** 列出依目前設定重算後會改變的買賣交易（唯讀） */
export async function previewFeeRecalc(db: DbExecutor): Promise<FeeRecalcPreview> {
  const cfg = await getFeeConfig(db);
  const rows = await db.all<{
    id: number; date: string; stock_code: string; type: 'BUY' | 'SELL'; shares: number; price_per_share: number;
    brokerage_fee: number; transaction_tax: number; market: string | null;
  }>(`
    SELECT t.id, t.date, t.stock_code, t.type, t.shares, t.price_per_share, t.brokerage_fee, t.transaction_tax, s.market
    FROM transactions t LEFT JOIN stocks s ON s.code = t.stock_code
    WHERE t.type IN ('BUY', 'SELL')
    ORDER BY t.date, t.id
  `);
  const changes: FeeChange[] = [];
  const taxMismatches: FeeRecalcPreview['taxMismatches'] = [];
  for (const r of rows) {
    // 只重算手續費；證交稅是使用者輸入的法定稅額，保持原樣（不一致的另外列出提醒）
    const f = calcFees(r.type, r.shares, r.price_per_share, cfg.brokerageRate, taxRateFor(cfg, r.market ?? undefined), cfg.discount, cfg.minFee);
    if (f.brokerageFee !== r.brokerage_fee) {
      changes.push({
        id: r.id, date: r.date, stockCode: r.stock_code, type: r.type,
        oldFee: r.brokerage_fee, newFee: f.brokerageFee, oldTax: r.transaction_tax, newTax: r.transaction_tax,
      });
    }
    if (r.type === 'SELL' && f.transactionTax !== r.transaction_tax) {
      taxMismatches.push({ id: r.id, date: r.date, stockCode: r.stock_code, recorded: r.transaction_tax, expected: f.transactionTax });
    }
  }
  return {
    config: cfg,
    changes,
    feeDiff: changes.reduce((s, c) => s + c.newFee - c.oldFee, 0),
    taxDiff: 0,
    taxMismatches,
  };
}

/**
 * 依目前設定重算所有買賣交易的手續費與證交稅，並重建 FIFO 批次與已實現損益。
 * 整個過程在同一筆寫入交易內，失敗會整筆還原。呼叫端應先備份。
 */
export interface FeeRecalcResult {
  updated: number;
  feeDiff: number;
  taxDiff: number;
  /** 執行前的備份（網頁版：下載連結；桌面版：檔案路徑） */
  backupPath?: string;
}

export async function applyFeeRecalc(db: Db): Promise<FeeRecalcResult> {
  const preview = await previewFeeRecalc(db);
  if (preview.changes.length === 0) return { updated: 0, feeDiff: 0, taxDiff: 0 };
  await db.transaction(async tx => {
    for (const c of preview.changes) {
      const t = (await tx.get<{ shares: number; price_per_share: number }>(
        'SELECT shares, price_per_share FROM transactions WHERE id = ?', [c.id],
      ))!;
      const gross = t.shares * t.price_per_share;
      const net = c.type === 'BUY' ? -(gross + c.newFee) : gross - c.newFee - c.newTax;
      await tx.run('UPDATE transactions SET brokerage_fee = ?, transaction_tax = ?, net_amount = ? WHERE id = ?',
        [c.newFee, c.newTax, net, c.id]);
    }
    await rebuildLedger(tx);
  });
  return { updated: preview.changes.length, feeDiff: preview.feeDiff, taxDiff: preview.taxDiff };
}
