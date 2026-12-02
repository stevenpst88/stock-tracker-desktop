// 券商 CSV 對帳：把券商的「未實現損益」（逐批明細／彙總）和 app 的持股比對，產生逐項修正建議；
// 使用者勾選後才套用（先備份、同一筆寫入交易、套用後整本 FIFO 重建）。
import type { Db, DbExecutor } from '../db/types.ts';
import type { BrokerCsv, BrokerLot } from '../../shared/brokerCsv.ts';
import { calcBrokerage } from './fifo.ts';
import { getFeeConfig } from './feeConfig.ts';
import { insertTransaction, rebuildLedger } from './transactions.ts';

export type ReconcileActionKind = 'updateBuy' | 'moveBuy' | 'addBuy' | 'deleteDividend';

export interface ReconcileAction {
  /** 同一份資料、同一份 CSV 下固定不變；套用時伺服器會重算並用它對應使用者勾選的項目 */
  id: string;
  kind: ReconcileActionKind;
  stockCode: string;
  stockName: string;
  txnId?: number;
  title: string;
  details: string[];
  defaultChecked: boolean;
  patch?: { stockCode?: string; date?: string; shares?: number; price?: number; fee?: number; orderNo?: string };
  add?: { date: string; shares: number; price: number; fee: number; orderNo: string };
}

export interface ReconcileStockLine {
  stockCode: string | null;
  name: string;
  brokerShares: number;
  appShares: number;
  brokerCost: number;
  appCost: number;
  ok: boolean;
}

export interface ReconcilePlan {
  kind: 'lots' | 'summary';
  actions: ReconcileAction[];
  stocks: ReconcileStockLine[];
  /** 需要人工留意但不會自動改的事 */
  notes: string[];
  /** CSV 解析時略過的列 */
  skipped: string[];
  /** 找不到對應股票的名稱 */
  unresolved: string[];
}

interface StockRow { code: string; name: string }
interface AppBuy {
  id: number; code: string; date: string; shares: number; price: number; fee: number; notes: string;
  orig: number; rem: number; cost: number;
}

const PRICE_EPS = 0.005;
const fmt = (n: number) => n.toLocaleString('zh-TW', { maximumFractionDigits: 2 });
const norm = (s: string) => s.replace(/[\s　]/g, '').toUpperCase();

function resolveStock(name: string, stocks: StockRow[]): StockRow | null {
  const n = norm(name);
  const exact = stocks.filter(s => norm(s.name) === n);
  if (exact.length === 1) return exact[0];
  const partial = stocks.filter(s => norm(s.name).includes(n) || n.includes(norm(s.name)));
  return partial.length === 1 ? partial[0] : null;
}

/** 券商實收的買進手續費＝付出成本－股數×成交價；不合理時回 null */
function brokerFeeOf(l: BrokerLot): number | null {
  const gross = Math.round(l.shares * l.price);
  const fee = Math.round(l.cost - gross);
  return fee >= 0 && fee <= Math.ceil(gross * 0.002) + 30 ? fee : null;
}

async function loadOpenBuys(db: DbExecutor): Promise<AppBuy[]> {
  const rows = await db.all<{
    id: number; stock_code: string; date: string; shares: number; price_per_share: number; brokerage_fee: number;
    notes: string | null; orig: number; rem: number; cps: number;
  }>(`
    SELECT t.id, t.stock_code, t.date, t.shares, t.price_per_share, t.brokerage_fee, t.notes,
           l.original_shares AS orig, l.remaining_shares AS rem, l.cost_per_share AS cps
    FROM transactions t JOIN fifo_lots l ON l.transaction_id = t.id
    WHERE t.type = 'BUY' AND l.remaining_shares > 0
    ORDER BY t.date, t.id
  `);
  return rows.map(r => ({
    id: r.id, code: r.stock_code, date: r.date, shares: r.shares, price: r.price_per_share, fee: r.brokerage_fee,
    notes: r.notes ?? '', orig: r.orig, rem: r.rem, cost: r.rem * r.cps,
  }));
}

interface Matched { b: BrokerLot; a: AppBuy }

