// API 參數驗證（手寫、零依賴）。驗證失敗丟 HttpError(400)。
import type {
  AddStockInput, AddTransactionInput, CalcFeesInput, DividendSyncItem, MarketType, StockCategory,
  TxnFilter, TxnType, UpdateStockMetaInput,
} from '../../shared/types.ts';
import { STOCK_CATEGORIES } from '../../shared/types.ts';
import { MARKET_KEYS, MARKET_RANGES } from '../../shared/market.ts';
import type { MarketKey, MarketRange } from '../../shared/market.ts';
import { attachMarketAnalysis } from '../../shared/risk.ts';
import type { MarketAnalysis } from '../../shared/risk.ts';

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const bad = (msg: string) => new HttpError(400, msg);

const MARKETS: readonly MarketType[] = ['TWSE', 'OTC', 'ETF'];
const TXN_TYPES: readonly TxnType[] = ['BUY', 'SELL', 'DIVIDEND'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 台股代號：英數字，1–12 碼（含 00878、2330、6488 等；放寬讓 ETF／特別股可用） */
const CODE_RE = /^[0-9A-Za-z]{1,12}$/;

export function obj(v: unknown, what = '請求內容'): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${what}必須是物件`);
  return v as Record<string, unknown>;
}

export function str(v: unknown, field: string, max = 200): string {
  if (typeof v !== 'string') throw bad(`${field} 必須是字串`);
  const s = v.trim();
  if (s.length === 0) throw bad(`${field} 不可為空`);
  if (s.length > max) throw bad(`${field} 太長（上限 ${max} 字）`);
  return s;
}

export function optStr(v: unknown, field: string, max = 200): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  return str(v, field, max);
}

export function num(v: unknown, field: string, opts: { min?: number; max?: number; int?: boolean } = {}): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw bad(`${field} 必須是數字`);
  if (opts.int && !Number.isInteger(n)) throw bad(`${field} 必須是整數`);
  if (opts.min !== undefined && n < opts.min) throw bad(`${field} 不可小於 ${opts.min}`);
  if (opts.max !== undefined && n > opts.max) throw bad(`${field} 不可大於 ${opts.max}`);
  return n;
}

export function code(v: unknown, field = 'stockCode'): string {
  const s = str(v, field, 12);
  if (!CODE_RE.test(s)) throw bad(`${field} 格式錯誤`);
  return s;
}

export function date(v: unknown, field: string): string {
  const s = str(v, field, 10);
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(s))) throw bad(`${field} 必須是 YYYY-MM-DD`);
  return s;
}

export function optDate(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  return date(v, field);
}

function oneOf<T extends string>(v: unknown, list: readonly T[], field: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw bad(`${field} 必須是 ${list.join(' / ')}`);
  return v as T;
}

export function id(v: unknown, field = 'id'): number {
  return num(v, field, { int: true, min: 1 });
}

export function addStockInput(body: unknown): AddStockInput {
  const b = obj(body);
  return { code: code(b.code, 'code'), name: str(b.name, 'name', 100), market: oneOf(b.market, MARKETS, 'market') };
}

export function stockMetaInput(stockCode: string, body: unknown): UpdateStockMetaInput {
  const b = obj(body);
  let category: StockCategory | null = null;
  if (b.category !== null && b.category !== undefined && b.category !== '') {
    category = oneOf(b.category, STOCK_CATEGORIES, 'category');
  }
  const industry = b.industry === null || b.industry === undefined ? null : (typeof b.industry === 'string' ? b.industry : (() => { throw bad('industry 必須是字串'); })());
  if (industry !== null && industry.length > 100) throw bad('industry 太長（上限 100 字）');
  return { code: stockCode, category, industry };
}

export function txnFilter(q: URLSearchParams): TxnFilter {
  const f: TxnFilter = {};
  const sc = q.get('stockCode');
  if (sc) f.stockCode = code(sc);
  const t = q.get('type');
  if (t) f.type = oneOf(t, TXN_TYPES, 'type');
  const df = optDate(q.get('dateFrom'), 'dateFrom');
  if (df) f.dateFrom = df;
  const dt = optDate(q.get('dateTo'), 'dateTo');
  if (dt) f.dateTo = dt;
  return f;
}

export function transactionInput(body: unknown): AddTransactionInput {
  const b = obj(body);
  const notes = b.notes === undefined || b.notes === null ? undefined : (typeof b.notes === 'string' ? b.notes : (() => { throw bad('notes 必須是字串'); })());
  if (notes !== undefined && notes.length > 1000) throw bad('notes 太長（上限 1000 字）');
  return {
    stockCode: code(b.stockCode),
    type: oneOf(b.type, TXN_TYPES, 'type'),
    date: date(b.date, 'date'),
    shares: num(b.shares, 'shares', { min: 0, max: 1e10 }),
    pricePerShare: num(b.pricePerShare, 'pricePerShare', { min: 0, max: 1e8 }),
    brokerageFee: num(b.brokerageFee, 'brokerageFee', { min: 0, max: 1e10 }),
    transactionTax: num(b.transactionTax, 'transactionTax', { min: 0, max: 1e10 }),
    ...(notes !== undefined ? { notes } : {}),
  };
}

export function calcFeesInput(body: unknown): CalcFeesInput {
  const b = obj(body);
  const sc = b.stockCode === undefined || b.stockCode === null || b.stockCode === '' ? undefined : code(b.stockCode);
  return {
    type: oneOf(b.type, TXN_TYPES, 'type'),
    shares: num(b.shares, 'shares', { min: 0, max: 1e10 }),
    pricePerShare: num(b.pricePerShare, 'pricePerShare', { min: 0, max: 1e8 }),
    ...(sc ? { stockCode: sc } : {}),
  };
}

export function dividendItems(body: unknown): DividendSyncItem[] {
  const b = obj(body);
  if (!Array.isArray(b.items)) throw bad('items 必須是陣列');
  if (b.items.length > 5000) throw bad('items 太多（上限 5000 筆）');
  return b.items.map((raw, i) => {
    const it = obj(raw, `items[${i}]`);
    return {
      stockCode: code(it.stockCode, `items[${i}].stockCode`),
      stockName: typeof it.stockName === 'string' ? it.stockName.slice(0, 100) : '',
      date: date(it.date, `items[${i}].date`),
      perShare: num(it.perShare, `items[${i}].perShare`, { min: 0 }),
      sharesHeld: num(it.sharesHeld, `items[${i}].sharesHeld`, { min: 0 }),
      total: num(it.total, `items[${i}].total`, { min: 0 }),
    };
  });
}

export function codeList(body: unknown): string[] {
  const b = obj(body);
  if (!Array.isArray(b.codes)) throw bad('codes 必須是陣列');
  if (b.codes.length > 500) throw bad('codes 太多（上限 500 檔）');
  return b.codes.map((c, i) => code(c, `codes[${i}]`));
}

// ── settings：網頁版只允許寫入白名單內的 key（避免改到 migration_* 等內部旗標） ──
export const WRITABLE_SETTING_KEYS: readonly string[] = [
  'rules_holding_cash_twd',
  'reserve_cash_twd',
  'cache_ttl_seconds',
  'brokerage_fee_rate',
  'transaction_tax_rate',
  'color_up',
  'color_down',
  'brokerage_discount',
  'brokerage_min_fee',
];
const SETTING_KEY_RE = /^[a-z0-9_]{1,64}$/;

export function settingKey(k: string): string {
  if (!SETTING_KEY_RE.test(k)) throw bad('設定 key 格式錯誤');
  return k;
}

/** Jarvis 回傳的解讀。text 有值時沿用 20–2000 字規則；指標解讀未通過核對時允許 text 為空字串，但必須附合格的 analysis。 */
export function riskCommentary(body: unknown): { text: string; model: string; dataAsOf: string; analysis?: MarketAnalysis } {
  const b = obj(body);
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (text.length > 0 && (text.length < 20 || text.length > 2000)) throw bad('text 長度必須是 20–2000 字');
  if (typeof b.model !== 'string' || !b.model || b.model.length > 80) throw bad('model 格式錯誤');
  if (typeof b.dataAsOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.dataAsOf)) throw bad('dataAsOf 格式錯誤');
  const out = attachMarketAnalysis({ text, model: b.model, dataAsOf: b.dataAsOf }, b.analysis);
  if (text.length === 0 && !out.analysis) throw bad('text 長度必須是 20–2000 字，或提供合格的 analysis');
  return out;
}

export function writableSettingKey(k: string): string {
  settingKey(k);
  if (!WRITABLE_SETTING_KEYS.includes(k)) throw new HttpError(403, `網頁版不允許修改設定 ${k}`);
  return k;
}

export function settingValue(body: unknown, key?: string): string {
  const b = obj(body);
  if (typeof b.value !== 'string') throw bad('value 必須是字串');
  if (b.value.length > 1000) throw bad('value 太長');
  if ((key === 'color_up' || key === 'color_down') && !/^#[0-9a-fA-F]{6}$/.test(b.value)) {
    throw bad('顏色格式必須是 #RRGGBB');
  }
  if (key === 'brokerage_discount') {
    const n = Number(b.value);
    if (b.value.trim() === '' || !Number.isFinite(n) || n < 0.01 || n > 1) throw bad('手續費折扣必須介於 0.01～1（例如 2.8 折填 0.28）');
  }
  if (key === 'brokerage_min_fee') {
    const n = Number(b.value);
    if (b.value.trim() === '' || !Number.isInteger(n) || n < 0 || n > 1000) throw bad('最低手續費必須是 0～1000 的整數');
  }
  return b.value;
}

/** 券商 CSV（前端已解析好的列）：驗證型別與數量，避免亂傳 */
export function brokerCsvInput(body: unknown): import('../../shared/brokerCsv.ts').BrokerCsv {
  const b = obj(body);
  const c = obj(b.csv, 'csv');
  if (c.kind !== 'lots' && c.kind !== 'summary') throw bad('csv.kind 必須是 lots 或 summary');
  if (!Array.isArray(c.rows) || c.rows.length === 0 || c.rows.length > 500) throw bad('csv.rows 必須是 1～500 列');
  const skipped = Array.isArray(c.skipped) ? c.skipped.slice(0, 100).map(x => String(x).slice(0, 200)) : [];
  if (c.kind === 'lots') {
    return {
      kind: 'lots', skipped,
      rows: c.rows.map((raw, i) => {
        const r = obj(raw, `rows[${i}]`);
        return {
          name: str(r.name, `rows[${i}].name`, 100),
          shares: num(r.shares, `rows[${i}].shares`, { min: 0.0001, max: 1e10 }),
          price: num(r.price, `rows[${i}].price`, { min: 0.0001, max: 1e8 }),
          cost: num(r.cost, `rows[${i}].cost`, { min: 0.0001, max: 1e12 }),
          date: date(r.date, `rows[${i}].date`),
          orderNo: typeof r.orderNo === 'string' ? r.orderNo.trim().slice(0, 40) : '',
        };
      }),
    };
  }
  return {
    kind: 'summary', skipped,
    rows: c.rows.map((raw, i) => {
      const r = obj(raw, `rows[${i}]`);
      return {
        name: str(r.name, `rows[${i}].name`, 100),
        shares: num(r.shares, `rows[${i}].shares`, { min: 0.0001, max: 1e10 }),
        cost: num(r.cost, `rows[${i}].cost`, { min: 0.0001, max: 1e12 }),
        value: num(r.value, `rows[${i}].value`, { min: 0, max: 1e12 }),
      };
    }),
  };
}

export function selectedIds(body: unknown): string[] {
  const b = obj(body);
  if (!Array.isArray(b.selected) || b.selected.length > 500) throw bad('selected 必須是陣列（最多 500 項）');
  return b.selected.map((x, i) => str(x, `selected[${i}]`, 100));
}

export function marketKey(v: unknown): MarketKey {
  return oneOf(v, MARKET_KEYS, 'key');
}

export function marketRange(v: unknown): MarketRange {
  if (v === null || v === undefined || v === '') return '3mo';
  return oneOf(v, MARKET_RANGES, 'range');
}
