import type { QuoteData, PriceHistoryPoint } from '../../shared/types.ts';
import type { MarketBar } from '../../shared/market.ts';

export interface RawDividend {
  date: string;     // YYYY-MM-DD
  perShare: number; // 每股配息金額
}

export interface IPriceProvider {
  readonly name: string;
  fetchQuote(stockCode: string): Promise<QuoteData>;
  fetchQuotes(stockCodes: string[]): Promise<QuoteData[]>;
  fetchHistory(stockCode: string, from: Date, to: Date): Promise<PriceHistoryPoint[]>;
  fetchDividends(stockCode: string, from: Date, to: Date): Promise<RawDividend[]>;
}

/** 行情（匯率、原油、指數）：用 Yahoo 原始代號抓報價與日 K */
export interface IMarketDataProvider {
  fetchTickerQuote(ticker: string): Promise<{ value: number; change: number; changePct: number; time: string } | null>;
  fetchTickerBars(ticker: string, from: Date, to: Date): Promise<MarketBar[]>;
}
