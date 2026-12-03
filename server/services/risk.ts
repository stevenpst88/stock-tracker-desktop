// 市場風險燈號服務：Yahoo 日收盤＋證交所三大法人＋公司產業別。只有記憶體快取，不寫 DB。
import type { DbExecutor } from '../db/types.ts';
import type { IMarketDataProvider } from '../providers/IPriceProvider.ts';
import { evaluateRisk, sectorFromCode, sectorFromText } from '../../shared/risk.ts';
import type { DailyClose, InstitutionalDay, RiskBoard, SectorMap } from '../../shared/risk.ts';

const BOARD_TTL_MS = 10 * 60_000;
/** 有項目抓失敗時只快取一下，讓下次重試 */
const PARTIAL_TTL_MS = 60_000;
const INDUSTRY_TTL_MS = 24 * 60 * 60_000;
const HISTORY_DAYS = 25;
const INST_DAYS = 3;
const MAX_LOOKBACK_DAYS = 12;
const TIMEOUT_MS = 15_000;

const BFI82U = 'https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json';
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
    const [us10y, sox, nasdaq, vix, usdTwd, dxy, tsmAdr, tsmTw, institutional] = await Promise.all([
      ...['^TNX', '^SOX', '^IXIC', '^VIX', 'TWD=X', 'DX-Y.NYB', 'TSM', '2330.TW'].map(t => this.closes(t)),
      this.institutional(),
    ]) as [DailyClose[], DailyClose[], DailyClose[], DailyClose[], DailyClose[], DailyClose[], DailyClose[], DailyClose[], InstitutionalDay[]];
    const value = evaluateRisk(
      { us10y, sox, nasdaq, vix, usdTwd, dxy, tsmAdr, tsmTw, institutional },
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
