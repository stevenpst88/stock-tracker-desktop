// 網頁版：與 window.electronAPI 同形狀的 HTTP client（對應 server/http/router.ts）。
import type { ElectronAPI } from '../../electron/preload';
import type {
  AddStockInput, AddTransactionInput, CalcFeesInput, DataExportResult, DataImportResult, DividendSyncItem,
  Stock, TxnFilter, UpdateStockMetaInput,
} from '../../shared/types';
import type { RulesCheckResponse } from '../../shared/rules';
import type { PerformanceResult } from '../../shared/performance';
import type { MarketBar, MarketBoard, MarketKey, MarketRange } from '../../shared/market';
import type { RiskBoard, RiskCommentary, SectorMap } from '../../shared/risk';
import type { FeeRecalcPreview, FeeRecalcResult } from '../../server/services/fees.ts';
import type { ReconcilePlan } from '../../server/services/reconcile.ts';
import type { BrokerCsv } from '../../shared/brokerCsv';

/** 收到 401 時廣播，讓 AuthGate 切回登入頁 */
export const UNAUTHORIZED_EVENT = 'stock-tracker:unauthorized';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const BASE = '/api';
const HEADERS = { 'X-Requested-With': 'stock-tracker' };

async function request<T = unknown>(method: string, path: string, body?: unknown, extra: RequestInit = {}): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    headers: { ...HEADERS, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...extra,
  };
  const res = await fetch(`${BASE}/${path}`, init);
  if (res.status === 401 && path !== 'login') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    if (!res.ok) throw new ApiError(res.status, `伺服器錯誤（HTTP ${res.status}）`);
    throw new ApiError(res.status, '伺服器回應格式錯誤');
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

const enc = encodeURIComponent;

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const desktopOnly = () => Promise.reject(new Error('雷達與 AI 功能目前僅桌面版提供'));

/** 匯出：抓 JSON → 觸發瀏覽器下載 */
async function exportAll(): Promise<DataExportResult> {
  try {
    const res = await fetch(`${BASE}/data/export`, { credentials: 'same-origin', headers: HEADERS });
    if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    if (!res.ok) {
      const err = await res.json().catch(() => null) as { error?: string } | null;
      return { ok: false, error: err?.error ?? `HTTP ${res.status}` };
    }
    const text = await res.text();
    const filename = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1]
      ?? 'stock-tracker-export.json';
    const tables = (JSON.parse(text) as { tables?: Record<string, unknown[]> }).tables ?? {};
    const counts: Record<string, number> = {};
    for (const [t, rows] of Object.entries(tables)) counts[t] = Array.isArray(rows) ? rows.length : 0;
    downloadText(filename, text);
    return { ok: true, path: `${filename}（已下載到瀏覽器的下載資料夾）`, counts };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** 開檔案選擇（必須在使用者點擊的同一個事件中呼叫）；取消回 null */
function pickJsonFile(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    let settled = false;
    const done = (f: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(f);
    };
    input.addEventListener('change', () => done(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => done(null));
    document.body.appendChild(input);
    input.click();
  });
}

