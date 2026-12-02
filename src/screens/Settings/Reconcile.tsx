// 設定頁「券商 CSV 對帳」：選檔 → 預覽差異與修正建議 → 勾選 → 套用（先自動備份）。
import { useRef, useState } from 'react';
import clsx from 'clsx';
import { api } from '../../api';
import { parseBrokerCsv } from '../../../shared/brokerCsv';
import type { BrokerCsv } from '../../../shared/brokerCsv';
import type { ReconcileAction, ReconcilePlan } from '../../../server/services/reconcile.ts';

const btnClass =
  'text-sm px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors disabled:opacity-50';

const KIND_LABEL: Record<ReconcileAction['kind'], string> = {
  updateBuy: '修正',
  moveBuy: '移到正確股票',
  addBuy: '新增買入',
  deleteDividend: '刪除配息',
};
const KIND_STYLE: Record<ReconcileAction['kind'], string> = {
  updateBuy: 'bg-blue-900/50 text-blue-300',
  moveBuy: 'bg-purple-900/50 text-purple-300',
  addBuy: 'bg-emerald-900/50 text-emerald-300',
  deleteDividend: 'bg-amber-900/50 text-amber-300',
};

/** 券商匯出的 CSV 常見 UTF-8 或 Big5；先試 UTF-8（嚴格），失敗改 Big5 */
async function readCsvFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('big5').decode(buf);
  }
}

const fmt = (n: number) => n.toLocaleString('zh-TW', { maximumFractionDigits: 2 });

