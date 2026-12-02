import { useState, useEffect, useCallback, useRef } from 'react';
import type { PortfolioSummary } from '../../shared/types';
import { api } from '../api';
import { pollIntervalMs } from '../../shared/twHours';

// 自動刷新間隔：盤中 20 秒（後端快取同時壓到 15 秒）、盤後與假日 5 分鐘，見 shared/twHours.ts
/** 從背景切回前景時，距上次抓取超過這個時間就立刻刷新 */
const STALE_ON_VISIBLE = 60_000;

export function usePortfolio() {
  const [data, setData] = useState<PortfolioSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const lastFetch = useRef(0);

  const fetch = useCallback(async () => {
    lastFetch.current = Date.now();
    try {
      const result = await api.portfolio.summary();
      setData(result);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  /** 強制刷新：先清股價快取，再重新抓取 */
  const forceRefresh = useCallback(async () => {
    try {
      await api.prices.invalidate();
    } catch {/* ignore */}
    await fetch();
  }, [fetch]);

  // 只在頁面可見時輪詢；間隔每次重算（盤中 20 秒、盤後 5 分鐘），隱藏時停掉計時器
  useEffect(() => {
    let id: ReturnType<typeof setTimeout> | null = null;
    let active = false;
    const schedule = () => {
      id = setTimeout(async () => {
        id = null;
        await fetch();
        if (active) schedule();
      }, pollIntervalMs());
    };
    const start = () => { if (!active) { active = true; schedule(); } };
    const stop = () => { active = false; if (id != null) { clearTimeout(id); id = null; } };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastFetch.current > STALE_ON_VISIBLE) fetch();
        start();
      } else {
        stop();
      }
    };

    fetch();
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [fetch]);

  return { data, loading, error, refresh: fetch, forceRefresh };
}