async function importAll(): Promise<DataImportResult> {
  const file = await pickJsonFile();
  if (!file) return { ok: false, canceled: true };
  try {
    const res = await fetch(`${BASE}/data/import${qs({ name: file.name })}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: file,
    });
    if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    const data = await res.json().catch(() => null) as DataImportResult | { error?: string } | null;
    if (!res.ok) return { ok: false, error: (data as { error?: string } | null)?.error ?? `HTTP ${res.status}` };
    return data as DataImportResult;
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export const httpClient: ElectronAPI = {
  stocks: {
    list: () => request<Stock[]>('GET', 'stocks'),
    add: (s: AddStockInput) => request('POST', 'stocks', s),
    delete: (code: string) => request('DELETE', `stocks/${enc(code)}`),
    updateMeta: (m: UpdateStockMetaInput) =>
      request<Stock>('PATCH', `stocks/${enc(m.code)}/meta`, { category: m.category, industry: m.industry }),
  },
  transactions: {
    list: (f?: TxnFilter) => request('GET', `transactions${qs({ ...f })}`),
    add: (t: AddTransactionInput) => request('POST', 'transactions', t),
    update: (id: number, t: AddTransactionInput) => request('PUT', `transactions/${id}`, t),
    delete: (id: number) => request('DELETE', `transactions/${id}`),
    calcFees: (p: CalcFeesInput) => request('POST', 'transactions/calc-fees', p),
  },
  portfolio: {
    summary: () => request('GET', 'portfolio/summary'),
    history: (days?: number) => request('GET', `portfolio/history${qs({ days: days ?? 90 })}`),
    realizedPnl: (p?: { stockCode?: string; dateFrom?: string; dateTo?: string }) =>
      request('GET', `portfolio/realized${qs({ ...p })}`),
    yearlyPnl: () => request('GET', 'portfolio/yearly'),
    performance: () => request<PerformanceResult>('GET', 'portfolio/performance'),
  },
  prices: {
    get: (code: string) => request('GET', `prices/${enc(code)}`),
    getBatch: (codes: string[]) => request('POST', 'prices/batch', { codes }),
    history: (p: { stockCode: string; from: string; to: string }) => request('GET', `prices/history${qs(p)}`),
    invalidate: () => request('POST', 'prices/invalidate', {}),
    marketContext: () => request('GET', 'prices/market-context'),
  },
  settings: {
    get: (key: string) => request<string | null>('GET', `settings/${enc(key)}`),
    set: (key: string, val: string) => request('PUT', `settings/${enc(key)}`, { value: val }),
  },
  dividends: {
    sync: () => request('GET', 'dividends/sync'),
    import: (items: DividendSyncItem[]) => request('POST', 'dividends/import', { items }),
  },
  radar: {
    list: desktopOnly,
    add: desktopOnly,
    update: desktopOnly,
    delete: desktopOnly,
    toggleHolding: desktopOnly,
    fetchInst: desktopOnly,
    syncHoldings: desktopOnly,
    instCache: desktopOnly,
    instTrends: desktopOnly,
    tech: desktopOnly,
    marginCache: desktopOnly,
    fundamental: desktopOnly,
    backtest: desktopOnly,
    aiRecSave: desktopOnly,
    aiRecRecent: desktopOnly,
  },
  data: {
    exportAll,
    importAll,
  },
  rules: {
    check: () => request<RulesCheckResponse>('GET', 'rules/check'),
  },
  reconcile: {
    preview: (csv: BrokerCsv) => request<ReconcilePlan>('POST', 'reconcile/preview', { csv }),
    apply: (csv: BrokerCsv, selected: string[]) =>
      request<{ applied: number; ignored: string[]; backupPath?: string }>('POST', 'reconcile/apply', { csv, selected }),
  },
  fees: {
    previewRecalc: () => request<FeeRecalcPreview>('GET', 'fees/recalc'),
    applyRecalc: () => request<FeeRecalcResult>('POST', 'fees/recalc', {}),
  },
  risk: {
    board: () => request<RiskBoard>('GET', 'risk/board'),
    sectors: () => request<SectorMap>('GET', 'risk/sectors'),
    commentary: () => request<RiskCommentary | null>('GET', 'risk/commentary'),
  },
  market: {
    board: () => request<MarketBoard>('GET', 'market/board'),
    history: (key: MarketKey, range: MarketRange) => request<MarketBar[]>('GET', `market/history${qs({ key, range })}`),
  },
};

// ── 網頁版專屬 ──────────────────────────────────────────
export const webAuth = {
  /** 已登入回 true；未登入回 false；其他錯誤丟出 */
  async check(): Promise<boolean> {
    try {
      await request('GET', 'me');
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return false;
      throw e;
    }
  },
  /** 目前登入者（Google Email 或「密碼登入」） */
  me: () => request<{ ok: true; user: string }>('GET', 'me'),
  /** 伺服器開放哪些登入方式（不需登入） */
  config: () => request<{ google: boolean; password: boolean }>('GET', 'auth/config'),
  /** 整頁導向 Google 登入 */
  googleLogin: () => { window.location.assign(`${BASE}/auth/google/start`); },
  login: (password: string) => request('POST', 'login', { password }),
  logout: () => request('POST', 'logout', {}),
};
