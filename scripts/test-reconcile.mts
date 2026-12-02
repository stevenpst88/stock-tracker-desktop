// 執行：node --experimental-strip-types --no-warnings scripts/test-reconcile.mts （Node 22）
// 券商 CSV 解析與對帳。全部假資料；情境仿照實際遇過的錯誤：價格打錯、年份打錯、記錯檔、配息連帶。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteDb } from '../server/db/sqliteAdapter.ts';
import { initSchema } from '../server/db/migrate.ts';
import { addStock } from '../server/services/stocks.ts';
import { addTransaction } from '../server/services/transactions.ts';
import { insertTransaction } from '../server/services/transactions.ts';
import { applyReconcile, buildReconcilePlan } from '../server/services/reconcile.ts';
import { parseBrokerCsv } from '../shared/brokerCsv.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

const LOTS_CSV = `股票名稱,股數,損益,交易別,成交價,市價,付出成本,現值,報酬率,預估損益,成交日期,委託書號
甲公司,20,"7,431",現股,1900.0,2280,"38,015","45,446",19.55%,"7,431",2026/03/05,aaa01
甲公司,5,"2,509",現股,1770.0,2280,"8,853","11,362",28.34%,"2,509",2026/03/31,aaa02
甲公司,15,922,現股,2210.0,2280,"33,163","34,085",2.78%,922,2026/05/19,aaa03
乙ETF,136,100,現股,99.6,98,"13,565","13,300",-1.00%,-265,2026/11/16,bbb01
乙ETF,200,100,現股,34.05,98,"6,811","19,500",1.00%,100,2025/06/18,bbb02
丙ETF,113,0,現股,52.0,49,"5,878","5,525",-6.01%,-353,2026/11/16,ccc01
總預估損益,"9,545",總報酬率,6.48%
總預估現值,"156,791",總成本,"147,246"
總融資金額,0,總利息,0
`;

const SUMMARY_CSV = `股票名稱,股數,總損益,交易別,成交均價,市價,現值,付出成本,預估損益,報酬率,幣別
甲公司,40,"1,000",現股,2000.0,2280,"90,000","80,031","9,969",12.00%,台幣
乙ETF,336,"12,474",現股,60.63,97.9,"32,850","20,376","12,474",61.22%,台幣
丙ETF,113,-353,現股,52.0,48.96,"5,525","5,878",-353,-6.01%,台幣
總預估損益,"109,698",總報酬率,29.22%
`;

await test('解析：逐批明細（引號內逗號、百分比、日期、合計列略過）', () => {
  const r = parseBrokerCsv(LOTS_CSV);
  assert.equal(r.kind, 'lots');
  assert.equal(r.rows.length, 6);
  assert.deepEqual(r.rows[0], { name: '甲公司', shares: 20, price: 1900, cost: 38015, date: '2026-03-05', orderNo: 'aaa01' });
  assert.equal(r.rows[4].date, '2025-06-18');
});

await test('解析：彙總、BOM、CRLF；非現股略過；壞檔給明確錯誤', () => {
  const s = parseBrokerCsv('﻿' + SUMMARY_CSV.replace(/\n/g, '\r\n'));
  assert.equal(s.kind, 'summary');
  assert.deepEqual(s.rows.map(r => [r.name, r.shares, r.cost]), [['甲公司', 40, 80031], ['乙ETF', 336, 20376], ['丙ETF', 113, 5878]]);
  const margin = parseBrokerCsv(LOTS_CSV.replace('丙ETF,113,0,現股', '丙ETF,113,0,融資'));
  assert.equal(margin.rows.length, 5);
  assert.match(margin.skipped[0], /融資/);
  assert.throws(() => parseBrokerCsv('a,b\n1,2'), /看不出/);
  assert.throws(() => parseBrokerCsv('股票名稱,股數\n甲,1'), /缺少欄位/);
});

