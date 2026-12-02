import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { formatTWD } from '../../components/CurrencyDisplay';
import {
  MAX_HOLDING_COUNT, MAX_SINGLE_WEIGHT, MAX_INDUSTRY_WEIGHT, MIN_CASH_WEIGHT,
} from '../../../shared/rules';
import type { RuleItem, RulesCheckResponse } from '../../../shared/rules';
import { api } from '../../api';

// 唯讀頁面：只顯示規則狀態，不提供任何下單或買賣建議功能

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}
function limitPct(v: number): string {
  // 15% / 40% / 20% 這類整數門檻不顯示小數
  const p = v * 100;
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
}

function weightText(r: RuleItem, kind: 'max' | 'min'): string {
  if (r.na) return '—（無資料）';
  return `${pct(r.actual)}（${kind === 'max' ? '上限' : '下限'} ${limitPct(r.limit)}）`;
}

export default function Rules() {
  const [data, setData] = useState<RulesCheckResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.rules.check());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="p-4 desk:p-6 space-y-6 max-w-5xl desk:max-w-[90rem]">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-fg">規則檢查</h1>
          <p className="text-xs text-fg-2 mt-1">唯讀檢查，只顯示規則狀態，不構成買賣建議</p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="text-xs px-3 py-1.5 rounded-lg bg-glass-hover hover:bg-glass-active text-fg-2 transition-colors disabled:opacity-50"
        >
          {loading ? '載入中...' : '重新整理'}
        </button>
      </div>

      {error && <p className="text-bad text-sm">{error}</p>}
      {!data && loading && <p className="text-fg-2 text-sm">載入中...</p>}
      {data && <RulesBody data={data} />}
    </div>
  );
}

