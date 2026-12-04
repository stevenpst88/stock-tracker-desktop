// 市場公告與新聞：解析與抓取（只在 Jarvis 主機上跑，不進 app）。
// 外部文字一律當資料處理；連結只用自己組出的固定網域，不採用來源給的網址。

export type NewsSourceKey = 'twse' | 'tpex' | 'cnyes';

export const NEWS_SOURCE_LABEL: Record<NewsSourceKey, string> = {
  twse: '證交所重大訊息', tpex: '櫃買重大訊息', cnyes: '鉅亨新聞',
};

/** 上市櫃公司在公開資訊觀測站發布的重大訊息 */
export interface Announcement {
  id: string;
  market: 'TWSE' | 'TPEx';
  code: string;
  name: string;
  subject: string;
  detail: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM */
  time: string;
}

export interface Headline {
  id: string;
  title: string;
  summary: string;
  content: string;
  url: string;
  /** 新聞標記的台股代號 */
  codes: string[];
  publishedAt: string;
}

export interface News {
  announcements: Announcement[];
  headlines: Headline[];
  failed: NewsSourceKey[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}

/** 新聞內文是跳脫過的 HTML → 純文字 */
export function htmlToText(html: string): string {
  return decodeEntities(
    decodeEntities(html)
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  ).replace(/[ \t\r ]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 民國日期 1151203 → 2026-12-03 */
function rocDate(v: string): string {
  const m = /^(\d{2,3})(\d{2})(\d{2})$/.exec(v);
  return m ? `${Number(m[1]) + 1911}-${m[2]}-${m[3]}` : '';
}

/** 發言時間 90620 → 09:06 */
function hhmm(v: string): string {
  const s = v.padStart(6, '0');
  return /^\d{6}$/.test(s) ? `${s.slice(0, 2)}:${s.slice(2, 4)}` : '';
}

/** 證交所與櫃買中心的欄位名稱不同，證交所的「主旨」欄名後面還多一個空格 */
export function parseAnnouncements(raw: unknown, market: 'TWSE' | 'TPEx'): Announcement[] {
  if (!Array.isArray(raw)) throw new Error('重大訊息格式不符');
  const out: Announcement[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    const row: Record<string, string> = Object.fromEntries(Object.entries(item ?? {}).map(([k, v]) => [k.trim(), str(v)]));
    const code = row['公司代號'] || row.SecuritiesCompanyCode || '';
    const subject = (row['主旨'] ?? '').replace(/\s+/g, ' ');
    const date = rocDate(row['發言日期'] ?? '');
    if (!code || !subject || !date) continue;
    out.push({
      id: `${market}|${code}|${date}|${row['發言時間'] ?? ''}|${subject}`,
      market, code, name: row['公司名稱'] || row.CompanyName || '', subject,
      detail: (row['說明'] ?? '').replace(/\r/g, ''), date, time: hhmm(row['發言時間'] ?? ''),
    });
  }
  // 有資料卻一筆都解析不出來，代表欄位改了，不能當成「今天沒有公告」
  if (out.length === 0 && raw.length > 0) throw new Error('重大訊息欄位不符');
  return out;
}

const SUMMARY_LENGTH = 120;

export function parseHeadlines(raw: unknown): Headline[] {
  const data = (raw as { items?: { data?: unknown } } | null)?.items?.data;
  if (!Array.isArray(data)) throw new Error('新聞格式不符');
  const out: Headline[] = [];
  for (const row of data as Record<string, unknown>[]) {
    const id = Number(row?.newsId);
    const title = htmlToText(str(row?.title));
    const at = Number(row?.publishAt);
    if (!Number.isInteger(id) || id <= 0 || !title || !(at > 0)) continue;
    const content = htmlToText(str(row.content));
    const flat = (htmlToText(str(row.summary)) || content).replace(/\s+/g, ' ');
    const summary = flat.length > SUMMARY_LENGTH ? `${flat.slice(0, SUMMARY_LENGTH)}…` : flat;
    const codes = Array.isArray(row.stock) ? row.stock.filter((c): c is string => typeof c === 'string' && /^\d{4,6}[A-Z]?$/.test(c)) : [];
    out.push({
      id: `cnyes|${id}`, title, summary, content, codes,
      url: `https://news.cnyes.com/news/id/${id}`,
      publishedAt: new Date(at * 1000).toISOString(),
    });
  }
  if (out.length === 0 && data.length > 0) throw new Error('新聞欄位不符');
  return out;
}

export type JsonFetcher = (url: string) => Promise<unknown>;

const TIMEOUT_MS = 15_000;
const NEWS_HOURS = 24;
const NEWS_MAX_PAGES = 5;

const TWSE = 'https://openapi.twse.com.tw/v1/opendata/t187ap04_L';
const TPEX = 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O';
const CNYES = 'https://api.cnyes.com/media/api/v1/newslist/category/tw_stock';

const defaultFetch: JsonFetcher = async url => {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

export async function fetchNews(fetchJson: JsonFetcher = defaultFetch, now = Date.now()): Promise<News> {
  const failed: NewsSourceKey[] = [];
  const attempt = async <T>(key: NewsSourceKey, run: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await run();
    } catch (e) {
      console.warn(`[News] ${key} failed:`, (e as Error).message);
      failed.push(key);
      return [];
    }
  };
  const [twse, tpex, headlines] = await Promise.all([
    attempt<Announcement>('twse', async () => parseAnnouncements(await fetchJson(TWSE), 'TWSE')),
    attempt<Announcement>('tpex', async () => parseAnnouncements(await fetchJson(TPEX), 'TPEx')),
    attempt<Headline>('cnyes', () => recentHeadlines(fetchJson, now)),
  ]);
  const newestFirst = (a: Announcement, b: Announcement) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`);
  return { announcements: [...twse, ...tpex].sort(newestFirst), headlines, failed };
}

/** 最近 24 小時的台股新聞，由新到舊 */
async function recentHeadlines(fetchJson: JsonFetcher, now: number): Promise<Headline[]> {
  const end = Math.floor(now / 1000);
  const query = `limit=30&startAt=${end - NEWS_HOURS * 3600}&endAt=${end}`;
  const byId = new Map<string, Headline>();
  for (let page = 1; page <= NEWS_MAX_PAGES; page++) {
    const raw = await fetchJson(`${CNYES}?${query}&page=${page}`);
    for (const h of parseHeadlines(raw)) byId.set(h.id, h);
    const last = (raw as { items?: { last_page?: number } }).items?.last_page ?? 1;
    if (page >= last) break;
  }
  return [...byId.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}