async function seed() {
  const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR ?? os.tmpdir(), 'stock-tracker-reconcile-'));
  const db = createSqliteDb(new DatabaseSync(path.join(dir, 'r.db')));
  await initSchema(db, () => {});
  await addStock(db, { code: '2330', name: '甲公司', market: 'TWSE' });
  await addStock(db, { code: '0050', name: '乙ETF', market: 'ETF' });
  await addStock(db, { code: '0056', name: '丙ETF', market: 'ETF' });
  const buy = (code: string, date: string, shares: number, price: number, fee: number) =>
    addTransaction(db, { stockCode: code, type: 'BUY', date, shares, pricePerShare: price, brokerageFee: fee, transactionTax: 0 });
  await buy('2330', '2026-03-05', 20, 1990, 15);   // 價格打錯（實際 1900）
  await buy('2330', '2025-03-31', 5, 1770, 12);    // 年份打錯（實際 2026-03-31），手續費也沒打折
  await buy('2330', '2026-05-19', 15, 2210, 13);   // 正確
  await buy('0056', '2025-06-18', 200, 34.19, 2);  // 記錯檔（實際 0050）
  await buy('0050', '2026-11-16', 136, 99.6, 19);  // 正確
  await buy('0056', '2026-11-16', 113, 52, 2);     // 正確
  const div = (code: string, date: string, shares: number, perShare: number, notes = '自動同步') =>
    db.transaction(async tx => { await insertTransaction(tx, { stockCode: code, type: 'DIVIDEND', date, shares, pricePerShare: perShare, brokerageFee: 0, transactionTax: 0, netAmount: shares * perShare, notes }); });
  await div('2330', '2025-06-12', 5, 4.5);     // 當時其實還沒買 → 應作廢
  await div('2330', '2025-12-11', 5, 5);       // 同上
  await div('2330', '2026-03-17', 25, 6);      // 修正後當天只有 20 股 → 應作廢重算
  await div('2330', '2026-06-11', 40, 6);      // 20+5+15=40 → 正確
  await div('2330', '2026-09-16', 99, 7, '手動輸入'); // 手動輸入且對不上 → 只提醒
  return db;
}

await test('逐批對帳：價格打錯、年份打錯、記錯檔，以及配息連帶', async () => {
  const db = await seed();
  const plan = await buildReconcilePlan(db, parseBrokerCsv(LOTS_CSV));
  const by = (kind: string) => plan.actions.filter(a => a.kind === kind);
  assert.equal(plan.kind, 'lots');
  assert.deepEqual(plan.unresolved, []);

  const upd = by('updateBuy').map(a => [a.stockCode, a.patch?.date, a.patch?.price, a.patch?.fee]);
  assert.deepEqual(upd.sort(), [['2330', '2026-03-31', undefined, 3], ['2330', undefined, 1900, undefined]].sort());
  const mov = by('moveBuy');
  assert.equal(mov.length, 1);
  assert.deepEqual([mov[0].stockCode, mov[0].patch?.stockCode, mov[0].patch?.price, mov[0].patch?.fee], ['0050', '0050', 34.05, 1]);
  assert.equal(by('addBuy').length, 0);
  // 只有「修正後當天持股對不上」的自動同步配息會被建議刪除
  assert.deepEqual(by('deleteDividend').map(a => a.details[0].slice(0, 12)).length, 3);
  assert.ok(plan.notes.some(n => n.includes('手動輸入') && n.includes('2026-09-16')));
  assert.ok(plan.actions.every(a => a.defaultChecked));
  // 正確的那幾批不會出現在建議裡
  assert.ok(!plan.actions.some(a => a.title.includes('2026-05-19') || a.title.includes('2026-11-16')));
});