/** 依序用越來越寬鬆的條件把券商批次對到 app 的買入：委託書號 → 同日同股數 → 同股數同價 → 同日同價 → 同股數（日期最近） */
function matchLots(brokerLots: BrokerLot[], app: AppBuy[]): { pairs: Matched[]; missing: BrokerLot[]; extra: AppBuy[] } {
  const freeB = new Set(brokerLots.map((_, i) => i));
  const freeA = new Set(app.map((_, i) => i));
  const pairs: Matched[] = [];
  const days = (x: string, y: string) => Math.abs(Date.parse(x) - Date.parse(y)) / 86400000;
  const tryPass = (ok: (b: BrokerLot, a: AppBuy) => boolean, nearest = false) => {
    for (const bi of [...freeB]) {
      const b = brokerLots[bi];
      let best = -1;
      for (const ai of freeA) {
        const a = app[ai];
        if (!ok(b, a)) continue;
        if (best < 0 || (nearest && days(a.date, b.date) < days(app[best].date, b.date))) best = ai;
        if (!nearest) break;
      }
      if (best >= 0) {
        pairs.push({ b, a: app[best] });
        freeB.delete(bi);
        freeA.delete(best);
      }
    }
  };
  tryPass((b, a) => !!b.orderNo && a.notes.includes(`委託書:${b.orderNo}`));
  tryPass((b, a) => a.date === b.date && a.rem === b.shares);
  tryPass((b, a) => a.rem === b.shares && Math.abs(a.price - b.price) < PRICE_EPS);
  tryPass((b, a) => a.date === b.date && Math.abs(a.price - b.price) < PRICE_EPS);
  tryPass((b, a) => a.rem === b.shares, true);
  return { pairs, missing: [...freeB].map(i => brokerLots[i]), extra: [...freeA].map(i => app[i]) };
}

