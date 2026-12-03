import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from './ipc/channels';
import type {
  AddStockInput, AddTransactionInput, TxnFilter, CalcFeesInput, DividendSyncItem, AddRadarInput,
  Stock, UpdateStockMetaInput, DataExportResult, DataImportResult,
} from '../shared/types';
import type { RulesCheckResponse } from '../shared/rules';
import type { PerformanceResult } from '../shared/performance';
import type { MarketBar, MarketBoard, MarketKey, MarketRange } from '../shared/market';
import type { RiskBoard, RiskCommentary, SectorMap } from '../shared/risk';
import type { FeeRecalcPreview, FeeRecalcResult } from '../server/services/fees.ts';
import type { ReconcilePlan } from '../server/services/reconcile.ts';
import type { BrokerCsv } from '../shared/brokerCsv';

const api = {
  stocks: {
    list:   ()                   => ipcRenderer.invoke(IPC.STOCKS_LIST),
    add:    (s: AddStockInput)   => ipcRenderer.invoke(IPC.STOCKS_ADD, s),
    delete: (code: string)       => ipcRenderer.invoke(IPC.STOCKS_DELETE, code),
    updateMeta: (m: UpdateStockMetaInput): Promise<Stock> => ipcRenderer.invoke(IPC.STOCKS_UPDATE_META, m),
  },
  transactions: {
    list:     (f?: TxnFilter)                          => ipcRenderer.invoke(IPC.TXN_LIST, f),
    add:      (t: AddTransactionInput)                 => ipcRenderer.invoke(IPC.TXN_ADD, t),
    update:   (id: number, t: AddTransactionInput)     => ipcRenderer.invoke(IPC.TXN_UPDATE, id, t),
    delete:   (id: number)                             => ipcRenderer.invoke(IPC.TXN_DELETE, id),
    calcFees: (p: CalcFeesInput)                       => ipcRenderer.invoke(IPC.TXN_CALC_FEES, p),
  },
  portfolio: {
    summary: ()                                    => ipcRenderer.invoke(IPC.PORTFOLIO_SUMMARY),
    history: (days?: number)                       => ipcRenderer.invoke(IPC.PORTFOLIO_HISTORY, days ?? 90),
    realizedPnl: (p?: { stockCode?: string; dateFrom?: string; dateTo?: string }) =>
      ipcRenderer.invoke(IPC.REALIZED_PNL, p),
    yearlyPnl: ()                                  => ipcRenderer.invoke(IPC.YEARLY_PNL),
    performance: (): Promise<PerformanceResult>    => ipcRenderer.invoke(IPC.PORTFOLIO_PERFORMANCE),
  },
  prices: {
    get:        (code: string)             => ipcRenderer.invoke(IPC.PRICE_GET, code),
    getBatch:   (codes: string[])          => ipcRenderer.invoke(IPC.PRICE_GET_BATCH, codes),
    history:    (p: { stockCode: string; from: string; to: string }) =>
      ipcRenderer.invoke(IPC.PRICE_HISTORY, p),
    invalidate: ()                         => ipcRenderer.invoke(IPC.PRICE_INVALIDATE),
    marketContext: ()                      => ipcRenderer.invoke(IPC.PRICE_MARKET_CTX),
  },
  settings: {
    get: (key: string)               => ipcRenderer.invoke(IPC.SETTINGS_GET, key),
    set: (key: string, val: string)  => ipcRenderer.invoke(IPC.SETTINGS_SET, key, val),
  },
  dividends: {
    sync:   ()                          => ipcRenderer.invoke(IPC.DIVIDEND_SYNC),
    import: (items: DividendSyncItem[]) => ipcRenderer.invoke(IPC.DIVIDEND_IMPORT, items),
  },
  radar: {
    list:          ()                              => ipcRenderer.invoke(IPC.RADAR_LIST),
    add:           (input: AddRadarInput)          => ipcRenderer.invoke(IPC.RADAR_ADD, input),
    update:        (id: number, input: AddRadarInput) => ipcRenderer.invoke(IPC.RADAR_UPDATE, id, input),
    delete:        (id: number)                    => ipcRenderer.invoke(IPC.RADAR_DELETE, id),
    toggleHolding: (id: number)                    => ipcRenderer.invoke(IPC.RADAR_TOGGLE_HOLDING, id),
    fetchInst:     (dateYMD: string)               => ipcRenderer.invoke(IPC.RADAR_FETCH_INST, dateYMD),
    syncHoldings:  ()                              => ipcRenderer.invoke(IPC.RADAR_SYNC_HOLDINGS),
    instCache:     ()                              => ipcRenderer.invoke(IPC.RADAR_INST_CACHE),
    instTrends:    ()                              => ipcRenderer.invoke(IPC.RADAR_INST_TRENDS),
    tech:          ()                              => ipcRenderer.invoke(IPC.RADAR_TECH),
    marginCache:   ()                              => ipcRenderer.invoke(IPC.RADAR_MARGIN_CACHE),
    fundamental:   ()                              => ipcRenderer.invoke(IPC.RADAR_FUNDAMENTAL),
    backtest:      ()                              => ipcRenderer.invoke(IPC.RADAR_BACKTEST),
    aiRecSave:     (recs: unknown[])               => ipcRenderer.invoke(IPC.AI_REC_SAVE, recs),
    aiRecRecent:   (days?: number)                 => ipcRenderer.invoke(IPC.AI_REC_RECENT, days ?? 7),
  },
  data: {
    exportAll: (): Promise<DataExportResult> => ipcRenderer.invoke(IPC.DATA_EXPORT),
    importAll: (): Promise<DataImportResult> => ipcRenderer.invoke(IPC.DATA_IMPORT),
  },
  rules: {
    check: (): Promise<RulesCheckResponse> => ipcRenderer.invoke(IPC.RULES_CHECK),
  },
  reconcile: {
    preview: (csv: BrokerCsv): Promise<ReconcilePlan> => ipcRenderer.invoke(IPC.RECONCILE_PREVIEW, csv),
    apply: (csv: BrokerCsv, selected: string[]): Promise<{ applied: number; ignored: string[]; backupPath?: string }> =>
      ipcRenderer.invoke(IPC.RECONCILE_APPLY, csv, selected),
  },
  fees: {
    previewRecalc: (): Promise<FeeRecalcPreview> => ipcRenderer.invoke(IPC.FEES_RECALC_PREVIEW),
    applyRecalc: (): Promise<FeeRecalcResult> => ipcRenderer.invoke(IPC.FEES_RECALC_APPLY),
  },
  risk: {
    board: (): Promise<RiskBoard> => ipcRenderer.invoke(IPC.RISK_BOARD),
    sectors: (): Promise<SectorMap> => ipcRenderer.invoke(IPC.RISK_SECTORS),
    commentary: (): Promise<RiskCommentary | null> => ipcRenderer.invoke(IPC.RISK_COMMENTARY),
  },
  market: {
    board: (): Promise<MarketBoard> => ipcRenderer.invoke(IPC.MARKET_BOARD),
    history: (key: MarketKey, range: MarketRange): Promise<MarketBar[]> => ipcRenderer.invoke(IPC.MARKET_HISTORY, key, range),
  },
};

export type ElectronAPI = typeof api;

contextBridge.exposeInMainWorld('electronAPI', api);
