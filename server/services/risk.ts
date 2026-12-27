// 市場風險燈號服務：Yahoo 日收盤、證交所三大法人、上市大盤（加權與成交金額）、公司產業別。只有記憶體快取，不寫 DB。
import type { DbExecutor } from '../db/types.ts';
import type { IMarketDataProvider } from '../providers/IPriceProvider.ts';
import { evaluateRisk, sectorFromCode, sectorFromText } from '../../shared/risk.ts';
import type { DailyClose, InstitutionalDay, MarginSnap, RiskBoard, SectorMap, TwMarketDay, TxForeignOi } from '../../shared/risk.ts';

const BOARD_TTL_MS = 10 * 60_000;
/** 有項目抓失敗時只快取一下，讓下次重試 */
const PARTIAL_TTL_MS = 60_000;
const INDUSTRY_TTL_MS = 24 * 60 * 60_000;
const HISTORY_DAYS = 25;
const INST_DAYS = 3;
const MAX_LOOKBACK_DAYS = 12;
const TIMEOUT_MS = 15_000;

const BFI82U = 'https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json';
/** 上市每日成交資訊（加權收盤、成交金額）。date=當月 1 日會回該月；未設定環境變數就打證交所。 */
const FMTQIK = 'https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?response=json';
/** 信用交易統計的市場彙總（融資金額）。不帶日期會回最新交易日。 */
const MARGIN_URL = 'https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?response=json&selectType=MS';
/** 期交所三大法人、區分各期貨契約。只取臺股期貨的外資及陸資。 */
const TXOI_URL = 'https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate';
const INDUSTRY_SOURCES = [
  { url: 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L', code: '公司代號', industry: '產業別' },
  { url: 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O', code: 'SecuritiesCompanyCode', industry: 'SecuritiesIndustryCode' },
];

export type JsonFetcher = (url: string) => Promise<unknown>;

const defaultFetch: JsonFetcher = async url => {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

/** 證交所三大法人金額統計表 → 億元；非交易日或格式不符回 null */
export function parseInstitutional(raw: unknown): InstitutionalDay | null {
  const r = raw as { stat?: string; title?: string; data?: string[][] } | null;
  if (r?.stat !== 'OK' || !Array.isArray(r.data)) return null;
  const m = /(\d{2,3})年(\d{2})月(\d{2})日/.exec(r.title ?? '');
  if (!m) return null;
  const sum = (match: (name: string) => boolean) => {
    const rows = r.data!.filter(row => match(row[0] ?? ''));
    if (rows.length === 0) return null;
    const total = rows.reduce((s, row) => s + Number(String(row[3]).replace(/,/g, '')), 0);
    return Number.isFinite(total) ? Math.round(total / 1e7) / 10 : null;
  };
  const foreign = sum(n => n.startsWith('外資'));
  const trust = sum(n => n.startsWith('投信'));
  const dealer = sum(n => n.startsWith('自營商'));
  if (foreign === null || trust === null || dealer === null) return null;
  return { date: `${Number(m[1]) + 1911}-${m[2]}-${m[3]}`, foreign, trust, dealer };
}

function rocDate(v: string): string {
  const m = /^(\d{2,3})\/?(\d{2})\/?(\d{2})$/.exec(v.trim());
  return m ? `${Number(m[1]) + 1911}-${m[2]}-${m[3]}` : '';
}

function amount(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/,/g, '').trim()) : NaN;
  return Number.isFinite(n) ? n : null;
}

function marketRow(row: unknown): TwMarketDay | null {
  let date = '';
  let index: number | null = null;
  let turnover: number | null = null;
  if (Array.isArray(row)) {
    date = rocDate(String(row[0] ?? ''));
    turnover = amount(row[2]);
    index = amount(row[4]);
  } else if (row && typeof row === 'object') {
    const r = row as Record<string, unknown>;
    date = rocDate(String(r.Date ?? ''));
    turnover = amount(r.TradeValue);
    index = amount(r.TAIEX);
  }
  if (!date || index === null || turnover === null || index <= 0 || turnover <= 0) return null;
  return { date, index, turnover };
}

/** 證交所 FMTQIK：舊版 data 列或 openapi 物件陣列。格式不符或沒有有效列就回空陣列，不補 0。 */
export function parseMarketDays(raw: unknown): TwMarketDay[] {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && (raw as { stat?: string }).stat === 'OK' && Array.isArray((raw as { data?: unknown }).data)
      ? (raw as { data: unknown[] }).data
      : [];
  const byDate = new Map<string, TwMarketDay>();
  for (const row of rows) {
    const day = marketRow(row);
    if (day) byDate.set(day.date, day);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** FMTQIK 正常回應、但該月還沒有交易日；其他無法解析的回應視為失敗。 */
function isEmptyMarketMonth(raw: unknown): boolean {
  if (Array.isArray(raw)) return raw.length === 0;
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as { stat?: unknown; data?: unknown };
  const emptyData = Array.isArray(r.data) && r.data.length === 0;
  if (r.stat === 'OK') return emptyData;
  return r.stat === '很抱歉，沒有符合條件的資料!' && (r.data == null || emptyData);
}

function ymd(v: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

function intField(v: unknown): number | null {
  if (typeof v === 'number') return Number.isInteger(v) ? v : null;
  if (typeof v !== 'string' || !/^-?\d+$/.test(v.replace(/,/g, '').trim())) return null;
  const n = Number(v.replace(/,/g, '').trim());
  return Number.isSafeInteger(n) ? n : null;
}

/** 融資金額列的單位是仟元。餘額不是正數就當沒抓到，不回 0。 */
export function parseMargin(raw: unknown): MarginSnap | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as { stat?: string; date?: string; tables?: { fields?: unknown; data?: unknown }[] };
  if (body.stat !== 'OK' || !Array.isArray(body.tables)) return null;
  const table = body.tables.find(t => Array.isArray(t.fields) && t.fields.includes('今日餘額') && t.fields.includes('前日餘額'));
  if (!table || !Array.isArray(table.fields) || !Array.isArray(table.data)) return null;
  const fields = table.fields as string[];
  const row = (table.data as unknown[][]).find(r => Array.isArray(r) && String(r[0] ?? '').startsWith('融資金額'));
  if (!row) return null;
  const prev = intField(row[fields.indexOf('前日餘額')]);
  const cur = intField(row[fields.indexOf('今日餘額')]);
  const date = ymd(String(body.date ?? ''));
  if (!date || prev === null || cur === null || prev <= 0 || cur <= 0) return null;
  return { date, previous: prev * 1000, balance: cur * 1000 };
}

/** 期交所三大法人明細裡的臺股期貨、外資及陸資。口數對不上或兩邊都是 0 就當沒抓到。 */
export function parseTxForeignOi(raw: unknown): TxForeignOi | null {
  if (!Array.isArray(raw)) return null;
  const row = raw.find(x => {
    if (!x || typeof x !== 'object') return false;
    const r = x as Record<string, unknown>;
    return r.ContractCode === '臺股期貨' && r.Item === '外資及陸資';
  }) as Record<string, unknown> | undefined;
  if (!row) return null;
  const date = ymd(String(row.Date ?? ''));
  const long = intField(row['OpenInterest(Long)']);
  const short = intField(row['OpenInterest(Short)']);
  const net = intField(row['OpenInterest(Net)']);
  if (!date || long === null || short === null || net === null) return null;
  if (long < 0 || short < 0 || (long === 0 && short === 0) || net !== long - short) return null;
  return { date, net, long, short };
}

/** 以台北時間取某個月的 1 日，給 FMTQIK 的 date 參數 */
export function taipeiMonthStart(ms: number, monthsBack = 0): string {
  const shifted = new Date(ms + 8 * 3600_000);
  const d = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() - monthsBack, 1));
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}01`;
}

function fmtqikUrl(date: string): string {
  const override = process.env.RISK_FMTQIK_URL?.trim();
  const base = override || FMTQIK;
  return `${base}${base.includes('?') ? '&' : '?'}date=${date}`;
}

export class RiskService {
  private readonly provider: IMarketDataProvider;
  private readonly fetchJson: JsonFetcher;
  private readonly now: () => number;
  private board: { until: number; value: RiskBoard } | null = null;
  private pending: Promise<RiskBoard> | null = null;
  private readonly instByDate = new Map<string, InstitutionalDay | null>();
  private industries: { until: number; value: Map<string, string> } | null = null;

  constructor(provider: IMarketDataProvider, fetchJson: JsonFetcher = defaultFetch, now: () => number = Date.now) {
    this.provider = provider;
    this.fetchJson = fetchJson;
    this.now = now;
  }

  async getBoard(): Promise<RiskBoard> {
    if (this.board && this.now() < this.board.until) return this.board.value;
    this.pending ??= this.build().finally(() => { this.pending = null; });
    return this.pending;
  }

  private async build(): Promise<RiskBoard> {
    const [us10y, sox, nasdaq, vix, usdTwd, dxy, tsmAdr, tsmTw, institutional, twMarket, margin, txForeignOi] = await Promise.all([
      ...['^TNX', '^SOX', '^IXIC', '^VIX', 'TWD=X', 'DX-Y.NYB', 'TSM', '2330.TW'].map(t => this.closes(t)),
      this.institutional(),
      this.twMarket(),
      this.margin(),
      this.txForeignOi(),
    ]) as [DailyClose[], DailyClose[], DailyClose[], DailyClose[], DailyClose[], DailyClose[], DailyClose[], DailyClose[], InstitutionalDay[], TwMarketDay[], MarginSnap | null, TxForeignOi | null];
    const value = evaluateRisk(
      { us10y, sox, nasdaq, vix, usdTwd, dxy, tsmAdr, tsmTw, institutional, twMarket, margin, txForeignOi },
      new Date(this.now()).toISOString(),
    );
    this.board = { until: this.now() + (value.failed.length > 0 ? PARTIAL_TTL_MS : BOARD_TTL_MS), value };
    return value;
  }

  private async closes(ticker: string): Promise<DailyClose[]> {
    const to = new Date(this.now());
    const from = new Date(this.now() - HISTORY_DAYS * 86_400_000);
    try {
      const bars = await this.provider.fetchTickerBars(ticker, from, to);
      return bars.map(b => ({ date: b.date, close: b.close }));
    } catch (e) {
      console.warn(`[Risk] ${ticker} failed:`, (e as Error).message);
      return [];
    }
  }

  /**
   * 上市加權收盤與成交金額。這個月正常回應但尚無交易日時，沿用上個月最近交易日並保留原日期；
   * 這個月抓取失敗或回應異常就整段留空。兩個月都有資料時合併，讓月初也能算近 5 日均量。
   */
  private async twMarket(): Promise<TwMarketDay[]> {
    const now = this.now();
    const load = async (monthsBack: number): Promise<{ days: TwMarketDay[]; noData: boolean }> => {
      try {
        const raw = await this.fetchJson(fmtqikUrl(taipeiMonthStart(now, monthsBack)));
        return { days: parseMarketDays(raw), noData: isEmptyMarketMonth(raw) };
      } catch (e) {
        console.warn('[Risk] FMTQIK failed:', (e as Error).message);
        return { days: [], noData: false };
      }
    };
    const [current, previous] = await Promise.all([load(0), load(1)]);
    if (current.days.length === 0 && !current.noData) return [];
    const byDate = new Map<string, TwMarketDay>();
    for (const day of [...previous.days, ...current.days]) byDate.set(day.date, day);
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  private async margin(): Promise<MarginSnap | null> {
    try {
      return parseMargin(await this.fetchJson(process.env.RISK_MARGIN_URL?.trim() || MARGIN_URL));
    } catch (e) {
      console.warn('[Risk] margin failed:', (e as Error).message);
      return null;
    }
  }

  private async txForeignOi(): Promise<TxForeignOi | null> {
    try {
      return parseTxForeignOi(await this.fetchJson(process.env.RISK_TXOI_URL?.trim() || TXOI_URL));
    } catch (e) {
      console.warn('[Risk] tx oi failed:', (e as Error).message);
      return null;
    }
  }

  /** 最近幾個交易日的三大法人（由舊到新）；最新一天抓不到就回空陣列 */
  private async institutional(): Promise<InstitutionalDay[]> {
    try {
      const latest = parseInstitutional(await this.fetchJson(BFI82U));
      if (!latest) return [];
      const days = [latest];
      const cursor = new Date(`${latest.date}T00:00:00Z`);
      for (let i = 0; i < MAX_LOOKBACK_DAYS && days.length < INST_DAYS; i++) {
        cursor.setUTCDate(cursor.getUTCDate() - 1);
        if (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) continue;
        const key = cursor.toISOString().slice(0, 10).replace(/-/g, '');
        let day = this.instByDate.get(key);
        if (day === undefined) {
          try {
            day = parseInstitutional(await this.fetchJson(`${BFI82U}&type=day&dayDate=${key}`));
            this.instByDate.set(key, day);
          } catch {
            break; // 中間缺一天就不再往回，避免把不連續的日子算成連賣
          }
        }
        if (day) days.unshift(day);
      }
      return days;
    } catch (e) {
      console.warn('[Risk] institutional failed:', (e as Error).message);
      return [];
    }
  }

  private async industryCodes(): Promise<Map<string, string>> {
    if (this.industries && this.now() < this.industries.until) return this.industries.value;
    const map = new Map<string, string>();
    let ok = 0;
    await Promise.all(INDUSTRY_SOURCES.map(async src => {
      try {
        const rows = await this.fetchJson(src.url) as Record<string, string>[];
        for (const row of rows) {
          const code = row[src.code]?.trim();
          if (code) map.set(code, row[src.industry]?.trim() ?? '');
        }
        ok++;
      } catch (e) {
        console.warn('[Risk] industry list failed:', (e as Error).message);
      }
    }));
    this.industries = { until: this.now() + (ok === INDUSTRY_SOURCES.length ? INDUSTRY_TTL_MS : PARTIAL_TTL_MS), value: map };
    return map;
  }

  /** 帳上股票的產業類別：使用者手動填的產業優先，其次官方產業別 */
  async getSectors(db: DbExecutor): Promise<SectorMap> {
    const stocks = await db.all<{ code: string; industry: string | null }>('SELECT code, industry FROM stocks');
    const official = await this.industryCodes();
    const out: SectorMap = {};
    for (const s of stocks) {
      out[s.code] = sectorFromText(s.industry ?? '') ?? sectorFromCode(official.get(s.code) ?? '');
    }
    return out;
  }
}