/** 產生對帳計畫（唯讀） */
export async function buildReconcilePlan(db: DbExecutor, csv: BrokerCsv): Promise<ReconcilePlan> {
  const stocks = await db.all<StockRow>('SELECT code, name FROM stocks');
  const nameOf = new Map(stocks.map(s => [s.code, s.name]));
  const open = await loadOpenBuys(db);
  const byCode = new Map<string, AppBuy[]>();
  for (const a of open) byCode.set(a.code, [...(byCode.get(a.code) ?? []), a]);
  const appShares = (code: string) => (byCode.get(code) ?? []).reduce((s, a) => s + a.rem, 0);
  const appCost = (code: string) => (byCode.get(code) ?? []).reduce((s, a) => s + a.cost, 0);

  const plan: ReconcilePlan = { kind: csv.kind, actions: [], stocks: [], notes: [], skipped: [...csv.skipped], unresolved: [] };
  const unresolved = new Set<string>();

  // ── 彙總：只能比股數與總成本 ─────────────────────────────
  if (csv.kind === 'summary') {
    const seen = new Set<string>();
    for (const r of csv.rows) {
      const s = resolveStock(r.name, stocks);
      if (!s) { unresolved.add(r.name); plan.stocks.push({ stockCode: null, name: r.name, brokerShares: r.shares, appShares: 0, brokerCost: r.cost, appCost: 0, ok: false }); continue; }
      seen.add(s.code);
      const aS = appShares(s.code), aC = appCost(s.code);
      const ok = aS === r.shares && Math.abs(aC - r.cost) <= Math.max(5, r.cost * 0.0005);
      plan.stocks.push({ stockCode: s.code, name: s.name, brokerShares: r.shares, appShares: aS, brokerCost: r.cost, appCost: Math.round(aC), ok });
      if (aS !== r.shares) plan.notes.push(`${s.name}（${s.code}）：券商 ${fmt(r.shares)} 股，app ${fmt(aS)} 股`);
      else if (!ok) plan.notes.push(`${s.name}（${s.code}）：股數相同，但券商成本 ${fmt(r.cost)}、app 成本 ${fmt(Math.round(aC))}（差 ${fmt(Math.round(aC - r.cost))}）`);
    }
    for (const [code, lots] of byCode) {
      if (seen.has(code)) continue;
      plan.stocks.push({ stockCode: code, name: nameOf.get(code) ?? code, brokerShares: 0, appShares: appShares(code), brokerCost: 0, appCost: Math.round(appCost(code)), ok: false });
      plan.notes.push(`${nameOf.get(code) ?? code}（${code}）：app 有持股 ${fmt(lots.reduce((s, a) => s + a.rem, 0))} 股，但券商彙總沒有這檔`);
    }
    plan.unresolved = [...unresolved];
    plan.notes.push('彙總沒有買入日期，無法逐批修正；若有差異，請改上傳「未實現明細」（逐批）CSV，才能一項一項修正。');
    return plan;
  }

  // ── 逐批明細 ─────────────────────────────────────────────
  const feeCfg = await getFeeConfig(db);
  const lotsByCode = new Map<string, BrokerLot[]>();
  for (const l of csv.rows) {
    const s = resolveStock(l.name, stocks);
    if (!s) { unresolved.add(l.name); continue; }
    lotsByCode.set(s.code, [...(lotsByCode.get(s.code) ?? []), l]);
  }

  const allMissing: { code: string; b: BrokerLot }[] = [];
  const allExtra: AppBuy[] = [];
  const touched = new Set<string>();

  for (const [code, brokerLots] of lotsByCode) {
    const name = nameOf.get(code) ?? code;
    const { pairs, missing, extra } = matchLots(brokerLots, byCode.get(code) ?? []);
    for (const { b, a } of pairs) {
      const targetFee = brokerFeeOf(b) ?? calcBrokerage(Math.round(b.shares * b.price), feeCfg.brokerageRate, feeCfg.discount, feeCfg.minFee);
      const partial = a.orig !== a.rem;
      const details: string[] = [];
      const patch: NonNullable<ReconcileAction['patch']> = { orderNo: b.orderNo || undefined };
      if (a.date !== b.date) { details.push(`買入日期 ${a.date} → ${b.date}`); patch.date = b.date; }
      if (Math.abs(a.price - b.price) >= PRICE_EPS) { details.push(`成交價 ${fmt(a.price)} → ${fmt(b.price)}`); patch.price = b.price; }
      if (a.rem !== b.shares && !partial) { details.push(`股數 ${fmt(a.rem)} → ${fmt(b.shares)}`); patch.shares = b.shares; }
      if (a.fee !== targetFee) { details.push(`手續費 ${fmt(a.fee)} → ${fmt(targetFee)}`); patch.fee = targetFee; }
      if (details.length === 0) continue;
      if (partial) {
        plan.notes.push(`${name} ${a.date}：這批已被部分賣出（原 ${fmt(a.orig)} 股、剩 ${fmt(a.rem)} 股），與券商有差異（${details.join('、')}），不自動修正，請自行確認。`);
        continue;
      }
      touched.add(code);
      plan.actions.push({
        id: `upd:${a.id}`, kind: 'updateBuy', stockCode: code, stockName: name, txnId: a.id,
        title: `${name} ${b.date} 買入 ${fmt(b.shares)} 股：修正這筆交易`, details, defaultChecked: true, patch,
      });
    }
    for (const b of missing) allMissing.push({ code, b });
    for (const a of extra) allExtra.push(a);
  }

  // app 有持股、但券商明細完全沒有這檔 → 也列入「app 多出」
  for (const [code, lots] of byCode) if (!lotsByCode.has(code)) for (const a of lots) allExtra.push(a);

  // 跨股票配對：券商有、app 這檔沒有，而 app 在別檔有同日同股數（或股數相同、價格相近）的買入 → 多半是記錯檔
  const extraLeft = [...allExtra];
  for (const { code, b } of allMissing) {
    const name = nameOf.get(code) ?? code;
    const movable = (a: AppBuy) => a.code !== code && a.orig === a.rem && a.rem === b.shares;
    const sameDay = extraLeft.findIndex(a => movable(a) && a.date === b.date);
    const idx = sameDay >= 0 ? sameDay : extraLeft.findIndex(a => movable(a) && Math.abs(a.price - b.price) <= b.price * 0.05);
    const targetFee = brokerFeeOf(b) ?? calcBrokerage(Math.round(b.shares * b.price), feeCfg.brokerageRate, feeCfg.discount, feeCfg.minFee);
    if (idx >= 0) {
      const a = extraLeft.splice(idx, 1)[0];
      const details = [`股票 ${nameOf.get(a.code) ?? a.code}（${a.code}） → ${name}（${code}）`];
      const patch: NonNullable<ReconcileAction['patch']> = { stockCode: code, orderNo: b.orderNo || undefined };
      if (a.date !== b.date) { details.push(`買入日期 ${a.date} → ${b.date}`); patch.date = b.date; }
      if (Math.abs(a.price - b.price) >= PRICE_EPS) { details.push(`成交價 ${fmt(a.price)} → ${fmt(b.price)}`); patch.price = b.price; }
      if (a.fee !== targetFee) { details.push(`手續費 ${fmt(a.fee)} → ${fmt(targetFee)}`); patch.fee = targetFee; }
      touched.add(code); touched.add(a.code);
      plan.actions.push({
        id: `mov:${a.id}`, kind: 'moveBuy', stockCode: code, stockName: name, txnId: a.id,
        title: `${a.date} 買入 ${fmt(a.shares)} 股：看起來記錯檔，移到 ${name}`, details, defaultChecked: true, patch,
      });
    } else {
      touched.add(code);
      plan.actions.push({
        id: `add:${code}:${b.orderNo || `${b.date}:${b.shares}`}`, kind: 'addBuy', stockCode: code, stockName: name,
        title: `${name} ${b.date} 買入 ${fmt(b.shares)} 股：app 沒有這筆，新增`,
        details: [`成交價 ${fmt(b.price)}、手續費 ${fmt(targetFee)}、付出成本 ${fmt(b.cost)}${b.orderNo ? `、委託書 ${b.orderNo}` : ''}`],
        defaultChecked: true,
        add: { date: b.date, shares: b.shares, price: b.price, fee: targetFee, orderNo: b.orderNo },
      });
    }
  }
  for (const a of extraLeft) {
    plan.notes.push(`${nameOf.get(a.code) ?? a.code}（${a.code}）${a.date} 買入 ${fmt(a.rem)} 股 @${fmt(a.price)}：app 有這批、券商明細沒有（可能已賣出、記錯股票或多記），不自動處理，請自行確認。`);
  }

  // ── 配息連帶檢查：修正後，自動同步的配息股數是否還對得上當天持股 ──
  // 不只看這次動到的股票：先前買入已修正、但配息沒處理的，下次對帳仍要提醒
  const dividendScope = new Set([...touched, ...lotsByCode.keys()]);
  if (dividendScope.size > 0) {
    const codes = [...dividendScope];
    const ph = codes.map(() => '?').join(',');
    const txns = await db.all<{ id: number; stock_code: string; type: string; date: string; shares: number; total: number | null; notes: string | null; amount: number }>(
      `SELECT id, stock_code, type, date, shares, net_amount AS amount, notes, 0 AS total
       FROM transactions WHERE stock_code IN (${ph}) AND type IN ('BUY','SELL','DIVIDEND')`, codes);
    // 虛擬套用所有修正
    const moved = new Map<number, ReconcileAction>();
    for (const act of plan.actions) if (act.txnId != null) moved.set(act.txnId, act);
    const ledger: { code: string; type: string; date: string; shares: number }[] = [];
    for (const t of txns) {
      if (t.type === 'DIVIDEND') continue;
      const act = moved.get(t.id);
      ledger.push({ code: act?.patch?.stockCode ?? t.stock_code, type: t.type, date: act?.patch?.date ?? t.date, shares: act?.patch?.shares ?? t.shares });
    }
    // 被移進來的買入可能原本屬於其他股票（不在 txns 查詢範圍內）
    for (const act of plan.actions) {
      if (act.kind === 'moveBuy' && act.txnId != null && !txns.some(t => t.id === act.txnId)) {
        const a = open.find(x => x.id === act.txnId)!;
        ledger.push({ code: act.patch!.stockCode!, type: 'BUY', date: act.patch?.date ?? a.date, shares: act.patch?.shares ?? a.shares });
      }
      if (act.kind === 'addBuy') ledger.push({ code: act.stockCode, type: 'BUY', date: act.add!.date, shares: act.add!.shares });
    }
    for (const t of txns.filter(x => x.type === 'DIVIDEND')) {
      const expected = ledger.filter(l => l.code === t.stock_code && l.date <= t.date)
        .reduce((s, l) => s + (l.type === 'BUY' ? l.shares : -l.shares), 0);
      if (Math.abs(expected - t.shares) < 0.0001) continue;
      const name = nameOf.get(t.stock_code) ?? t.stock_code;
      const auto = (t.notes ?? '').includes('自動同步');
      if (!auto) {
        plan.notes.push(`${name} ${t.date} 的配息是手動輸入的（記 ${fmt(t.shares)} 股，修正後當天持股 ${fmt(expected)} 股），不會自動處理，請自行確認。`);
        continue;
      }
      plan.actions.push({
        id: `del:${t.id}`, kind: 'deleteDividend', stockCode: t.stock_code, stockName: name, txnId: t.id,
        title: `${name} ${t.date} 配息：股數對不上，刪除後重新同步`,
        details: [`記錄 ${fmt(t.shares)} 股（${fmt(t.amount)} 元），修正後當天實際持股 ${fmt(expected)} 股`, '刪除後，到「交易紀錄 → 🌾 記錄配息」重新同步，會用正確的股數重新算入'],
        defaultChecked: true,
      });
    }
  }

  // ── 每檔彙整（修正前）──
  for (const [code, lots] of lotsByCode) {
    const bs = lots.reduce((s, l) => s + l.shares, 0), bc = lots.reduce((s, l) => s + l.cost, 0);
    const aS = appShares(code), aC = appCost(code);
    plan.stocks.push({ stockCode: code, name: nameOf.get(code) ?? code, brokerShares: bs, appShares: aS, brokerCost: bc, appCost: Math.round(aC), ok: aS === bs && Math.abs(aC - bc) <= Math.max(5, bc * 0.0005) });
  }
  for (const [code] of byCode) {
    if (lotsByCode.has(code)) continue;
    plan.stocks.push({ stockCode: code, name: nameOf.get(code) ?? code, brokerShares: 0, appShares: appShares(code), brokerCost: 0, appCost: Math.round(appCost(code)), ok: false });
  }
  plan.unresolved = [...unresolved];
  return plan;
}

