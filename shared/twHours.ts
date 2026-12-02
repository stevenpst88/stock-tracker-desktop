// 台股交易時段判斷（台北時間 週一至週五 09:00–13:35，含收盤試算後的緩衝）。
// 不含國定假日（不維護假日表）：假日被當成盤中時，只是多打幾次 API、拿到的仍是上一個交易日收盤價。
// 純函式、不依賴環境，前後端共用。

const TW_OFFSET_MS = 8 * 3600_000;
const OPEN_MIN = 9 * 60;
const CLOSE_MIN = 13 * 60 + 35;

/** 盤中：後端股價快取壓到這麼短 */
export const LIVE_CACHE_TTL_SECONDS = 15;
/** 盤中：頁面自動刷新間隔 */
export const LIVE_POLL_MS = 20_000;
/** 盤後／假日：頁面自動刷新間隔 */
export const IDLE_POLL_MS = 5 * 60_000;

/** 是否在台股交易時段（台北時間週一至週五 09:00–13:35） */
export function isTwTradingSession(ms: number = Date.now()): boolean {
  const d = new Date(ms + TW_OFFSET_MS); // 用 UTC getter 讀台北時間
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  return min >= OPEN_MIN && min < CLOSE_MIN;
}

/** 頁面自動刷新間隔：盤中 20 秒，其餘 5 分鐘 */
export function pollIntervalMs(ms: number = Date.now()): number {
  return isTwTradingSession(ms) ? LIVE_POLL_MS : IDLE_POLL_MS;
}

/**
 * 快取是否過期：超過 TTL；或快取是盤中抓的、現在已收盤（收盤後要再抓一次拿最終收盤價）。
 * 盤中 TTL 取 min(設定值, 15 秒)。
 */
export function isQuoteStale(fetchedAtMs: number, ttlSeconds: number, nowMs: number = Date.now()): boolean {
  const live = isTwTradingSession(nowMs);
  const ttl = live ? Math.min(ttlSeconds, LIVE_CACHE_TTL_SECONDS) : ttlSeconds;
  if (nowMs - fetchedAtMs > ttl * 1000) return true;
  return isTwTradingSession(fetchedAtMs) && !live;
}
