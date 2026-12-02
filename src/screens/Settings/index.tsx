import { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import Modal from '../../components/Modal';
import { formatTWD } from '../../components/CurrencyDisplay';
import { STOCK_CATEGORIES, STOCK_CATEGORY_LABELS } from '../../../shared/types';
import type { Stock, StockCategory, DataExportResult, DataImportResult } from '../../../shared/types';
import { api, isWeb } from '../../api';
import { UPDOWN_PRESETS, isHexColor, useUpDownSettings } from '../../theme/UpDownColors';
import type { UpDown } from '../../theme/UpDownColors';
import type { FeeRecalcPreview, FeeRecalcResult } from '../../../server/services/fees.ts';
import ReconcileSection from './Reconcile';

const CASH_KEY = 'rules_holding_cash_twd';

const inputClass =
  'bg-slate-800 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-1 focus:ring-blue-500';
const btnClass =
  'text-sm px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors disabled:opacity-50';

export default function Settings() {
  return (
    <div className="p-4 md:p-6 space-y-8 max-w-5xl">
      <h1 className="text-xl font-bold text-slate-100">設定</h1>
      <UpDownSection />
      <FeeSection />
      <ReconcileSection Section={Section} />
      <DataPortabilitySection />
      <ClassificationSection />
      <CashSection />
    </div>
  );
}

function Section({ title, desc, children }: { title: string; desc?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="bg-slate-900 rounded-xl border border-slate-800 p-5">
      <h2 className="text-base font-semibold text-slate-100">{title}</h2>
      {desc && <div className="text-xs text-slate-400 mt-1 mb-4 leading-relaxed">{desc}</div>}
      {!desc && <div className="mb-4" />}
      {children}
    </section>
  );
}

function CountsTable({ counts }: { counts: Record<string, number> }) {
  const entries = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return <p className="text-xs text-slate-500">（無資料表）</p>;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-1 text-xs mt-2">
      {entries.map(([t, n]) => (
        <div key={t} className="flex justify-between gap-2 border-b border-slate-800/60 py-0.5">
          <span className="text-slate-400 font-mono">{t}</span>
          <span className="text-slate-200 tabular-nums">{formatTWD(n)}</span>
        </div>
      ))}
    </div>
  );
}

