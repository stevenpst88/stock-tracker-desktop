import { useState } from 'react';
import { usePortfolio } from '../../hooks/usePortfolio';
import CurrencyDisplay, { formatTWD } from '../../components/CurrencyDisplay';
import type { HoldingSummary } from '../../../shared/types';
import clsx from 'clsx';

type SortField = 'stockCode' | 'totalShares' | 'avgCostPerShare' | 'currentPrice' | 'totalCost' | 'currentValue' | 'unrealizedPnl' | 'unrealizedPnlPct' | 'dayChangePct';

export default function Holdings() {
  const { data, loading, error, forceRefresh } = usePortfolio();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>('currentValue');
  const [sortAsc, setSortAsc] = useState(false);

  if (loading) return <Shell><p className="text-fg-2 text-sm">載入中...</p></Shell>;
  if (error)   return <Shell><p className="text-bad text-sm">{error}</p></Shell>;

  const rawHoldings = data?.holdings ?? [];

  function toggleSort(field: SortField) {
    if (sortField === field) setSortAsc(v => !v);
    else { setSortField(field); setSortAsc(false); }
  }

  const holdings = [...rawHoldings].sort((a, b) => {
    const av = a[sortField], bv = b[sortField];
    const cmp = typeof av === 'string'
      ? (av as string).localeCompare(bv as string)
      : (av as number) - (bv as number);
    return sortAsc ? cmp : -cmp;
  });
  const updatedTime = data?.pricesLastUpdated
    ? new Date(data.pricesLastUpdated).toLocaleTimeString('zh-TW')
    : '—';

  return (
    <Shell>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h1 className="text-xl font-bold text-fg">持倉明細</h1>
        <div className="flex items-center gap-3">
          <span className="text-xs text-fg-3">股價更新：{updatedTime}</span>
          <button
            onClick={forceRefresh}
            className="text-xs px-3 py-1.5 rounded-lg bg-glass-hover hover:bg-glass-active text-fg-2 transition-colors"
          >
            重新整理
          </button>
        </div>
      </div>

      {holdings.length === 0 ? (
        <div className="text-center py-16 text-fg-3">
          <div className="text-4xl mb-3">◈</div>
          <p className="text-sm">目前無持倉，請先新增交易紀錄</p>
        </div>
      ) : (
        <div className="glass rounded-2xl overflow-hidden">
          {/* 手機：卡片 */}
          <div className="desk:hidden divide-y divide-line">
            {holdings.map(h => <HoldingCard key={h.stockCode} h={h} />)}
          </div>
          {/* 平板／電腦：表格 */}
          <div className="hidden desk:block overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-fg-3 border-b border-line bg-glass">
                {([
                  ['股票',     'stockCode',       'left'],
                  ['持股數',   'totalShares',     'right'],
                  ['均成本',   'avgCostPerShare',  'right'],
                  ['現價',     'currentPrice',    'right'],
                  ['總成本',   'totalCost',       'right'],
                  ['現值',     'currentValue',    'right'],
                  ['未實現損益','unrealizedPnl',  'right'],
                  ['損益%',    'unrealizedPnlPct','right'],
                  ['今日漲跌', 'dayChangePct',    'right'],
                ] as [string, SortField, string][]).map(([label, field, align]) => (
                  <th
                    key={field}
                    className={clsx('px-4 py-3 cursor-pointer select-none hover:text-fg-2 transition-colors',
                      align === 'left' ? 'text-left' : 'text-right',
                      sortField === field && 'text-fg'
                    )}
                    onClick={() => toggleSort(field)}
                  >
                    {label}
                    {sortField === field && (
                      <span className="ml-0.5">{sortAsc ? '↑' : '↓'}</span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {holdings.map(h => (
                <HoldingRow
                  key={h.stockCode}
                  h={h}
                  expanded={expanded === h.stockCode}
                  onToggle={() => setExpanded(expanded === h.stockCode ? null : h.stockCode)}
                />
              ))}
            </tbody>
          </table>
          </div>

          {/* Footer totals */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 px-4 py-3 border-t border-line bg-glass text-sm">
            <div>
              <span className="text-fg-3 text-xs">總成本</span>
              <div className="font-medium">{formatTWD(data?.totalCost ?? 0)}</div>
            </div>
            <div>
              <span className="text-fg-3 text-xs">總市值</span>
              <div className="font-medium">{formatTWD(data?.totalValue ?? 0)}</div>
            </div>
            <div>
              <span className="text-fg-3 text-xs">未實現損益</span>
              <div className="font-medium">
                <CurrencyDisplay value={data?.totalUnrealizedPnl ?? 0} showSign colorize />
              </div>
            </div>
            <div>
              <span className="text-fg-3 text-xs">損益%</span>
              <div className="font-medium">
                <CurrencyDisplay value={data?.totalUnrealizedPnlPct ?? 0} showSign colorize decimals={2} />
                <span className="text-fg-3 text-xs ml-0.5">%</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </Shell>
  );
}

function HoldingCard({ h }: { h: HoldingSummary }) {
  return (
    <div className="px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="font-medium text-fg">{h.stockCode}</span>
            <span className="text-xs text-fg-3 truncate">{h.stockName}</span>
          </div>
          <div className="text-xs text-fg-3 mt-0.5">
            {h.totalShares.toLocaleString()} 股・均價 {formatTWD(h.avgCostPerShare, 2)}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-fg font-medium tabular-nums">{formatTWD(h.currentValue)}</div>
          <div className="text-xs tabular-nums">
            <CurrencyDisplay value={h.unrealizedPnl} showSign colorize />
            <span className="text-fg-3">（</span>
            <CurrencyDisplay value={h.unrealizedPnlPct} showSign colorize decimals={2} />
            <span className="text-fg-3">%）</span>
          </div>
        </div>
      </div>
      <div className="flex justify-between text-xs text-fg-3 mt-1.5">
        <span>現價 <span className="text-fg-2 tabular-nums">{formatTWD(h.currentPrice, 2)}</span></span>
        <span>成本 <span className="text-fg-2 tabular-nums">{formatTWD(h.totalCost)}</span></span>
        <span>今日 <CurrencyDisplay value={h.dayChangePct} showSign colorize decimals={2} />%</span>
      </div>
    </div>
  );
}

function HoldingRow({ h, expanded, onToggle }: { h: HoldingSummary; expanded: boolean; onToggle: () => void }) {
  const marketBadge: Record<string, string> = {
    TWSE: 'bg-accent-soft text-accent-text',
    OTC:  'bg-ok/22 text-ok',
    ETF:  'bg-warn/22 text-warn',
  };

  return (
    <>
      <tr
        className="border-b border-line hover:bg-glass-hover cursor-pointer transition-colors"
        onClick={onToggle}
      >
        <td className="px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="text-xs">{expanded ? '▼' : '▶'}</span>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-fg">{h.stockCode}</span>
                <span className={clsx('text-xs px-1.5 py-0.5 rounded font-medium', marketBadge[h.market] ?? 'bg-glass-hover text-fg-2')}>
                  {h.market}
                </span>
              </div>
              <div className="text-xs text-fg-3">{h.stockName}</div>
            </div>
          </div>
        </td>
        <td className="px-4 py-3 text-right text-fg">{h.totalShares.toLocaleString()}</td>
        <td className="px-4 py-3 text-right text-fg-2">{formatTWD(h.avgCostPerShare, 2)}</td>
        <td className="px-4 py-3 text-right text-fg font-medium">{formatTWD(h.currentPrice, 2)}</td>
        <td className="px-4 py-3 text-right text-fg-2">{formatTWD(h.totalCost)}</td>
        <td className="px-4 py-3 text-right text-fg">{formatTWD(h.currentValue)}</td>
        <td className="px-4 py-3 text-right">
          <CurrencyDisplay value={h.unrealizedPnl} showSign colorize />
        </td>
        <td className="px-4 py-3 text-right">
          <CurrencyDisplay value={h.unrealizedPnlPct} showSign colorize decimals={2} />
          <span className="text-fg-3 text-xs">%</span>
        </td>
        <td className="px-4 py-3 text-right">
          <CurrencyDisplay value={h.dayChangePct} showSign colorize decimals={2} />
          <span className="text-fg-3 text-xs">%</span>
        </td>
      </tr>

      {expanded && (
        <tr className="bg-glass border-b border-line">
          <td colSpan={9} className="px-8 py-3">
            <div className="text-xs text-fg-3 mb-2 font-medium uppercase tracking-wider">FIFO 批次明細</div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-fg-3 border-b border-line">
                  {['買入日期', '原始股數', '剩餘股數', '成本/股', '總成本', '未實現損益'].map(h => (
                    <th key={h} className="py-1.5 pr-4 text-right first:text-left">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {h.lots.map(lot => {
                  const lotValue = lot.remainingShares * h.currentPrice;
                  const lotCost = lot.remainingShares * lot.costPerShare;
                  const pnl = lotValue - lotCost;
                  return (
                    <tr key={lot.id} className="border-b border-line">
                      <td className="py-1.5 pr-4 text-fg-2">{lot.purchaseDate}</td>
                      <td className="py-1.5 pr-4 text-right text-fg-2">{lot.originalShares.toLocaleString()}</td>
                      <td className="py-1.5 pr-4 text-right text-fg">{lot.remainingShares.toLocaleString()}</td>
                      <td className="py-1.5 pr-4 text-right text-fg-2">{formatTWD(lot.costPerShare, 4)}</td>
                      <td className="py-1.5 pr-4 text-right text-fg-2">{formatTWD(lotCost)}</td>
                      <td className="py-1.5 pr-4 text-right">
                        <CurrencyDisplay value={pnl} showSign colorize />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="p-4 desk:p-6">{children}</div>;
}