/** 套用使用者勾選的修正：同一筆寫入交易，最後整本重建 FIFO；呼叫端應先備份 */
export async function applyReconcile(db: Db, csv: BrokerCsv, selectedIds: string[]): Promise<{ applied: number; ignored: string[] }> {
  const plan = await buildReconcilePlan(db, csv);
  const want = new Set(selectedIds);
  const chosen = plan.actions.filter(a => want.has(a.id));
  const known = new Set(plan.actions.map(a => a.id));
  const ignored = selectedIds.filter(id => !known.has(id));
  if (chosen.length === 0) return { applied: 0, ignored };

  await db.transaction(async tx => {
    for (const act of chosen) {
      if (act.kind === 'deleteDividend') {
        await tx.run("DELETE FROM transactions WHERE id = ? AND type = 'DIVIDEND'", [act.txnId!]);
      } else if (act.kind === 'addBuy') {
        const x = act.add!;
        await insertTransaction(tx, {
          stockCode: act.stockCode, type: 'BUY', date: x.date, shares: x.shares, pricePerShare: x.price,
          brokerageFee: x.fee, transactionTax: 0, netAmount: -(x.shares * x.price + x.fee),
          notes: `券商CSV對帳${x.orderNo ? ` 委託書:${x.orderNo}` : ''}`,
        });
      } else {
        const cur = await tx.get<{ stock_code: string; date: string; shares: number; price_per_share: number; brokerage_fee: number; notes: string | null }>(
          "SELECT stock_code, date, shares, price_per_share, brokerage_fee, notes FROM transactions WHERE id = ? AND type = 'BUY'", [act.txnId!]);
        if (!cur) throw new Error(`找不到交易 #${act.txnId}，資料可能已被修改，請重新對帳`);
        const p = act.patch!;
        const code = p.stockCode ?? cur.stock_code;
        const date = p.date ?? cur.date;
        const shares = p.shares ?? cur.shares;
        const price = p.price ?? cur.price_per_share;
        const fee = p.fee ?? cur.brokerage_fee;
        const tag = p.orderNo && !(cur.notes ?? '').includes(`委託書:${p.orderNo}`) ? `委託書:${p.orderNo}` : '';
        const notes = [cur.notes ?? '', tag].filter(Boolean).join(' ') || null;
        await tx.run(
          'UPDATE transactions SET stock_code = ?, date = ?, shares = ?, price_per_share = ?, brokerage_fee = ?, net_amount = ?, notes = ? WHERE id = ?',
          [code, date, shares, price, fee, -(shares * price + fee), notes, act.txnId!]);
      }
    }
    await rebuildLedger(tx);
  });
  return { applied: chosen.length, ignored };
}