await test('套用：勾選的才改、整本 FIFO 重建、成本與券商一致；再對一次沒有差異', async () => {
  const db = await seed();
  const csv = parseBrokerCsv(LOTS_CSV);
  const plan = await buildReconcilePlan(db, csv);
  // 只勾選「不含配息刪除」的修正
  const ids = plan.actions.filter(a => a.kind !== 'deleteDividend').map(a => a.id);
  const r = await applyReconcile(db, csv, ids);
  assert.equal(r.applied, 3);
  const cost = async (code: string) => (await db.get<{ s: number; c: number }>(
    'SELECT SUM(remaining_shares) s, ROUND(SUM(remaining_shares * cost_per_share)) c FROM fifo_lots WHERE stock_code = ?', [code]))!;
  assert.deepEqual(await cost('2330'), { s: 40, c: 38015 + 8853 + 33163 });
  assert.equal((await cost('0050')).s, 336);
  assert.equal((await cost('0056')).s, 113);
  assert.equal((await db.get<{ n: number }>("SELECT COUNT(*) n FROM transactions WHERE type='DIVIDEND'"))!.n, 5, '沒勾選的配息刪除不會動');
  // 再對一次：只剩配息的建議，買入都已一致（冪等）
  const again = await buildReconcilePlan(db, csv);
  assert.deepEqual(again.actions.filter(a => a.kind !== 'deleteDividend'), []);
  assert.ok(again.actions.every(a => a.kind === 'deleteDividend'));
  // 勾選配息刪除後完全乾淨
  await applyReconcile(db, csv, again.actions.map(a => a.id));
  assert.equal((await buildReconcilePlan(db, csv)).actions.length, 0);
  assert.equal((await db.get<{ n: number }>("SELECT COUNT(*) n FROM transactions WHERE type='DIVIDEND'"))!.n, 2, '剩 2026-06-11 與手動輸入那筆');
  // 已寫入委託書號，下次用它優先配對
  assert.ok((await db.get<{ notes: string }>("SELECT notes FROM transactions WHERE stock_code='2330' AND date='2026-03-31'"))!.notes.includes('委託書:aaa02'));
});

await test('券商有、app 沒有 → 建議新增；app 有、券商沒有 → 只提醒；找不到的股票名稱列出', async () => {
  const db = await seed();
  const csv = parseBrokerCsv(LOTS_CSV + '').rows;
  const extra = parseBrokerCsv(LOTS_CSV.replace('丙ETF,113,0,現股,52.0,49,"5,878","5,525",-6.01%,-353,2026/11/16,ccc01', '丙ETF,50,0,現股,60.0,49,"3,002","2,900",-1%,-1,2026/12/01,ccc09\n神祕股,10,0,現股,10.0,9,"101","90",-1%,-1,2026/12/01,zzz01'));
  const plan = await buildReconcilePlan(db, extra);
  const add = plan.actions.find(a => a.kind === 'addBuy' && a.stockCode === '0056');
  assert.ok(add && add.add?.shares === 50 && add.add.fee === 2, JSON.stringify(add));
  assert.deepEqual(plan.unresolved, ['神祕股']);
  assert.ok(plan.notes.some(n => n.includes('丙ETF') && n.includes('2026-11-16') && n.includes('券商明細沒有')));
  assert.ok(csv.length === 6);
});

await test('已部分賣出的批次不自動修正，只提醒', async () => {
  const db = await seed();
  await addTransaction(db, { stockCode: '2330', type: 'SELL', date: '2026-06-01', shares: 3, pricePerShare: 2200, brokerageFee: 2, transactionTax: 20 });
  // FIFO 先賣最早買入的那批（app 記成 2025-03-31 的 5 股）→ 剩 2 股；券商明細列的是「剩下的 2 股」，日期是 2026-03-31
  const csv = parseBrokerCsv(LOTS_CSV.replace('甲公司,5,"2,509",現股,1770.0,2280,"8,853","11,362",28.34%,"2,509",2026/03/31,aaa02',
    '甲公司,2,"1,000",現股,1770.0,2280,"3,541","4,500",1%,"1,000",2026/03/31,aaa02'));
  const plan = await buildReconcilePlan(db, csv);
  assert.ok(plan.notes.some(n => n.includes('部分賣出') && n.includes('2025-03-31')), plan.notes.join('\n'));
  assert.ok(!plan.actions.some(a => a.txnId != null && a.kind === 'updateBuy' && a.title.includes('2026-03-31')), '不自動改部分賣出的那批');
  assert.ok(!plan.actions.some(a => a.kind === 'addBuy'), '不會因為股數不同就誤新增');
});

await test('彙總：只比股數與總成本、不產生修正動作', async () => {
  const db = await seed();
  const plan = await buildReconcilePlan(db, parseBrokerCsv(SUMMARY_CSV));
  assert.equal(plan.kind, 'summary');
  assert.equal(plan.actions.length, 0);
  const a = plan.stocks.find(s => s.stockCode === '2330')!;
  assert.deepEqual([a.brokerShares, a.appShares, a.ok], [40, 40, false], '股數相同、成本不同');
  assert.equal(plan.stocks.find(s => s.stockCode === '0056')!.ok, false, 'app 0056 多 200 股');
  assert.ok(plan.notes.some(n => n.includes('逐批')));
});

console.log(`\n${passed} tests passed`);
