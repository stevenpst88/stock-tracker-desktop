// 證交所「基本市況報導」即時行情（mis.twse.com.tw）。上市（tse）與上櫃（otc）一次批次查詢，幾乎即時。
// 這個端點沒有官方公開文件：格式可能改，所以呼叫端一律要有 Yahoo 備援，這裡任何失敗都回空陣列、不丟錯。
import type { QuoteData } from '../../shared/types.ts';

const ENDPOINT = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp';
const TIMEOUT_MS = 8000;

export interface MisMessage {
  c?: string;   // 代碼
  n?: string;   // 名稱（查無此代碼時沒有這欄）
  z?: string;   // 最近成交價，尚無成交為 '-'
  y?: string;   // 昨收
  v?: string;   // 累計成交量（張）
  a?: string;   // 最佳五檔賣價，以 _ 分隔
  b?: string;   // 最佳五檔買價，以 _ 分隔
  trade?: { z?: string }; // 最近一筆成交（有些回應才有）
  [k: string]: unknown;
}

const toNum = (s: unknown): number => {
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};

/** 五檔字串的第一檔（最佳買／賣價） */
const firstQuote = (s: unknown): number => toNum(String(s ?? '').split('_')[0]);

/**
 * 現價：z 是「最新一個撮合 tick 的成交價」，這個 tick 沒成交時是 '-'（盤中很常見，不代表沒交易）。
 * 依序退：trade.z（最近一筆成交）→ 最佳買賣價中間值 → 昨收（還沒開盤／完全沒報價）。
 */
function pickPrice(m: MisMessage, prev: number): number {
  const z = toNum(m.z);
  if (z > 0) return z;
  const tz = toNum(m.trade?.z);
  if (tz > 0) return tz;
  const bid = firstQuote(m.b);
  const ask = firstQuote(m.a);
  if (bid > 0 && ask > 0) return (bid + ask) / 2;
  return prev;
}

/** 把 MIS 回傳的列轉成 QuoteData；查無代碼、昨收或成交價都無法判讀的列略過 */
export function parseMisMessages(msgs: MisMessage[], now: Date = new Date()): QuoteData[] {
  const out = new Map<string, QuoteData>();
  for (const m of msgs) {
    if (!m.c || !m.n) continue; // tse_ 與 otc_ 都查，查不到的那個沒有 n
    const prev = toNum(m.y);
    const price = pickPrice(m, prev);
    if (!(price > 0)) continue;
    const changeAbs = prev > 0 ? price - prev : 0;
    const vol = toNum(m.v);
    out.set(m.c, {
      stockCode: m.c,
      price,
      changeAbs,
      changePct: prev > 0 ? (changeAbs / prev) * 100 : 0,
      volume: Number.isFinite(vol) ? vol * 1000 : 0, // 張 → 股，與 Yahoo 一致
      fetchedAt: now.toISOString(),
      isDelayed: false,
    });
  }
  return [...out.values()];
}

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** 批次抓即時報價；整個請求失敗（逾時、被擋、格式變了）回 []，由呼叫端改用備援 */
export async function fetchTwseMisQuotes(codes: string[], fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<QuoteData[]> {
  const unique = [...new Set(codes.filter(c => /^[0-9A-Za-z]{4,8}$/.test(c)))];
  if (unique.length === 0) return [];
  const exCh = unique.flatMap(c => [`tse_${c}.tw`, `otc_${c}.tw`]).join('|');
  const url = `${ENDPOINT}?ex_ch=${encodeURIComponent(exCh)}&json=1&delay=0`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://mis.twse.com.tw/stock/index.jsp', Accept: 'application/json' },
      signal: ctl.signal,
    });
    if (!res.ok) { console.warn(`[TWSE-MIS] HTTP ${res.status}`); return []; }
    const body = (await res.json()) as { msgArray?: MisMessage[] };
    if (!Array.isArray(body.msgArray)) { console.warn('[TWSE-MIS] 回傳格式不符（沒有 msgArray）'); return []; }
    return parseMisMessages(body.msgArray);
  } catch (err) {
    console.warn('[TWSE-MIS] 抓取失敗：', (err as Error).message);
    return [];
  } finally {
    clearTimeout(timer);
  }
}