export default function ReconcileSection({ Section }: { Section: React.ComponentType<{ title: string; desc?: React.ReactNode; children: React.ReactNode }> }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [csv, setCsv] = useState<BrokerCsv | null>(null);
  const [fileName, setFileName] = useState('');
  const [plan, setPlan] = useState<ReconcilePlan | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ applied: number; backupPath?: string } | null>(null);

  async function load(parsed: BrokerCsv) {
    const p = await api.reconcile.preview(parsed);
    setPlan(p);
    setChecked(new Set(p.actions.filter(a => a.defaultChecked).map(a => a.id)));
  }

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setResult(null);
    setPlan(null);
    setBusy(true);
    try {
      const parsed = parseBrokerCsv(await readCsvFile(file));
      setCsv(parsed);
      setFileName(file.name);
      await load(parsed);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!csv || checked.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.reconcile.apply(csv, [...checked]);
      setResult({ applied: r.applied, backupPath: r.backupPath });
      await load(csv); // 套用後重新對一次，確認剩下什麼
    } catch (err) {
      setError(`套用失敗（資料未變動）：${String(err).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '')}`);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) =>
    setChecked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const allClean = plan && plan.actions.length === 0 && plan.stocks.every(s => s.ok) && plan.notes.length === 0 && plan.unresolved.length === 0;

  return (
    <Section
      title="券商 CSV 對帳"
      desc={
        <>
          上傳券商 App 匯出的「證券未實現」CSV，和 app 的持股比對。<b>逐批明細</b>（有成交日期、委託書號）可以一項一項修正日期、單價、手續費、
          漏記或記錯檔的買入；<b>彙總</b>只能核對股數與總成本。每一項都先預覽、由你勾選，套用前會自動備份。
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={onPick} />
        <button className={btnClass} onClick={() => fileRef.current?.click()} disabled={busy}>
          {busy && !plan ? '讀取中...' : '選擇券商 CSV…'}
        </button>
        {fileName && <span className="text-xs text-slate-400">{fileName}（{csv?.kind === 'lots' ? '逐批明細' : '彙總'}）</span>}
      </div>

      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}

      {result && (
        <div className="mt-3 text-sm rounded-lg border border-slate-700 bg-slate-800/40 p-3 space-y-1">
          <p className="text-slate-200">已套用 {result.applied} 項修正，FIFO 成本與已實現損益已重算。下方是修正後再對一次的結果。</p>
          {result.backupPath && (
            <p className="text-xs text-slate-400">
              套用前備份：
              {result.backupPath.startsWith('/api/')
                ? <a className="text-blue-400 underline" href={result.backupPath}>下載備份（JSON）</a>
                : <span className="font-mono break-all text-slate-300">{result.backupPath}</span>}
            </p>
          )}
        </div>
      )}

      {plan && (
        <div className="mt-4 space-y-5">
          {allClean && <p className="text-sm text-slate-200">✓ 股數與成本都和券商一致，沒有需要修正的地方。</p>}

          {/* 每檔彙整 */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs whitespace-nowrap">
              <thead className="text-slate-500">
                <tr><th className="text-left py-1 pr-3">股票</th><th className="text-right px-3">券商股數</th><th className="text-right px-3">app 股數</th><th className="text-right px-3">券商成本</th><th className="text-right px-3">app 成本</th><th className="text-center px-3">結果</th></tr>
              </thead>
              <tbody>
                {plan.stocks.map((s, i) => (
                  <tr key={`${s.stockCode ?? s.name}-${i}`} className="border-t border-slate-800">
                    <td className="py-1.5 pr-3 text-slate-200">{s.name}{s.stockCode && <span className="text-slate-500 ml-1">{s.stockCode}</span>}</td>
                    <td className="text-right px-3 tabular-nums">{fmt(s.brokerShares)}</td>
                    <td className={clsx('text-right px-3 tabular-nums', s.appShares !== s.brokerShares && 'text-amber-300')}>{fmt(s.appShares)}</td>
                    <td className="text-right px-3 tabular-nums">{fmt(s.brokerCost)}</td>
                    <td className="text-right px-3 tabular-nums">{fmt(s.appCost)}</td>
                    <td className="text-center px-3">{s.ok ? <span className="text-slate-300">✓</span> : <span className="text-amber-300">有差異</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* 修正建議 */}
          {plan.actions.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-medium text-slate-200">修正建議（{plan.actions.length} 項）</h3>
                <div className="flex gap-3 text-xs">
                  <button className="text-blue-400" onClick={() => setChecked(new Set(plan.actions.map(a => a.id)))}>全選</button>
                  <button className="text-slate-400" onClick={() => setChecked(new Set())}>全不選</button>
                </div>
              </div>
              {plan.actions.map(a => (
                <label key={a.id} className={clsx('flex gap-3 rounded-lg border p-3 cursor-pointer', checked.has(a.id) ? 'border-slate-600 bg-slate-800/40' : 'border-slate-800')}>
                  <input type="checkbox" className="mt-1 shrink-0" checked={checked.has(a.id)} onChange={() => toggle(a.id)} />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm text-slate-100">
                      <span className={clsx('text-[11px] px-1.5 py-0.5 rounded', KIND_STYLE[a.kind])}>{KIND_LABEL[a.kind]}</span>
                      {a.title}
                    </div>
                    {a.details.map((d, i) => <p key={i} className="text-xs text-slate-400">・{d}</p>)}
                  </div>
                </label>
              ))}
              <div className="flex items-center gap-3 pt-1">
                <button
                  className="text-sm px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white transition-colors disabled:opacity-50"
                  disabled={busy || checked.size === 0}
                  onClick={apply}
                >
                  {busy ? '套用中...' : `套用勾選的 ${checked.size} 項（先自動備份）`}
                </button>
                <span className="text-xs text-slate-500">修正買入日期會影響配息的當天持股；刪除的配息請到「交易紀錄 → 🌾 記錄配息」重新同步。</span>
              </div>
            </div>
          )}

          {/* 不會自動處理、請自行確認 */}
          {(plan.notes.length > 0 || plan.unresolved.length > 0 || plan.skipped.length > 0) && (
            <div className="space-y-1 text-xs">
              <h3 className="text-sm font-medium text-slate-200">請自行確認（不會自動修改）</h3>
              {plan.unresolved.length > 0 && (
                <p className="text-amber-300">找不到對應股票：{plan.unresolved.join('、')}（請先在交易紀錄新增這檔股票，名稱要與券商一致）</p>
              )}
              {plan.notes.map((n, i) => <p key={i} className="text-slate-400">・{n}</p>)}
              {plan.skipped.map((n, i) => <p key={`s${i}`} className="text-slate-500">・{n}</p>)}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
