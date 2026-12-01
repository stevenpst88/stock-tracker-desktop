// 執行：node --experimental-strip-types --no-warnings scripts/test-fees.mts （Node 22）
// 手續費折扣／最低手續費、重算現有交易與 FIFO 重建。只用假資料、本機暫存 DB。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteDb } from '../server/db/sqliteAdapter.ts';
import { createLibsqlDb } from '../server/db/libsqlAdapter.ts';
import { initSchema } from '../server/db/migrate.ts';
import type { Db } from '../server/db/types.ts';
import { addStock } from '../server/services/stocks.ts';
import { addTransaction, calcFeesForInput, rebuildLedger } from '../server/services/transactions.ts';
import { calcBrokerage, calcFees, getRealizedPnl } from '../server/services/fifo.ts';
import { setSetting } from '../server/services/settings.ts';
import { applyFeeRecalc, previewFeeRecalc } from '../server/services/fees.ts';

const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR ?? os.tmpdir(), 'stock-tracker-fees-'));
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

await test('calcBrokerage：2.8 折無條件捨去、最低手續費、金額 0 為 0、浮點邊界', () => {
  // 券商實例：鴻海 40 股 @235 = 9,400 → 3 元；聯發科兩筆合計 22 元的其中一種組合也應一致
  assert.equal(calcBrokerage(9400, 0.001425, 0.28), 3);
  assert.equal(calcBrokerage(18590, 0.001425, 0.28), 7);
  assert.equal(calcBrokerage(1000, 0.001425, 0.28, 1), 1, '算出 0.39 → 最低 1 元');
  assert.equal(calcBrokerage(0, 0.001425, 0.28, 20), 0);
  // 0.1425% × 0.28 = 0.000399；100000 × 0.000399 = 39.9 → 39（不可因浮點變成 39.899999 以外的錯誤值）
  assert.equal(calcBrokerage(100000, 0.001425, 0.28), 39);
  // 恰好整數：10000 × 0.001425 × 0.6 = 8.55 → 8；20000 × 0.0015 = 30（浮點常算成 29.999999）
  assert.equal(calcBrokerage(20000, 0.0015, 1), 30);
});

await test('calcFees：預設（不打折）行為與舊版相同', () => {
  assert.deepEqual(calcFees('BUY', 1000, 100, 0.001425, 0.003), { brokerageFee: 142, transactionTax: 0, netAmount: -100142 });
  const s = calcFees('SELL', 1000, 110, 0.001425, 0.003);
  assert.equal(s.brokerageFee, 156);
  assert.equal(s.transactionTax, 330);
});

for (const kind of ['sqlite', 'libsql'] as const) {
  const file = path.join(dir, `${kind}.db`);
  const db: Db = kind === 'sqlite' ? createSqliteDb(new DatabaseSync(file)) : createLibsqlDb({ url: `file:${file}` });
  await initSchema(db, () => {});
  await addStock(db, { code: 'TEST1', name: '測試一', market: 'TWSE' });
  await addStock(db, { code: 'ETF1', name: '測試 ETF', market: 'ETF' });
  const full = async (type: 'BUY' | 'SELL', code: string, shares: number, price: number) =>
    calcFeesForInput(db, { type, shares, pricePerShare: price, stockCode: code });
  const add = async (type: 'BUY' | 'SELL', code: string, date: string, shares: number, price: number, taxOverride?: number) => {
    const f = await full(type, code, shares, price);
    await addTransaction(db, { stockCode: code, type, date, shares, pricePerShare: price, brokerageFee: f.brokerageFee, transactionTax: taxOverride ?? f.transactionTax });
  };
  await add('BUY', 'TEST1', '2026-01-05', 1000, 100);
  await add('BUY', 'TEST1', '2026-02-05', 1000, 120);
  await add('SELL', 'TEST1', '2026-03-05', 1500, 130, 0); // 故意把證交稅記成 0
  await add('BUY', 'ETF1', '2026-01-10', 500, 50);

  await test(`[${kind}] rebuildLedger：手續費不變時重建結果與原本一致`, async () => {
    const lots0 = await db.all('SELECT stock_code, purchase_date, original_shares, remaining_shares, cost_per_share FROM fifo_lots ORDER BY purchase_date, stock_code');
    const pnl0 = (await getRealizedPnl(db)).map(r => [r.sellDate, r.sharesSold, r.netProfit]);
    await db.transaction(tx => rebuildLedger(tx));
    const lots1 = await db.all('SELECT stock_code, purchase_date, original_shares, remaining_shares, cost_per_share FROM fifo_lots ORDER BY purchase_date, stock_code');
    assert.deepEqual(lots1, lots0);
    assert.deepEqual((await getRealizedPnl(db)).map(r => [r.sellDate, r.sharesSold, r.netProfit]), pnl0);
  });

  await test(`[${kind}] 設 2.8 折後：試算、預覽、重算（含已部分賣出的批次）`, async () => {
    await setSetting(db, 'brokerage_discount', '0.28');
    await setSetting(db, 'brokerage_min_fee', '1');
    assert.equal((await full('BUY', 'TEST1', 1000, 100)).brokerageFee, 39);
    const p = await previewFeeRecalc(db);
    assert.equal(p.changes.length, 4);
    assert.ok(p.feeDiff < 0);
    assert.deepEqual(p.taxMismatches.map(t => [t.stockCode, t.recorded, t.expected]), [['TEST1', 0, 585]]);
    const pnlBefore = (await getRealizedPnl(db)).reduce((s, r) => s + r.netProfit, 0);
    const r = await applyFeeRecalc(db);
    assert.equal(r.updated, 4);
    const t = await db.all<{ type: string; brokerage_fee: number; transaction_tax: number; net_amount: number; shares: number; price_per_share: number }>(
      "SELECT type, brokerage_fee, transaction_tax, net_amount, shares, price_per_share FROM transactions WHERE stock_code='TEST1' ORDER BY date");
    assert.deepEqual(t.map(x => x.brokerage_fee), [39, 47, 77]);
    assert.equal(t[2].transaction_tax, 0, '證交稅不自動改');
    assert.equal(t[0].net_amount, -(100000 + 39));
    // FIFO：第一批全部賣出、第二批剩 500 股，成本含新手續費
    const lots = await db.all<{ purchase_date: string; remaining_shares: number; cost_per_share: number }>(
      "SELECT purchase_date, remaining_shares, cost_per_share FROM fifo_lots WHERE stock_code='TEST1' ORDER BY purchase_date");
    assert.deepEqual(lots.map(l => l.remaining_shares), [0, 500]);
    assert.ok(Math.abs(lots[1].cost_per_share - (120000 + 47) / 1000) < 1e-9);
    const pnlAfter = (await getRealizedPnl(db)).reduce((s, r) => s + r.netProfit, 0);
    assert.ok(pnlAfter > pnlBefore, '手續費變少 → 已實現損益變多');
    assert.equal((await previewFeeRecalc(db)).changes.length, 0, '再跑一次沒有變動');
  });
  await db.close();
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} tests passed`);
