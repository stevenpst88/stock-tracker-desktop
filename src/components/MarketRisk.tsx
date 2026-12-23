import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { api } from '../api';
import { sanitizeMarketAnalysis, sectorExposure } from '../../shared/risk';
import type { MarketAnalysis, RiskBoard, RiskCommentary, RiskItem, RiskLevel, SectorMap } from '../../shared/risk';
import type { HoldingSummary } from '../../shared/types';
import Modal from './Modal';

const REFRESH_MS = 10 * 60_000;

const DOT: Record<RiskLevel, string> = {
  red: 'bg-bad shadow-[0_0_8px_var(--bad)]',
  yellow: 'bg-warn shadow-[0_0_8px_var(--warn)]',
  green: 'bg-ok',
  info: 'bg-fg-3/50',
  unknown: 'border border-fg-3',
};
const BORDER: Record<RiskLevel, string> = {
  red: 'border-bad/60', yellow: 'border-warn/60', green: 'border-line', info: 'border-line', unknown: 'border-line',
};
const LEVEL_LABEL: Record<RiskLevel, string> = { red: '警示', yellow: '留意', green: '未達門檻', info: '僅供參考', unknown: '無資料' };

function Dot({ level }: { level: RiskLevel }) {
  return <span role="img" aria-label={LEVEL_LABEL[level]} className={clsx('inline-block w-2.5 h-2.5 rounded-full shrink-0', DOT[level])} />;
}

const valueColor = (i: RiskItem) => (i.direction === 'up' ? 'text-up' : i.direction === 'down' ? 'text-down' : 'text-fg');

