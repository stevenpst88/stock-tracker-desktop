// 分析頁「績效」區塊：年化報酬率（XIRR）、總報酬，和「同樣資金流改買 0050／加權」的對照。
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { api } from '../../api';
import { MIN_XIRR_DAYS } from '../../../shared/performance';
import type { PerformanceResult } from '../../../shared/performance';
import { formatTWD } from '../../components/CurrencyDisplay';

const pct = (v: number | null, digits = 2): string =>
  v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(digits)}%`;
const tone = (v: number | null): string =>
  v == null || v === 0 ? 'text-slate-200' : v > 0 ? 'text-up' : 'text-down';

function Metric({ label, value, sub, strong }: { label: string; value: string; sub?: string; strong?: boolean }) {
  return (
    <div>
      <div className="text-xs text-slate-500 mb-1">{label}</div>
      <div className={clsx('font-bold tabular-nums', strong ? 'text-xl' : 'text-lg')}>{value}</div>
      {sub && <div className="text-xs text-slate-500 mt-0.5 tabular-nums">{sub}</div>}
    </div>
  );
}

export default function PerformanceSection() {
  const [perf, setPerf] = useState<PerformanceResult | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    api.portfolio.performance()
      .then(p => { if (alive) setPerf(p); })
      .catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, []);

  if (error) return null; // 績效是附加資訊，抓不到不擋住整頁
  if (!perf) {
    return <div className="bg-slate-900 rounded-xl border border-slate-800 p-4 mb-6 text-sm text-slate-500">績效計算中...</div>;
  }
  if (!perf.since) return null;

  const tooShort = perf.days < MIN_XIRR_DAYS;
  const years = perf.days / 365;
  const xirrText = tooShort ? '期間太短' : pct(perf.xirr);
  const xirrExText = tooShort ? '期間太短' : pct(perf.xirrExDividends);

  return (
    <div className="bg-slate-900 rounded-xl border border-slate-800 p-4 mb-6">
      <div className="flex items-baseline justify-between gap-3 flex-wrap mb-4">
        <span className="text-sm font-medium text-slate-300">績效</span>
        <span className="text-xs text-slate-500">
          自 {perf.since} 起 · {perf.days} 天{years >= 1 ? `（約 ${years.toFixed(1)} 年）` : ''}
        </span>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className={tone(tooShort ? null : perf.xirr)}>
          <Metric label="年化報酬率（含配息）" value={xirrText} strong />
        </div>
        <div className={tone(tooShort ? null : perf.xirrExDividends)}>
          <Metric label="年化報酬率（不含配息）" value={xirrExText} />
        </div>
        <div className={tone(perf.totalReturn)}>
          <Metric
            label="總報酬（含未實現）"
            value={perf.totalReturn == null ? '—' : `${perf.totalReturn > 0 ? '+' : ''}${formatTWD(perf.totalReturn)}`}
            sub={`總投入 ${formatTWD(perf.invested)}`}
          />
        </div>
        <div className={tone(perf.totalReturnPct)}>
          <Metric label="累計報酬率" value={pct(perf.totalReturnPct)} sub="總報酬 ÷ 總投入" />
        </div>
      </div>

      {perf.benchmarks.length > 0 && (
        <div className="mt-5 border-t border-slate-800 pt-4">
          <div className="text-xs text-slate-500 mb-2">
            如果同樣的買賣時間與金額，改成買下面的標的（對照用）
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="text-left font-normal py-1 pr-4">標的</th>
                  <th className="text-right font-normal px-3">年化</th>
                  <th className="text-right font-normal px-3">累計</th>
                  <th className="text-right font-normal pl-3">與你相比</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-slate-800">
                  <td className="py-1.5 pr-4 text-slate-200">你的投資組合</td>
                  <td className={clsx('text-right px-3 tabular-nums', tone(tooShort ? null : perf.xirr))}>{tooShort ? '—' : pct(perf.xirr)}</td>
                  <td className={clsx('text-right px-3 tabular-nums', tone(perf.totalReturnPct))}>{pct(perf.totalReturnPct)}</td>
                  <td className="text-right pl-3 text-slate-500">—</td>
                </tr>
                {perf.benchmarks.map(b => {
                  const diff = !tooShort && perf.xirr != null && b.xirr != null ? perf.xirr - b.xirr
                    : perf.totalReturnPct != null && b.returnPct != null ? perf.totalReturnPct - b.returnPct : null;
                  return (
                    <tr key={b.key} className="border-t border-slate-800">
                      <td className="py-1.5 pr-4 text-slate-300">{b.label}</td>
                      <td className={clsx('text-right px-3 tabular-nums', tone(tooShort ? null : b.xirr))}>{tooShort ? '—' : pct(b.xirr)}</td>
                      <td className={clsx('text-right px-3 tabular-nums', tone(b.returnPct))}>{pct(b.returnPct)}</td>
                      <td className={clsx('text-right pl-3 tabular-nums', tone(diff))}>
                        {diff == null ? '—' : `${diff > 0 ? '領先' : diff < 0 ? '落後' : '持平'} ${Math.abs(diff * 100).toFixed(2)} 個百分點`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <p className="mt-4 text-xs text-slate-500 leading-relaxed">
        年化報酬率用每筆買進、賣出、配息的實際日期計算（XIRR），期末以目前持股淨值（已扣預估賣出費用）計。
        配息以除息日計入，未扣配息扣繳與二代健保；股票股利未計。紀錄之前就有的持股不在計算內，數字僅供參考。
        加權指數是價格指數、不含配息，對比時對它不利（你會看起來較佔便宜）；期間不足 {MIN_XIRR_DAYS} 天不顯示年化。
      </p>
    </div>
  );
}
