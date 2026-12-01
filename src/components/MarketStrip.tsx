import clsx from 'clsx';
import { MARKET_TICKERS } from '../../shared/market';
import { useMarketBoard } from '../hooks/useMarketBoard';

function fmt(n: number, decimals: number) {
  return n.toLocaleString('zh-TW', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** 一排行情小卡：美元／台幣、WTI、Brent、加權指數、那斯達克（每分鐘自動更新） */
export default function MarketStrip() {
  const { board, error } = useMarketBoard();
  const updated = board ? new Date(board.fetchedAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : null;

  return (
    <div className="mb-6">
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        {MARKET_TICKERS.map(t => {
          const q = board?.quotes[t.key];
          const up = (q?.change ?? 0) > 0;
          const down = (q?.change ?? 0) < 0;
          return (
            <div key={t.key} className="bg-slate-900 rounded-xl border border-slate-800 px-4 py-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-slate-400">{t.label}</span>
                <span className="text-[10px] text-slate-600">{t.unit}</span>
              </div>
              {q ? (
                <>
                  <div className="text-lg font-semibold text-slate-100 tabular-nums mt-0.5">{fmt(q.value, t.decimals)}</div>
                  <div className={clsx('text-xs tabular-nums', up ? 'text-emerald-400' : down ? 'text-red-400' : 'text-slate-400')}>
                    {q.change > 0 ? '+' : ''}{fmt(q.change, t.decimals)}（{q.changePct > 0 ? '+' : ''}{q.changePct.toFixed(2)}%）
                  </div>
                </>
              ) : (
                <div className="text-sm text-slate-500 mt-1">{board ? '暫時抓不到' : '載入中...'}</div>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[11px] text-slate-600 mt-1.5">
        {error ? <span className="text-red-400">行情更新失敗：{error}</span> : updated ? `行情每分鐘自動更新（${updated}）・資料來源 Yahoo Finance，可能延遲` : null}
      </p>
    </div>
  );
}
