// 手續費設定（費率、券商折扣、最低手續費、證交稅率）。不依賴其他 service，避免循環引用。
import type { DbExecutor } from '../db/types.ts';
import { getSetting } from './settings.ts';

export interface FeeConfig {
  /** 手續費率（預設 0.1425%） */
  brokerageRate: number;
  /** 券商折扣：0.28 = 2.8 折；1 = 不打折 */
  discount: number;
  /** 最低手續費（元） */
  minFee: number;
  /** 一般股票證交稅率（ETF 固定 0.1%） */
  stockTaxRate: number;
}

export const ETF_TAX_RATE = 0.001;

function num(v: string | null, fallback: number, min: number, max: number): number {
  const n = v == null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

export async function getFeeConfig(db: DbExecutor): Promise<FeeConfig> {
  return {
    brokerageRate: num(await getSetting(db, 'brokerage_fee_rate'), 0.001425, 0, 0.01),
    discount: num(await getSetting(db, 'brokerage_discount'), 1, 0.01, 1),
    minFee: num(await getSetting(db, 'brokerage_min_fee'), 0, 0, 1000),
    stockTaxRate: num(await getSetting(db, 'transaction_tax_rate'), 0.003, 0, 0.01),
  };
}

export function taxRateFor(cfg: FeeConfig, market: string | undefined): number {
  return market === 'ETF' ? ETF_TAX_RATE : cfg.stockTaxRate;
}

