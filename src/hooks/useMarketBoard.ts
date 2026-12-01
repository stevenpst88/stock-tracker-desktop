import { useCallback, useEffect, useRef, useState } from 'react';
import type { MarketBoard } from '../../shared/market';
import { api } from '../api';

/** 行情（匯率、原油、指數）每分鐘自動更新；頁面隱藏時暫停 */
const REFRESH_INTERVAL = 60_000;

export function useMarketBoard() {
  const [board, setBoard] = useState<MarketBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastFetch = useRef(0);

  const fetchBoard = useCallback(async () => {
    lastFetch.current = Date.now();
    try {
      setBoard(await api.market.board());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    let id: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (id == null) id = setInterval(fetchBoard, REFRESH_INTERVAL); };
    const stop = () => { if (id != null) { clearInterval(id); id = null; } };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastFetch.current > REFRESH_INTERVAL) fetchBoard();
        start();
      } else {
        stop();
      }
    };
    fetchBoard();
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [fetchBoard]);

  return { board, error, refresh: fetchBoard };
}