/** 市場風險燈號卡＋持股曝險；點任一指標看依即時數值產生的解說 */
export default function MarketRisk({ holdings }: { holdings: HoldingSummary[] }) {
  const [board, setBoard] = useState<RiskBoard | null>(null);
  const [sectors, setSectors] = useState<SectorMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<RiskItem | null>(null);
  const [commentary, setCommentary] = useState<RiskCommentary | null>(null);
  const codes = holdings.map(h => h.stockCode).join(',');

  useEffect(() => {
    let alive = true;
    const load = () => {
      api.risk.board()
        .then(b => { if (alive) { setBoard(b); setError(null); } })
        .catch((e: Error) => { if (alive) setError(e.message); });
      api.risk.commentary().then(c => { if (alive) setCommentary(c); }).catch(() => {});
    };
    load();
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(); }, REFRESH_MS);
    return () => { alive = false; clearInterval(id); };
  }, []);

  useEffect(() => {
    let alive = true;
    api.risk.sectors().then(s => { if (alive) setSectors(s); }).catch(() => { if (alive) setSectors({}); });
    return () => { alive = false; };
  }, [codes]);

  const exposure = sectors ? sectorExposure(holdings, sectors) : [];
  const techPct = exposure.filter(e => e.key === 'semi' || e.key === 'electronics').reduce((s, e) => s + e.pct, 0);
  const hasEtf = exposure.some(e => e.key === 'etf');
  const techAlert = board?.groups.some(g => (g.key === 'rates' || g.key === 'us') && (g.level === 'red' || g.level === 'yellow'));
  const worst: RiskLevel = board?.groups.some(g => g.level === 'red') ? 'red' : 'yellow';

  return (
    <section className="space-y-4 mb-6">
      <div className="glass rounded-2xl p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-3">
          <h2 className="text-sm font-semibold text-fg">市場風險</h2>
          {board && (
            <span className={clsx('text-xs rounded-full px-2.5 py-0.5 border', board.alertCount === 0 ? 'border-line text-fg-2' : worst === 'red' ? 'border-bad/60 bg-bad/15 text-bad' : 'border-warn/60 bg-warn/15 text-warn')}>
              {board.alertCount > 0 ? `${board.alertCount} 個面向需留意` : board.failed.length > 0 ? '資料不完整' : '目前未達警示門檻'}
            </span>
          )}
          <span className="text-[11px] text-fg-3 desk:ml-auto">點指標看解說</span>
        </div>

        {error && <p className="text-xs text-bad mb-2">風險資料更新失敗：{error}</p>}
        {!board && !error && <p className="text-sm text-fg-3">載入中...</p>}

        {board && (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {board.groups.map(g => (
              <div key={g.key} className={clsx('rounded-xl border bg-glass p-3 min-w-0', BORDER[g.level])}>
                <div className="flex items-center gap-2 text-sm font-medium text-fg"><Dot level={g.level} />{g.label}</div>
                <div className="text-xs text-fg-3 mt-0.5 mb-1 leading-snug">{g.summary}</div>
                {g.items.map(i => (
                  <button
                    key={i.key}
                    onClick={() => setSelected(i)}
                    className="w-full min-w-0 py-2 border-t border-line text-left hover:bg-glass-hover transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <Dot level={i.level} />
                      <span className="text-sm text-fg">{i.label}</span>
                    </span>
                    <span className="mt-0.5 block text-right tabular-nums">
                      <span className={clsx('text-sm font-semibold', valueColor(i))}>{i.value}</span>
                      <span className="ml-2 text-[11px] text-fg-3">{i.sub}</span>
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
        {commentary && <Commentary c={commentary} />}
        <p className="text-[11px] text-fg-3 mt-2">
          資料來源 Yahoo Finance 與證交所，可能延遲；門檻為固定值、未經回測。僅為風險提示，非投資建議。
        </p>
      </div>

      {exposure.length > 0 && (
        <div className="glass rounded-2xl p-4">
          <h2 className="text-sm font-semibold text-fg mb-3">你的持股曝險</h2>
          <div className="flex h-3 rounded-full overflow-hidden">
            {exposure.map(e => <span key={e.key} style={{ width: `${e.pct}%`, background: e.color }} />)}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
            {exposure.map(e => (
              <span key={e.key} className="flex items-center gap-1.5 text-xs text-fg-2">
                <span className="w-2.5 h-2.5 rounded-full" style={{ background: e.color }} />{e.label} {e.pct.toFixed(1)}%
              </span>
            ))}
          </div>
          <p className="text-xs text-fg-3 mt-2">
            {techAlert ? `利率或美股亮燈時，半導體與電子較敏感，目前合計占市值 ${techPct.toFixed(1)}%。` : `半導體與電子合計占市值 ${techPct.toFixed(1)}%。`}
            {hasEtf && ' ETF 未拆解成分股，實際電子曝險可能更高。'}
          </p>
        </div>
      )}

      {selected && (
        <Modal title={`${selected.label}　${selected.value}`} onClose={() => setSelected(null)}>
          <div className="space-y-4 text-sm leading-relaxed">
            <div className="flex items-start gap-2">
              <span className="mt-1.5 flex"><Dot level={selected.level} /></span>
              <p className="text-fg">{selected.explain.now}</p>
            </div>
            <Block title="這是什麼"><p>{selected.explain.what}</p></Block>
            <Block title="燈號門檻"><p>{selected.explain.rule}</p></Block>
            <Block title="對台股的可能影響"><List items={selected.explain.impact} /></Block>
            <Block title="可以檢查的事"><List items={selected.explain.checks} /></Block>
            <p className="text-xs text-fg-3">
              {selected.asOf && `資料日期 ${selected.asOf}。`}你的半導體與電子持股占市值 {techPct.toFixed(1)}%。僅為風險提示，非投資建議。
            </p>
          </div>
        </Modal>
      )}
    </section>
  );
}

const STALE_MS = 24 * 60 * 60_000;

function Commentary({ c }: { c: RiskCommentary }) {
  const at = new Date(c.generatedAt);
  const stale = Date.now() - at.getTime() > STALE_MS;
  const hasText = c.text.trim().length > 0;
  const analysis = sanitizeMarketAnalysis(c.analysis);
  if (!hasText && !analysis) return null;
  return (
    <>
      <div className="mt-3 rounded-xl border border-line bg-glass p-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1.5">
          <h3 className="text-sm font-medium text-fg">Jarvis 解讀</h3>
          <span className="text-[11px] rounded-full border border-line px-2 py-0.5 text-fg-2">AI 產生，可能有錯，以上方數字為準</span>
          {stale && <span className="text-[11px] text-warn">超過一天未更新</span>}
        </div>
        {hasText ? (
          <p className="text-sm text-fg-2 leading-relaxed whitespace-pre-line">{c.text}</p>
        ) : (
          <p className="text-sm text-fg-3 leading-relaxed">
            今日指標解讀未通過核對，暫不顯示；以下為今日已通過核對的市場＋新聞綜合分析。
          </p>
        )}
        <p className="text-[11px] text-fg-3 mt-1.5">{at.toLocaleString('zh-TW')} 產生・資料日期 {c.dataAsOf}・{c.model}</p>
      </div>
      {analysis && <MarketAnalysisBlock a={analysis} />}
    </>
  );
}

function MarketAnalysisBlock({ a }: { a: MarketAnalysis }) {
  return (
    <div className="mt-3 rounded-xl border border-line bg-glass p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1.5">
        <h3 className="text-sm font-medium text-fg">市場＋新聞綜合分析</h3>
        <span className="text-[11px] rounded-full border border-line px-2 py-0.5 text-fg-2">AI 產生，可能有錯，非投資建議</span>
      </div>
      <p className="text-sm text-fg-2 leading-relaxed whitespace-pre-line">{a.text}</p>
      {a.sources.length > 0 && (
        <>
          <h4 className="text-xs font-medium text-fg-3 mt-2 mb-1">引用的新聞</h4>
          <ul className="space-y-1">
            {a.sources.map(s => (
              <li key={s.ref} className="text-xs leading-relaxed">
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-fg-2 underline underline-offset-2 break-all hover:text-fg">
                  {s.ref}　{s.title}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><h3 className="text-xs font-semibold text-fg-3 mb-1">{title}</h3><div className="text-fg-2">{children}</div></div>;
}

function List({ items }: { items: string[] }) {
  return <ul className="list-disc pl-5 space-y-1">{items.map(t => <li key={t}>{t}</li>)}</ul>;
}