// ── 資料匯出／匯入 ─────────────────────────────────────
function DataPortabilitySection() {
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<DataExportResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<DataImportResult | null>(null);

  async function doExport() {
    setExporting(true);
    setExportResult(null);
    try {
      setExportResult(await api.data.exportAll());
    } catch (e) {
      setExportResult({ ok: false, error: String(e) });
    } finally {
      setExporting(false);
    }
  }

  async function doImport() {
    setConfirmOpen(false);
    setImporting(true);
    setImportResult(null);
    try {
      setImportResult(await api.data.importAll());
    } catch (e) {
      setImportResult({ ok: false, error: String(e) });
    } finally {
      setImporting(false);
    }
  }

  return (
    <Section
      title="資料匯出／匯入"
      desc={isWeb ? (
        <>
          匯出會把所有資料表存成一個 JSON 檔並下載到瀏覽器（不含 API Key 等瀏覽器端設定）。
          匯入只接受 JSON 匯出檔（可從桌面版「匯出全部資料」產生）；舊版 <span className="font-mono">.db</span> 請先用桌面版匯入再匯出成 JSON。
        </>
      ) : (
        <>
          匯出會把所有資料表存成一個 JSON 檔（不含 API Key 等瀏覽器端設定）。
          匯入可選擇 JSON 匯出檔，或直接選舊版（例如 Windows 版）的 <span className="font-mono">stock-tracker.db</span>；
          若該 .db 旁邊有 <span className="font-mono">-wal</span> / <span className="font-mono">-shm</span> 檔，請一起放在同一個資料夾再選取。
        </>
      )}
    >
      <div className="flex flex-wrap gap-3">
        <button className={btnClass} onClick={doExport} disabled={exporting || importing}>
          {exporting ? '匯出中...' : '匯出全部資料（JSON）'}
        </button>
        <button
          className={clsx(btnClass, 'border-amber-700/60 text-amber-200')}
          onClick={() => setConfirmOpen(true)}
          disabled={exporting || importing}
        >
          {importing ? '匯入中...' : isWeb ? '匯入（JSON）' : '匯入（JSON 或 .db）'}
        </button>
      </div>

      {exportResult && (
        <div className="mt-4 text-sm">
          {exportResult.ok ? (
            <div className="rounded-lg border border-emerald-800/60 bg-emerald-950/30 p-3">
              <p className="text-emerald-300">已匯出：<span className="font-mono break-all">{exportResult.path}</span></p>
              <CountsTable counts={exportResult.counts} />
            </div>
          ) : exportResult.canceled ? (
            <p className="text-slate-500 text-xs">已取消匯出</p>
          ) : (
            <p className="text-red-400">匯出失敗：{exportResult.error}</p>
          )}
        </div>
      )}

      {importResult && (
        <div className="mt-4 text-sm">
          {importResult.ok ? (
            <div className="rounded-lg border border-emerald-800/60 bg-emerald-950/30 p-3 space-y-2">
              <p className="text-emerald-300">
                匯入完成（來源：{importResult.source === 'db' ? 'SQLite .db' : 'JSON'}）
              </p>
              <p className="text-xs text-slate-400">
                匯入前備份：<BackupRef path={importResult.backupPath} />
              </p>
              <CountsTable counts={importResult.imported} />
              {importResult.skipped.length > 0 && (
                <p className="text-xs text-slate-400">略過（目前版本沒有的資料表）：{importResult.skipped.join(', ')}</p>
              )}
              {importResult.warnings.length > 0 && (
                <ul className="text-xs text-yellow-300 list-disc pl-5 space-y-0.5">
                  {importResult.warnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              )}
              <div className="flex items-center gap-3 pt-1">
                <span className="text-xs text-slate-300">請重新載入畫面以顯示匯入後的資料。</span>
                <button className={btnClass} onClick={() => window.location.reload()}>重新載入</button>
              </div>
            </div>
          ) : importResult.canceled ? (
            <p className="text-slate-500 text-xs">已取消匯入</p>
          ) : (
            <div className="rounded-lg border border-red-800/60 bg-red-950/30 p-3">
              <p className="text-red-400">匯入失敗：{importResult.error}</p>
              {importResult.backupPath && (
                <p className="text-xs text-slate-400 mt-1">
                  匯入前備份：<BackupRef path={importResult.backupPath} />
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {confirmOpen && (
        <Modal title="確認匯入" onClose={() => setConfirmOpen(false)}>
          <div className="space-y-3 text-sm text-slate-300">
            <p className="text-red-300 font-medium">
              匯入會「取代」目前的所有資料（檔案中包含的資料表會先清空再寫入）。
            </p>
            {isWeb ? (
              <>
                <p>匯入前會自動把目前的資料備份在伺服器資料庫內（保留最近 3 份），匯入後可下載。</p>
                <p className="text-xs text-slate-400">下一步會開啟檔案選擇視窗，請選 JSON 匯出檔。</p>
              </>
            ) : (
              <>
                <p>匯入前會自動把目前的資料庫備份到 app 資料夾下的 <span className="font-mono">backups/</span>。</p>
                <p className="text-xs text-slate-400">
                  下一步會開啟檔案選擇視窗，可選 JSON 匯出檔或 stock-tracker.db。
                  選 .db 時，若有 -wal / -shm 檔請放在同一資料夾。
                </p>
              </>
            )}
            <div className="flex justify-end gap-3 pt-2">
              <button className={btnClass} onClick={() => setConfirmOpen(false)}>取消</button>
              <button
                className="text-sm px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white transition-colors"
                onClick={doImport}
              >
                我了解，選擇檔案並匯入
              </button>
            </div>
          </div>
        </Modal>
      )}
    </Section>
  );
}

/** 桌面版：備份檔路徑；網頁版：伺服器內備份的下載連結 */
function BackupRef({ path }: { path: string }) {
  if (isWeb && path.startsWith('/api/data/backups/')) {
    return <a className="text-blue-400 underline" href={path}>下載匯入前備份（JSON）</a>;
  }
  return <span className="font-mono break-all text-slate-300">{path}</span>;
}

// ── 漲跌顏色 ───────────────────────────────────────────
function UpDownSection() {
  const { colors, save } = useUpDownSettings();
  const [draft, setDraft] = useState<UpDown>(colors);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { setDraft(colors); }, [colors]);

  async function apply(c: UpDown) {
    setDraft(c);
    setMsg(null);
    try {
      await save(c);
      setMsg({ ok: true, text: '✓ 已儲存' });
    } catch (e) {
      setMsg({ ok: false, text: `儲存失敗：${(e as Error).message}` });
    }
  }

  const activePreset = UPDOWN_PRESETS.find(p => p.colors.up === colors.up && p.colors.down === colors.down)?.key;

  return (
    <Section title="漲跌顏色" desc="所有漲跌數字、K 棒、成交量都會套用。預設為台股慣例「紅漲綠跌」，也可以自訂顏色。">
      <div className="flex flex-wrap gap-2 mb-4">
        {UPDOWN_PRESETS.map(p => (
          <button
            key={p.key}
            onClick={() => apply(p.colors)}
            className={clsx(btnClass, activePreset === p.key && 'ring-1 ring-blue-500 text-white')}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-6 text-sm">
        {(['up', 'down'] as const).map(k => (
          <label key={k} className="flex items-center gap-2 text-slate-300">
            {k === 'up' ? '漲' : '跌'}
            <input
              type="color"
              value={draft[k]}
              onChange={e => {
                const next = { ...draft, [k]: e.target.value };
                setDraft(next);
                // 顏色選擇器拖動時會連續觸發，停手 400ms 再存
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(() => { if (isHexColor(next[k])) apply(next); }, 400);
              }}
              className="w-10 h-8 bg-transparent border border-slate-700 rounded cursor-pointer"
            />
            <span className="font-mono text-xs text-slate-500">{draft[k]}</span>
          </label>
        ))}
        <span className="tabular-nums">
          預覽：<span style={{ color: draft.up }}>▲ +1.23%</span>
          <span className="mx-2 text-slate-600">／</span>
          <span style={{ color: draft.down }}>▼ -1.23%</span>
        </span>
        {msg && <span className={clsx('text-xs', msg.ok ? 'text-slate-300' : 'text-red-400')}>{msg.text}</span>}
      </div>
    </Section>
  );
}

// ── 手續費（券商折扣） ─────────────────────────────────
function FeeSection() {
  const [discountZhe, setDiscountZhe] = useState('');   // 以「折」輸入：2.8 → 0.28；空白＝不打折
  const [minFee, setMinFee] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<FeeRecalcPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FeeRecalcResult | null>(null);

  useEffect(() => {
    Promise.all([api.settings.get('brokerage_discount'), api.settings.get('brokerage_min_fee')]).then(([d, m]) => {
      const dn = Number(d);
      setDiscountZhe(d && Number.isFinite(dn) && dn > 0 && dn < 1 ? String(Math.round(dn * 1000) / 100) : '');
      setMinFee(m ?? '');
    }).catch(() => {});
  }, []);

  async function saveSettings() {
    setMsg(null);
    const z = discountZhe.trim();
    const zn = Number(z);
    if (z !== '' && (!Number.isFinite(zn) || zn <= 0 || zn > 10)) {
      setMsg({ ok: false, text: '折扣請填 0～10 之間的數字（例如 2.8 折填 2.8；不打折留空或填 10）' });
      return;
    }
    const m = minFee.trim();
    if (m !== '' && (!/^\d+$/.test(m) || Number(m) > 1000)) {
      setMsg({ ok: false, text: '最低手續費請填 0～1000 的整數（元）' });
      return;
    }
    try {
      await api.settings.set('brokerage_discount', z === '' ? '1' : String(Math.round(zn * 1000) / 10000));
      await api.settings.set('brokerage_min_fee', m === '' ? '0' : m);
      setMsg({ ok: true, text: '✓ 已儲存，新增交易會依此試算手續費；總覽的現值也會依此扣除預估賣出手續費' });
    } catch (e) {
      setMsg({ ok: false, text: `儲存失敗：${(e as Error).message}` });
    }
  }

  async function openPreview() {
    setResult(null);
    setBusy(true);
    try {
      setPreview(await api.fees.previewRecalc());
    } catch (e) {
      setMsg({ ok: false, text: `無法試算：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  }

  async function applyRecalc() {
    setBusy(true);
    try {
      setResult(await api.fees.applyRecalc());
      setPreview(null);
    } catch (e) {
      setMsg({ ok: false, text: `重算失敗（資料未變動）：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="手續費（券商折扣）"
      desc="手續費＝成交金額 × 0.1425% × 折扣，無條件捨去，且不低於最低手續費。電子下單常見 2.8 折、6 折，請依你的券商填寫。"
    >
      <div className="flex flex-wrap items-end gap-4 text-sm">
        <label className="space-y-1">
          <div className="text-xs text-slate-400">折扣（折）</div>
          <input className={clsx(inputClass, 'w-28')} placeholder="不打折" value={discountZhe} onChange={e => setDiscountZhe(e.target.value)} />
        </label>
        <label className="space-y-1">
          <div className="text-xs text-slate-400">最低手續費（元）</div>
          <input className={clsx(inputClass, 'w-28')} placeholder="0" value={minFee} onChange={e => setMinFee(e.target.value)} />
        </label>
        <button className={btnClass} onClick={saveSettings}>儲存</button>
        <button className={clsx(btnClass, 'border-amber-700/60 text-amber-200')} onClick={openPreview} disabled={busy}>
          重算現有交易手續費…
        </button>
      </div>
      {msg && <p className={clsx('text-xs mt-3', msg.ok ? 'text-slate-300' : 'text-red-400')}>{msg.text}</p>}
      {result && (
        <div className="mt-3 text-sm rounded-lg border border-slate-700 bg-slate-800/40 p-3 space-y-1">
          <p className="text-slate-200">已重算 {result.updated} 筆交易的手續費，合計 {result.feeDiff > 0 ? '+' : ''}{formatTWD(result.feeDiff)} 元；FIFO 成本與已實現損益已一併更新。</p>
          {result.backupPath && <p className="text-xs text-slate-400">重算前備份：<BackupRef path={result.backupPath} /></p>}
        </div>
      )}

      {preview && (
        <Modal title="重算現有交易手續費" onClose={() => setPreview(null)}>
          <div className="space-y-3 text-sm text-slate-300">
            <p>
              依目前設定（{preview.config.discount < 1 ? `${Math.round(preview.config.discount * 1000) / 100} 折` : '不打折'}、
              最低 {preview.config.minFee} 元），共有 <b className="text-slate-100">{preview.changes.length}</b> 筆買賣的手續費會改變，
              合計 <b className="text-slate-100">{preview.feeDiff > 0 ? '+' : ''}{formatTWD(preview.feeDiff)}</b> 元。
            </p>
            {preview.changes.length > 0 && (
              <div className="max-h-56 overflow-y-auto border border-slate-800 rounded-lg">
                <table className="w-full text-xs">
                  <thead className="text-slate-500 sticky top-0 bg-slate-900">
                    <tr><th className="text-left px-2 py-1">日期</th><th className="text-left px-2 py-1">代號</th><th className="px-2 py-1">類型</th><th className="text-right px-2 py-1">手續費</th></tr>
                  </thead>
                  <tbody>
                    {preview.changes.map(c => (
                      <tr key={c.id} className="border-t border-slate-800">
                        <td className="px-2 py-1">{c.date}</td><td className="px-2 py-1">{c.stockCode}</td>
                        <td className="px-2 py-1 text-center">{c.type === 'BUY' ? '買' : '賣'}</td>
                        <td className="px-2 py-1 text-right tabular-nums">{c.oldFee} → {c.newFee}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {preview.taxMismatches.length > 0 && (
              <div className="text-xs text-amber-300 space-y-0.5">
                <p>以下賣出的證交稅與規定試算不同，不會自動修改，請自行確認：</p>
                {preview.taxMismatches.map(t => (
                  <p key={t.id}>・{t.date} {t.stockCode}：記錄 {t.recorded} 元，試算 {t.expected} 元</p>
                ))}
              </div>
            )}
            <p className="text-xs text-slate-400">執行前會自動備份目前資料；FIFO 批次成本與已實現損益會依新手續費重新計算。</p>
            <div className="flex justify-end gap-3 pt-1">
              <button className={btnClass} onClick={() => setPreview(null)}>取消</button>
              <button
                className="text-sm px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white transition-colors disabled:opacity-50"
                disabled={busy || preview.changes.length === 0}
                onClick={applyRecalc}
              >
                {busy ? '重算中...' : `確認重算 ${preview.changes.length} 筆`}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </Section>
  );
}

// ── 標的分類 ───────────────────────────────────────────
type SaveState = 'saving' | 'saved' | 'error';

function ClassificationSection() {
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [shares, setShares] = useState<Map<string, number>>(new Map());
  const [industryDraft, setIndustryDraft] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Record<string, { state: SaveState; msg?: string }>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.stocks.list() as Stock[];
      setStocks(list);
      setIndustryDraft(Object.fromEntries(list.map(s => [s.code, s.industry ?? ''])));
      setLoadError(null);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setLoading(false);
    }
    // 持股數取自既有的 portfolio summary（FIFO 剩餘股數）；失敗不影響分類編輯
    try {
      const summary = await api.portfolio.summary();
      setShares(new Map(summary.holdings.map((h: { stockCode: string; totalShares: number }) => [h.stockCode, h.totalShares])));
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function save(code: string, category: StockCategory | null, industry: string | null) {
    setStatus(s => ({ ...s, [code]: { state: 'saving' } }));
    try {
      const updated = await api.stocks.updateMeta({ code, category, industry });
      setStocks(list => list.map(s => (s.code === code ? updated : s)));
      setIndustryDraft(d => ({ ...d, [code]: updated.industry ?? '' }));
      setStatus(s => ({ ...s, [code]: { state: 'saved' } }));
      setTimeout(() => {
        setStatus(s => {
          if (s[code]?.state !== 'saved') return s;
          const next = { ...s };
          delete next[code];
          return next;
        });
      }, 2000);
    } catch (e) {
      setStatus(s => ({ ...s, [code]: { state: 'error', msg: String(e) } }));
    }
  }

  const unclassified = stocks.filter(s => s.category == null).length;
  const heldUnclassified = stocks.filter(s => s.category == null && (shares.get(s.code) ?? 0) > 0).length;

  return (
    <Section
      title="標的分類"
      desc="分類與產業為手動填寫，用於「規則檢查」。分類變更立即儲存；產業欄位在離開輸入框時儲存。"
    >
      {loading ? (
        <p className="text-slate-400 text-sm">載入中...</p>
      ) : loadError ? (
        <p className="text-red-400 text-sm">{loadError}</p>
      ) : stocks.length === 0 ? (
        <p className="text-slate-500 text-sm">尚無股票資料</p>
      ) : (
        <>
          <p className="text-xs mb-3">
            <span className={unclassified > 0 ? 'text-yellow-300' : 'text-slate-400'}>
              未分類 {unclassified} 檔
            </span>
            {heldUnclassified > 0 && <span className="text-yellow-300">（其中 {heldUnclassified} 檔目前有持股）</span>}
            <span className="text-slate-500">　共 {stocks.length} 檔</span>
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-slate-500 border-b border-slate-800">
                  <th className="px-3 py-2 text-left">代號</th>
                  <th className="px-3 py-2 text-left">名稱</th>
                  <th className="px-3 py-2 text-left">市場</th>
                  <th className="px-3 py-2 text-right">持股數</th>
                  <th className="px-3 py-2 text-left">分類</th>
                  <th className="px-3 py-2 text-left">產業</th>
                  <th className="px-3 py-2 text-left w-20"></th>
                </tr>
              </thead>
              <tbody>
                {stocks.map(s => {
                  const held = shares.get(s.code) ?? 0;
                  const st = status[s.code];
                  return (
                    <tr key={s.code} className="border-b border-slate-800/60">
                      <td className="px-3 py-2 font-mono text-slate-200">{s.code}</td>
                      <td className="px-3 py-2 text-slate-300">{s.name}</td>
                      <td className="px-3 py-2 text-slate-400 text-xs">{s.market}</td>
                      <td className={clsx('px-3 py-2 text-right tabular-nums', held > 0 ? 'text-slate-200' : 'text-slate-600')}>
                        {formatTWD(held)}
                      </td>
                      <td className="px-3 py-2">
                        <select
                          value={s.category ?? ''}
                          onChange={e => {
                            const v = e.target.value === '' ? null : (e.target.value as StockCategory);
                            save(s.code, v, s.industry);
                          }}
                          className={clsx(inputClass, 'py-1 text-xs', s.category == null && 'border-yellow-700/60')}
                        >
                          <option value="">未分類</option>
                          {STOCK_CATEGORIES.map(c => (
                            <option key={c} value={c}>{STOCK_CATEGORY_LABELS[c]}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <input
                          value={industryDraft[s.code] ?? ''}
                          placeholder="例如 半導體"
                          maxLength={50}
                          onChange={e => setIndustryDraft(d => ({ ...d, [s.code]: e.target.value }))}
                          onBlur={() => {
                            const v = (industryDraft[s.code] ?? '').trim();
                            if (v !== (s.industry ?? '')) save(s.code, s.category, v === '' ? null : v);
                          }}
                          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                          className={clsx(inputClass, 'py-1 text-xs w-36')}
                        />
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {st?.state === 'saving' && <span className="text-slate-500">儲存中…</span>}
                        {st?.state === 'saved' && <span className="text-emerald-400">✓ 已儲存</span>}
                        {st?.state === 'error' && <span className="text-red-400" title={st.msg}>儲存失敗</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Section>
  );
}

// ── 持股帳現金 ─────────────────────────────────────────
function CashSection() {
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState<string>('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api.settings.get(CASH_KEY).then((v: string | null) => {
      setValue(v ?? '');
      setSaved(v ?? '');
    }).catch(() => { /* ignore */ });
  }, []);

  async function save() {
    const trimmed = value.trim();
    if (trimmed === saved) return;
    const n = Number(trimmed);
    if (trimmed !== '' && (!Number.isFinite(n) || n < 0)) {
      setMsg({ ok: false, text: '請輸入 0 以上的數字' });
      return;
    }
    try {
      await api.settings.set(CASH_KEY, trimmed === '' ? '' : String(n));
      setSaved(trimmed === '' ? '' : String(n));
      setValue(trimmed === '' ? '' : String(n));
      setMsg({ ok: true, text: '✓ 已儲存' });
      setTimeout(() => setMsg(null), 2000);
    } catch (e) {
      setMsg({ ok: false, text: `儲存失敗：${String(e)}` });
    }
  }

  return (
    <Section title="持股帳現金" desc="持股帳可動用現金，用於規則檢查的現金占比">
      <div className="flex items-center gap-3">
        <span className="text-sm text-slate-400">TWD</span>
        <input
          type="number"
          min={0}
          step={1000}
          value={value}
          onChange={e => setValue(e.target.value)}
          onBlur={save}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          className={clsx(inputClass, 'w-48 text-right tabular-nums')}
          placeholder="0"
        />
        {value.trim() !== '' && Number.isFinite(Number(value)) && (
          <span className="text-xs text-slate-500">{formatTWD(Number(value))} 元</span>
        )}
        {msg && <span className={clsx('text-xs', msg.ok ? 'text-emerald-400' : 'text-red-400')}>{msg.text}</span>}
      </div>
    </Section>
  );
}
