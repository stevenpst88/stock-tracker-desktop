// 持股帳規則檢查（純計算，不依賴 electron / react，可直接用 node 測試）
// 唯讀：只回報規則狀態，不產生任何買賣建議。
import type { MarketType, StockCategory } from './types';

export const MAX_HOLDING_COUNT   = 6;     // 持股帳個股檔數上限
export const MAX_SINGLE_WEIGHT   = 0.15;  // 單一個股占比上限
export const MAX_INDUSTRY_WEIGHT = 0.40;  // 單一產業占比上限
export const MIN_CASH_WEIGHT     = 0.20;  // 現金占比下限

export const UNSET_INDUSTRY_LABEL = '未填產業';

export interface RulePosition {
  code: string;
  name: string;
  market: MarketType;
  category: StockCategory | null;
  industry: string | null;
  shares: number;
  /** 市值；null = 無可用股價 */
  marketValue: number | null;
  /** 持有成本 */
  costValue: number;
}

export interface RuleItem {
  label: string;
  actual: number;          // 檔數或占比（0~1）
  limit: number;           // 上限（或現金的下限）
  ok: boolean;
  /** 分母為 0 時無法計算占比 */
  na?: boolean;
  /** 此項至少一檔以成本估算市值 */
  usedCostFallback?: boolean;
  /** 產業未填（「未填產業」群組） */
  flagged?: boolean;
  /** 附帶的金額（個股／產業市值、現金） */
  value?: number;
  codes?: string[];
}

export interface RulesResult {
  countRule: RuleItem;
  positionRules: RuleItem[];
  industryRules: RuleItem[];
  cashRule: RuleItem;
  /** 持股帳市值合計（不含 ETF） */
  holdingValue: number;
  cash: number;
  /** 占比分母 = 持股帳個股市值 + 持股帳現金 */
  denominator: number;
  denominatorZero: boolean;
  /** 不計入規則的部位（例如分類為持股帳但屬 ETF） */
  excluded: { code: string; name: string; reason: string }[];
  /** 以成本估算市值的代號 */
  costFallbackCodes: string[];
  /** 有持股但未分類 */
  unclassifiedHeld: { code: string; name: string }[];
  /** 持股帳個股但未填產業 */
  missingIndustry: { code: string; name: string }[];
  allOk: boolean;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function checkRules(positions: RulePosition[], cashInput: number): RulesResult {
  const cash = Math.max(0, finiteOr(cashInput, 0));
  const held = positions.filter(p => finiteOr(p.shares, 0) > 0);

  const unclassifiedHeld = held
    .filter(p => p.category == null)
    .map(p => ({ code: p.code, name: p.name }));

  const excluded: RulesResult['excluded'] = [];
  const scoped: (RulePosition & { value: number; usedCostFallback: boolean; industryKey: string })[] = [];

  for (const p of held) {
    if (p.category !== 'holding') continue;
    if (p.market === 'ETF') {
      excluded.push({ code: p.code, name: p.name, reason: 'ETF 不計入' });
      continue;
    }
    const hasMarket = p.marketValue !== null && Number.isFinite(p.marketValue);
    const value = hasMarket ? (p.marketValue as number) : finiteOr(p.costValue, 0);
    const industryKey = (p.industry ?? '').trim() || UNSET_INDUSTRY_LABEL;
    scoped.push({ ...p, value, usedCostFallback: !hasMarket, industryKey });
  }

  const missingIndustry = scoped
    .filter(p => p.industryKey === UNSET_INDUSTRY_LABEL)
    .map(p => ({ code: p.code, name: p.name }));

  const holdingValue = scoped.reduce((s, p) => s + p.value, 0);
  // 假設：占比分母 = 持股帳個股市值（無股價時以成本估算）+ 持股帳現金。
  // 不含核心 ETF、實驗帳、未分類部位，也不含被排除的 ETF。
  const denominator = holdingValue + cash;
  const denominatorZero = !(denominator > 0);
  const weight = (v: number) => (denominatorZero ? 0 : v / denominator);

  const countRule: RuleItem = {
    label: '持股檔數',
    actual: scoped.length,
    limit: MAX_HOLDING_COUNT,
    ok: scoped.length <= MAX_HOLDING_COUNT,
  };

  const positionRules: RuleItem[] = scoped
    .map(p => {
      const w = weight(p.value);
      return {
        label: `${p.code} ${p.name}`,
        actual: w,
        limit: MAX_SINGLE_WEIGHT,
        ok: w <= MAX_SINGLE_WEIGHT,
        na: denominatorZero || undefined,
        usedCostFallback: p.usedCostFallback || undefined,
        value: p.value,
        codes: [p.code],
      };
    })
    .sort((a, b) => b.actual - a.actual);

  const industryMap = new Map<string, { value: number; codes: string[]; fallback: boolean }>();
  for (const p of scoped) {
    const g = industryMap.get(p.industryKey) ?? { value: 0, codes: [], fallback: false };
    g.value += p.value;
    g.codes.push(p.code);
    g.fallback = g.fallback || p.usedCostFallback;
    industryMap.set(p.industryKey, g);
  }
  const industryRules: RuleItem[] = [...industryMap.entries()]
    .map(([key, g]) => {
      const w = weight(g.value);
      return {
        label: key,
        actual: w,
        limit: MAX_INDUSTRY_WEIGHT,
        ok: w <= MAX_INDUSTRY_WEIGHT,
        na: denominatorZero || undefined,
        usedCostFallback: g.fallback || undefined,
        flagged: key === UNSET_INDUSTRY_LABEL || undefined,
        value: g.value,
        codes: g.codes,
      };
    })
    .sort((a, b) => b.actual - a.actual);

  const cashW = weight(cash);
  const cashRule: RuleItem = {
    label: '現金占比',
    actual: cashW,
    limit: MIN_CASH_WEIGHT,
    // 分母為 0（沒有持股也沒有現金）時無從判斷，視為不適用而非違規
    ok: denominatorZero ? true : cashW >= MIN_CASH_WEIGHT,
    na: denominatorZero || undefined,
    value: cash,
  };

  const allOk = countRule.ok
    && positionRules.every(r => r.ok)
    && industryRules.every(r => r.ok)
    && cashRule.ok;

  return {
    countRule,
    positionRules,
    industryRules,
    cashRule,
    holdingValue,
    cash,
    denominator,
    denominatorZero,
    excluded,
    costFallbackCodes: scoped.filter(p => p.usedCostFallback).map(p => p.code),
    unclassifiedHeld,
    missingIndustry,
    allOk,
  };
}

/** rules:check IPC 回傳 */
export interface RulesCheckResponse extends RulesResult {
  pricesLastUpdated: string;
  /** 設定中的持股帳現金是否已填 */
  cashConfigured: boolean;
}