function RulesBody({ data }: { data: RulesCheckResponse }) {
  const worstPosition = data.positionRules[0];
  const worstIndustry = data.industryRules[0];
  const positionsOk = data.positionRules.every(r => r.ok);
  const industriesOk = data.industryRules.every(r => r.ok);

  return (
    <>
      {/* 提醒 */}
      <div className="space-y-2">
        {data.unclassifiedHeld.length > 0 && (
          <Notice>
            有 {data.unclassifiedHeld.length} 檔持股尚未分類（不計入規則）：
            {data.unclassifiedHeld.map(s => `${s.code} ${s.name}`).join('、')}。
            <Link to="/settings" className="underline ml-1 hover:text-warn">前往設定分類</Link>
          </Notice>
        )}
        {data.missingIndustry.length > 0 && (
          <Notice>
            有 {data.missingIndustry.length} 檔持股帳個股未填產業（歸入「未填產業」）：
            {data.missingIndustry.map(s => `${s.code} ${s.name}`).join('、')}。
            <Link to="/settings" className="underline ml-1 hover:text-warn">前往設定產業</Link>
          </Notice>
        )}
        {!data.cashConfigured && (
          <Notice>
            尚未設定持股帳現金，現金以 0 計算。
            <Link to="/settings" className="underline ml-1 hover:text-warn">前往設定</Link>
          </Notice>
        )}
        {data.costFallbackCodes.length > 0 && (
          <Notice>
            {data.costFallbackCodes.join('、')} 目前抓不到股價，市值「以成本估算」。
          </Notice>
        )}
      </div>

      {/* 四項規則摘要 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <SummaryCard
          title="持股檔數"
          ok={data.countRule.ok}
          value={`${data.countRule.actual} 檔（上限 ${MAX_HOLDING_COUNT}）`}
        />
        <SummaryCard
          title={`單一個股 ≤ ${limitPct(MAX_SINGLE_WEIGHT)}`}
          ok={positionsOk}
          value={worstPosition ? `最高 ${weightText(worstPosition, 'max')}` : '無持股帳個股'}
        />
        <SummaryCard
          title={`單一產業 ≤ ${limitPct(MAX_INDUSTRY_WEIGHT)}`}
          ok={industriesOk}
          value={worstIndustry ? `最高 ${weightText(worstIndustry, 'max')}` : '無持股帳個股'}
        />
        <SummaryCard
          title={`現金 ≥ ${limitPct(MIN_CASH_WEIGHT)}`}
          ok={data.cashRule.ok}
          value={weightText(data.cashRule, 'min')}
          failText="不足"
        />
      </div>

      {/* 分母說明 */}
      <div className="glass rounded-2xl p-4 text-xs text-fg-2 space-y-1">
        <p>占比分母 = 持股帳個股市值 + 持股帳現金</p>
        <p className="tabular-nums">
          = {formatTWD(data.holdingValue)} + {formatTWD(data.cash)} = <span className="text-fg">{formatTWD(data.denominator)}</span> 元
        </p>
        <p className="text-fg-3">
          只計入分類為「持股帳個股」且有持股的標的；市值 = 股數 × 現價（未扣預估賣出費用）。
          股價更新：{new Date(data.pricesLastUpdated).toLocaleString('zh-TW')}
        </p>
      </div>

      {/* 個股占比 */}
      <DetailTable
        title="個股占比"
        rows={data.positionRules}
        emptyText="沒有分類為「持股帳個股」的持股"
        kind="max"
      />

      {/* 產業占比 */}
      <DetailTable
        title="產業占比"
        rows={data.industryRules}
        emptyText="沒有分類為「持股帳個股」的持股"
        kind="max"
        showCodes
      />

      {/* 不計入 */}
      {data.excluded.length > 0 && (
        <div className="glass rounded-2xl p-4">
          <h2 className="text-sm font-semibold text-fg mb-2">不計入規則</h2>
          <ul className="text-xs text-fg-2 space-y-1">
            {data.excluded.map(x => (
              <li key={x.code}>{x.code} {x.name} — {x.reason}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-warn/40 bg-warn/18 px-4 py-2 text-xs text-warn">
      {children}
    </div>
  );
}

function SummaryCard({ title, ok, value, failText = '超出' }: { title: string; ok: boolean; value: string; failText?: string }) {
  return (
    <div
      className={clsx(
        'rounded-xl border p-4',
        ok ? 'glass' : 'border-bad/40 bg-bad/18',
      )}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs text-fg-2">{title}</span>
        <span className={clsx('text-xs font-medium', ok ? 'text-ok' : 'text-bad')}>
          {ok ? '符合' : failText}
        </span>
      </div>
      <div className={clsx('mt-2 text-sm font-medium tabular-nums', ok ? 'text-fg' : 'text-bad')}>
        {value}
      </div>
    </div>
  );
}

function DetailTable({ title, rows, emptyText, kind, showCodes }: {
  title: string;
  rows: RuleItem[];
  emptyText: string;
  kind: 'max' | 'min';
  showCodes?: boolean;
}) {
  return (
    <div className="glass rounded-2xl overflow-hidden">
      <h2 className="text-sm font-semibold text-fg px-4 pt-4 pb-2">{title}</h2>
      {rows.length === 0 ? (
        <p className="px-4 pb-4 text-xs text-fg-3">{emptyText}</p>
      ) : (
        <div className="overflow-x-auto">
        <table className="w-full text-sm whitespace-nowrap">
          <thead>
            <tr className="text-xs text-fg-3 border-b border-line">
              <th className="px-4 py-2 text-left">項目</th>
              <th className="px-4 py-2 text-right">市值</th>
              <th className="px-4 py-2 text-right">占比</th>
              <th className="px-4 py-2 text-right">狀態</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.label} className={clsx('border-b border-line', !r.ok && 'bg-bad/12')}>
                <td className="px-4 py-2">
                  <span className={clsx(r.flagged ? 'text-warn' : 'text-fg')}>{r.label}</span>
                  {showCodes && r.codes && (
                    <span className="ml-2 text-xs text-fg-3 font-mono">{r.codes.join(', ')}</span>
                  )}
                  {r.usedCostFallback && (
                    <span className="ml-2 text-xs text-warn">以成本估算</span>
                  )}
                </td>
                <td className="px-4 py-2 text-right tabular-nums text-fg-2">{formatTWD(r.value ?? 0)}</td>
                <td className={clsx('px-4 py-2 text-right tabular-nums', r.ok ? 'text-fg' : 'text-bad font-medium')}>
                  {weightText(r, kind)}
                </td>
                <td className={clsx('px-4 py-2 text-right text-xs', r.ok ? 'text-ok' : 'text-bad')}>
                  {r.ok ? '符合' : '超出'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </div>
  );
}
