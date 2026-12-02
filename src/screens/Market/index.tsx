import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import {
  Bar, CartesianGrid, ComposedChart, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import MarketStrip from '../../components/MarketStrip';
import { useUpDown } from '../../theme/UpDownColors';
import { api } from '../../api';
import {
  MARKET_RANGES, MARKET_RANGE_LABELS, MARKET_TICKERS, alignCloses, marketInfo, normalizeOverlay, rangeStart, sma,
} from '../../../shared/market';
import type { MarketBar, MarketKey, MarketRange } from '../../../shared/market';

const MA_LINES = [
  { n: 5, key: 'ma5', color: '#f59e0b' },
  { n: 20, key: 'ma20', color: '#a855f7' },
  { n: 60, key: 'ma60', color: '#06b6d4' },
] as const;

const tick = { fill: '#94a3b8', fontSize: 11 };

function fmtValue(n: number, decimals: number): string {
  return n.toLocaleString('zh-TW', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** 成交量刻度：依大小用「億」或「萬」 */
function fmtVolume(v: number): string {
  const n = Number(v);
  if (n >= 1e8) return `${(n / 1e8).toFixed(n >= 1e9 ? 0 : 1)}億`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(0)}萬`;
  return String(n);
}

/**
 * 不畫浮動提示框（手機上會蓋住線條）：只把游標／手指目前指到的那一列回報出來，
 * 由圖上方固定的資訊列顯示；沒指到時資訊列顯示最新一天。
 */
function ActiveReporter<T>({ active, payload, onActive }: {
  active?: boolean; payload?: { payload: T }[]; onActive: (row: T | null) => void;
}) {
  const row = active && payload?.length ? payload[0].payload : null;
  useEffect(() => { onActive(row); }, [row, onActive]);
  return null;
}

/** 圖上方的固定資訊列容器 */
function Readout({ date, live, children }: { date: string; live: boolean; children: React.ReactNode }) {
  return (
    <div className="mb-2 rounded-lg bg-slate-800/50 px-3 py-2 text-xs min-h-[4.25rem]">
      <div className="text-slate-400 mb-1">
        <span className="text-slate-100">{date}</span>
        {!live && <span className="ml-2 text-slate-500">最新（移到圖上看當天）</span>}
      </div>
      {children}
    </div>
  );
}

/** 依 key＋區間抓日 K；同一頁面內快取，切換勾選不重抓 */
function useBars(keys: MarketKey[], range: MarketRange) {
  const [data, setData] = useState<Partial<Record<MarketKey, MarketBar[]>>>({});
  const [errors, setErrors] = useState<Partial<Record<MarketKey, string>>>({});
  const [loading, setLoading] = useState(false);
  const want = keys.join(',');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all(keys.map(async k => {
      try {
        return [k, await api.market.history(k, range), null] as const;
      } catch (e) {
        return [k, [] as MarketBar[], (e as Error).message] as const;
      }
    })).then(results => {
      if (!alive) return;
      const d: Partial<Record<MarketKey, MarketBar[]>> = {};
      const err: Partial<Record<MarketKey, string>> = {};
      for (const [k, bars, e] of results) {
        d[k] = bars;
        if (e) err[k] = e;
      }
      setData(d);
      setErrors(err);
      setLoading(false);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, range]);

  return { data, errors, loading };
}

function RangePicker({ value, onChange }: { value: MarketRange; onChange: (r: MarketRange) => void }) {
  return (
    <div className="flex gap-1">
      {MARKET_RANGES.map(r => (
        <button
          key={r}
          onClick={() => onChange(r)}
          className={clsx('text-xs px-2.5 py-1 rounded-md transition-colors',
            value === r ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-400 hover:bg-slate-700')}
        >
          {MARKET_RANGE_LABELS[r]}
        </button>
      ))}
    </div>
  );
}

function Card({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="bg-slate-900 rounded-xl border border-slate-800 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h2 className="text-base font-semibold text-slate-100">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

// ── 疊加比較圖：各序列換成區間漲跌 %，疊在同一張圖 ─────────────
function OverlayChart() {
  const [range, setRange] = useState<MarketRange>('3mo');
  const [selected, setSelected] = useState<MarketKey[]>(['taiex', 'nasdaq', 'usdTwd', 'wti']);
  const { data, errors, loading } = useBars(MARKET_TICKERS.map(t => t.key), range);

  const { rows, rawByDate } = useMemo(() => {
    const from = rangeStart(range).toISOString().slice(0, 10);
    const series: Partial<Record<MarketKey, { date: string; close: number }[]>> = {};
    for (const k of selected) series[k] = (data[k] ?? []).filter(b => b.date >= from);
    // 實際數字（匯率金額、油價、指數點數），給滑鼠提示用
    const raw = new Map(alignCloses(series).map(r => [r.date, r]));
    return { rows: normalizeOverlay(series), rawByDate: raw };
  }, [data, selected, range]);

  const [hover, setHover] = useState<OverlayRow | null>(null);
  const shown = hover ?? rows[rows.length - 1];

  const toggle = (k: MarketKey) =>
    setSelected(s => (s.includes(k) ? s.filter(x => x !== k) : [...s, k]));

  return (
    <Card title="疊加比較（區間漲跌 %）" right={<RangePicker value={range} onChange={setRange} />}>
      <div className="flex flex-wrap gap-2 mb-3">
        {MARKET_TICKERS.map(t => (
          <button
            key={t.key}
            onClick={() => toggle(t.key)}
            className={clsx('flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border transition-colors',
              selected.includes(t.key) ? 'border-slate-500 text-slate-100' : 'border-slate-800 text-slate-500')}
          >
            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: selected.includes(t.key) ? t.color : '#334155' }} />
            {t.label}
            {errors[t.key] && <span className="text-red-400">（抓取失敗）</span>}
          </button>
        ))}
      </div>
      {shown && selected.length > 0 && (
        <Readout date={shown.date} live={hover != null}>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1">
            {selected.map(k => {
              const info = marketInfo(k);
              const pct = shown[k];
              const actual = rawByDate.get(shown.date)?.[k];
              return (
                <div key={k} className="min-w-0">
                  <div className="flex items-center gap-1 text-slate-400">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: info.color }} />{info.label}
                  </div>
                  <div className="text-slate-100 tabular-nums">
                    {typeof pct === 'number' ? `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%` : '—'}
                    {actual != null && <span className="text-slate-500">　{fmtValue(actual, info.decimals)} {info.unit}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </Readout>
      )}
      <div className="h-80">
        {loading && rows.length === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">載入中...</div>
        ) : selected.length === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">請至少勾選一條走勢</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="#1e293b" />
              <XAxis dataKey="date" tick={tick} minTickGap={40} tickFormatter={d => d.slice(5)} />
              <YAxis tick={tick} tickFormatter={v => `${v}%`} width={52} domain={['auto', 'auto']} />
              <ReferenceLine y={0} stroke="#475569" strokeDasharray="4 4" />
              <Tooltip content={<ActiveReporter<OverlayRow> onActive={setHover} />} />
              <Legend formatter={name => marketInfo(name as MarketKey).label} wrapperStyle={{ fontSize: 12 }} />
              {selected.map(k => (
                <Line key={k} type="monotone" dataKey={k} stroke={marketInfo(k).color} dot={false} strokeWidth={1.8} connectNulls isAnimationActive={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
      <p className="text-[11px] text-slate-600 mt-2">
        每條線以區間第一個交易日為 0%；台股、美股、原油假日不同，休市日沿用前一日收盤。
      </p>
    </Card>
  );
}

// ── 美元／台幣匯率走勢：Y 軸就是匯率金額 ─────────────────
function UsdTwdChart() {
  const [range, setRange] = useState<MarketRange>('3mo');
  const { data, errors, loading } = useBars(['usdTwd'], range);
  const info = marketInfo('usdTwd');

  const rows = useMemo(() => {
    const from = rangeStart(range).toISOString().slice(0, 10);
    return (data.usdTwd ?? []).filter(b => b.date >= from).map(b => ({ date: b.date, rate: b.close }));
  }, [data, range]);

  const stats = useMemo(() => {
    if (rows.length === 0) return null;
    const rates = rows.map(r => r.rate);
    const first = rates[0];
    const last = rates[rates.length - 1];
    return { first, last, high: Math.max(...rates), low: Math.min(...rates), change: last - first, pct: (last / first - 1) * 100 };
  }, [rows]);

  const f = (n: number) => fmtValue(n, info.decimals);
  const [hover, setHover] = useState<{ date: string; rate: number } | null>(null);
  const shown = hover ?? rows[rows.length - 1];

  return (
    <Card title="美元／台幣匯率（1 美元兌台幣）" right={<RangePicker value={range} onChange={setRange} />}>
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3 text-sm">
          <div><div className="text-xs text-slate-500">最新</div><div className="text-slate-100 tabular-nums">{f(stats.last)}</div></div>
          <div>
            <div className="text-xs text-slate-500">區間變化</div>
            <div className={clsx('tabular-nums', stats.change > 0 ? 'text-up' : stats.change < 0 ? 'text-down' : 'text-slate-300')}>
              {stats.change > 0 ? '+' : ''}{f(stats.change)}（{stats.pct > 0 ? '+' : ''}{stats.pct.toFixed(2)}%）
            </div>
          </div>
          <div><div className="text-xs text-slate-500">區間最高</div><div className="text-slate-100 tabular-nums">{f(stats.high)}</div></div>
          <div><div className="text-xs text-slate-500">區間最低</div><div className="text-slate-100 tabular-nums">{f(stats.low)}</div></div>
        </div>
      )}
      {shown && (
        <Readout date={shown.date} live={hover != null}>
          <div className="text-slate-100 tabular-nums text-sm">1 美元 = {f(shown.rate)} 台幣</div>
        </Readout>
      )}
      <div className="h-64">
        {errors.usdTwd ? (
          <div className="h-full flex items-center justify-center text-sm text-red-400">抓取失敗：{errors.usdTwd}</div>
        ) : loading && rows.length === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">載入中...</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="#1e293b" />
              <XAxis dataKey="date" tick={tick} minTickGap={40} tickFormatter={d => d.slice(5)} />
              <YAxis tick={tick} width={56} domain={['auto', 'auto']} tickFormatter={v => Number(v).toFixed(2)} />
              {stats && <ReferenceLine y={stats.first} stroke="#475569" strokeDasharray="4 4" />}
              <Tooltip content={<ActiveReporter<{ date: string; rate: number }> onActive={setHover} />} />
              <Line type="monotone" dataKey="rate" stroke={info.color} dot={false} strokeWidth={1.8} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
      <p className="text-[11px] text-slate-600 mt-2">虛線為區間第一天的匯率；數字越大代表台幣越弱（1 美元換得越多台幣）。</p>
    </Card>
  );
}

// ── K 線圖：K 棒＋MA5/20/60＋成交量 ──────────────────────
type OverlayRow = ReturnType<typeof normalizeOverlay>[number];

interface CandleRow extends MarketBar {
  range: [number, number];
  up: boolean;
  ma5: number | null;
  ma20: number | null;
  ma60: number | null;
}

/** recharts 的 Bar 以 [low, high] 畫出高度，再依開收換算 K 棒實體位置 */
function CandleShape(props: { x?: number; y?: number; width?: number; height?: number; payload?: CandleRow }) {
  const { x = 0, y = 0, width = 0, height = 0, payload } = props;
  if (!payload) return null;
  const { open, close, high, low, up } = payload;
  const span = high - low || 1;
  const px = (v: number) => y + ((high - v) / span) * height;
  const updown = useUpDown();
  const color = up ? updown.up : updown.down;
  const bodyTop = px(Math.max(open, close));
  const bodyH = Math.max(1, px(Math.min(open, close)) - bodyTop);
  const cx = x + width / 2;
  const bw = Math.max(1, width * 0.7);
  return (
    <g>
      <line x1={cx} x2={cx} y1={y} y2={y + height} stroke={color} strokeWidth={1} />
      <rect x={cx - bw / 2} y={bodyTop} width={bw} height={bodyH} fill={color} />
    </g>
  );
}

function CandleReadout({ r, live }: { r: CandleRow; live: boolean }) {
  const f = (n: number | null) => (n == null ? '—' : n.toLocaleString('zh-TW', { maximumFractionDigits: 2 }));
  const chg = r.open > 0 ? ((r.close - r.open) / r.open) * 100 : 0;
  return (
    <Readout date={r.date} live={live}>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1 text-slate-300 tabular-nums">
        <div>開 {f(r.open)}</div>
        <div>高 {f(r.high)}</div>
        <div>低 {f(r.low)}</div>
        <div>收 <span className={r.up ? 'text-up' : 'text-down'}>{f(r.close)}（{chg > 0 ? '+' : ''}{chg.toFixed(2)}%）</span></div>
        {MA_LINES.map(m => (
          <div key={m.key} style={{ color: m.color }}>MA{m.n} {f(r[m.key])}</div>
        ))}
        <div className="text-slate-400">量 {r.volume > 0 ? r.volume.toLocaleString('zh-TW') : '—'}</div>
      </div>
    </Readout>
  );
}

function CandleChart() {
  const updown = useUpDown();
  const [range, setRange] = useState<MarketRange>('3mo');
  const [key, setKey] = useState<MarketKey>('taiex');
  const { data, errors, loading } = useBars([key], range);

  const rows = useMemo<CandleRow[]>(() => {
    const bars = data[key] ?? [];
    const closes = bars.map(b => b.close);
    const mas = Object.fromEntries(MA_LINES.map(m => [m.key, sma(closes, m.n)])) as Record<string, (number | null)[]>;
    const from = rangeStart(range).toISOString().slice(0, 10);
    return bars
      .map((b, i) => ({
        ...b,
        range: [b.low, b.high] as [number, number],
        up: b.close >= b.open,
        ma5: mas.ma5[i], ma20: mas.ma20[i], ma60: mas.ma60[i],
      }))
      .filter(r => r.date >= from);
  }, [data, key, range]);

  const hasVolume = rows.some(r => r.volume > 0);
  const [hover, setHover] = useState<CandleRow | null>(null);
  const shown = hover ?? rows[rows.length - 1];

  return (
    <Card
      title="K 線（均線 MA5／20／60）"
      right={
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-1">
            {MARKET_TICKERS.filter(t => t.candles).map(t => (
              <button
                key={t.key}
                onClick={() => setKey(t.key)}
                className={clsx('text-xs px-2.5 py-1 rounded-md transition-colors',
                  key === t.key ? 'bg-slate-200 text-slate-900' : 'bg-slate-800 text-slate-400 hover:bg-slate-700')}
              >
                {t.label}
              </button>
            ))}
          </div>
          <RangePicker value={range} onChange={setRange} />
        </div>
      }
    >
      {errors[key] ? (
        <div className="h-80 flex items-center justify-center text-sm text-red-400">抓取失敗：{errors[key]}</div>
      ) : loading && rows.length === 0 ? (
        <div className="h-80 flex items-center justify-center text-sm text-slate-500">載入中...</div>
      ) : (
        <>
          {shown && <CandleReadout r={shown} live={hover != null} />}
          <div className="h-80">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} syncId="candles" margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#1e293b" />
                <XAxis dataKey="date" tick={tick} minTickGap={40} tickFormatter={d => d.slice(5)} />
                <YAxis tick={tick} width={64} domain={['auto', 'auto']} tickFormatter={v => Number(v).toLocaleString('zh-TW', { maximumFractionDigits: 0 })} />
                <Tooltip content={<ActiveReporter<CandleRow> onActive={setHover} />} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="range" name="K 棒" shape={<CandleShape />} isAnimationActive={false} legendType="none" />
                {MA_LINES.map(m => (
                  <Line key={m.key} dataKey={m.key} name={`MA${m.n}`} stroke={m.color} dot={false} strokeWidth={1.4} connectNulls isAnimationActive={false} />
                ))}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="h-24 mt-1">
            {hasVolume ? (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={rows} syncId="candles" margin={{ top: 0, right: 10, left: 0, bottom: 0 }}>
                  <XAxis dataKey="date" hide />
                  <YAxis tick={tick} width={64} tickFormatter={fmtVolume} />
                  <Tooltip content={() => null} />
                  <Bar dataKey="volume" name="成交量" isAnimationActive={false} shape={(p: { x?: number; y?: number; width?: number; height?: number; payload?: CandleRow }) => (
                    <rect x={p.x} y={p.y} width={p.width} height={p.height} fill={p.payload?.up ? updown.up : updown.down} fillOpacity={0.4} />
                  )} />
                </ComposedChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-600">此期間沒有成交量資料</div>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

export default function Market() {
  return (
    <div className="p-4 md:p-6 space-y-6 max-w-6xl">
      <h1 className="text-xl font-bold text-slate-100">行情</h1>
      <MarketStrip />
      <OverlayChart />
      <UsdTwdChart />
      <CandleChart />
    </div>
  );
}
