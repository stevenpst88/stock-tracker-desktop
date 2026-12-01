// 執行：node --experimental-strip-types scripts/test-db-core.mts （Node 22）
// 共用核心（server/）在兩個 adapter 上的行為：node:sqlite（桌面）與 @libsql/client（網頁，本機 file: DB）。
// 只使用假資料，所有檔案放在暫存資料夾，結束後刪除；不連任何遠端 Turso。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { createSqliteDb } from '../server/db/sqliteAdapter.ts';
import { createLibsqlDb } from '../server/db/libsqlAdapter.ts';
import { initSchema, MIGRATIONS } from '../server/db/migrate.ts';
import type { Db, DbExecutor } from '../server/db/types.ts';
import { addStock, deleteStock, listStocks, updateStockMeta } from '../server/services/stocks.ts';
import {
  addTransaction, calcFeesForInput, deleteTransaction, importDividends, listTransactions, updateTransaction,
} from '../server/services/transactions.ts';
import { getLotsForStock, getRealizedPnl, getYearlyPnl, processSell } from '../server/services/fifo.ts';
import { PriceService } from '../server/services/prices.ts';
import { buildPortfolioSummary } from '../server/services/portfolio.ts';
import { runRulesCheck } from '../server/services/rules.ts';
import { getSetting, setSetting } from '../server/services/settings.ts';
import { buildExport, importTables } from '../server/services/dataPortability.ts';
import type { IPriceProvider } from '../server/providers/IPriceProvider.ts';
import type { AddTransactionInput, QuoteData } from '../shared/types.ts';

const baseTmp = process.env.TEST_TMPDIR ?? os.tmpdir();
const dir = fs.mkdtempSync(path.join(baseTmp, 'stock-tracker-dbcore-'));
let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

let seq = 0;
type Kind = 'sqlite' | 'libsql';
const KINDS: Kind[] = ['sqlite', 'libsql'];

function newDb(kind: Kind, file = path.join(dir, `db-${++seq}.db`)): Db {
  if (kind === 'sqlite') {
    const raw = new DatabaseSync(file);
    raw.exec('PRAGMA foreign_keys = ON;');
    return createSqliteDb(raw);
  }
  return createLibsqlDb({ url: `file:${file}` });
}

async function freshDb(kind: Kind): Promise<Db> {
  const db = newDb(kind);
  await initSchema(db, () => {});
  return db;
}

/** 假價格來源：TEST 代號一律回 price=0（＝抓不到價 → 以成本估算），數字可預期 */
const fakeProvider: IPriceProvider = {
  name: 'fake',
  async fetchQuote(code: string): Promise<QuoteData> {
    return { stockCode: code, price: 0, changeAbs: 0, changePct: 0, volume: 0, fetchedAt: new Date().toISOString(), isDelayed: true };
  },
  async fetchQuotes(codes: string[]) { return Promise.all(codes.map(c => this.fetchQuote(c))); },
  async fetchHistory() { return []; },
  async fetchDividends() { return []; },
};

function buy(code: string, date: string, shares: number, price: number, fee = 20): AddTransactionInput {
  return { stockCode: code, type: 'BUY', date, shares, pricePerShare: price, brokerageFee: fee, transactionTax: 0 };
}
function sell(code: string, date: string, shares: number, price: number, fee = 20, tax = 10): AddTransactionInput {
  return { stockCode: code, type: 'SELL', date, shares, pricePerShare: price, brokerageFee: fee, transactionTax: tax };
}

async function lotState(db: DbExecutor, code: string): Promise<number[]> {
  return (await getLotsForStock(db, code)).map(l => l.remainingShares);
}
async function count(db: DbExecutor, table: string): Promise<number> {
  return Number((await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n);
}

try {
  for (const kind of KINDS) {
    await test(`[${kind}] adapter basics: all/get/run/exec + transaction commit/rollback`, async () => {
      const db = newDb(kind);
      await db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT, n REAL); CREATE TABLE u (x INTEGER);');
      const r1 = await db.run('INSERT INTO t (v, n) VALUES (?, ?)', ['a', 1.5]);
      assert.equal(r1.changes, 1);
      assert.equal(r1.lastInsertRowid, 1);
      await db.run('INSERT INTO t (v, n) VALUES (?, ?)', ['b', null]);
      assert.deepEqual(await db.all('SELECT id, v, n FROM t ORDER BY id'), [{ id: 1, v: 'a', n: 1.5 }, { id: 2, v: 'b', n: null }]);
      assert.deepEqual(await db.get('SELECT v FROM t WHERE id = ?', [2]), { v: 'b' });
      assert.equal(await db.get('SELECT v FROM t WHERE id = ?', [99]), undefined);
      assert.equal(typeof (await db.get<{ id: number }>('SELECT id FROM t LIMIT 1'))!.id, 'number');

      const out = await db.transaction(async tx => {
        await tx.run('INSERT INTO t (v) VALUES (?)', ['c']);
        return (await tx.get<{ n: number }>('SELECT COUNT(*) AS n FROM t'))!.n;
      });
      assert.equal(out, 3);
      await assert.rejects(db.transaction(async tx => {
        await tx.run('INSERT INTO t (v) VALUES (?)', ['d']);
        throw new Error('boom');
      }), /boom/);
      assert.equal(await count(db, 't'), 3, 'rolled back');
      // 交易結束後還能繼續用
      const upd = await db.run('UPDATE t SET v = ? WHERE id > ?', ['z', 1]);
      assert.equal(upd.changes, 2);
      await db.close();
    });

    await test(`[${kind}] initSchema: tables + migration flags, idempotent`, async () => {
      const db = newDb(kind);
      const applied = await initSchema(db, () => {});
      assert.deepEqual(applied, MIGRATIONS.map(m => m.key));
      for (const m of MIGRATIONS) assert.ok(await getSetting(db, m.key), m.key);
      assert.equal(await getSetting(db, 'migration_v3_radar_defaults'), 'skipped');
      assert.equal(await getSetting(db, 'brokerage_fee_rate'), '0.001425');
      assert.deepEqual(await initSchema(db, () => {}), [], 'second run applies nothing');
      const tables = (await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite%'")).map(r => r.name);
      assert.equal(tables.length, 13, tables.join(','));
      await db.close();
    });

    await test(`[${kind}] migrations v2/v4/v5 run on a legacy DB`, async () => {
      const file = path.join(dir, `legacy-${kind}.db`);
      // 舊版 DB：stocks 沒有 category/industry、BUY net_amount 舊算法、target_shares 單位為張
      const legacy = new DatabaseSync(file);
      legacy.exec(`
        CREATE TABLE stocks (code TEXT PRIMARY KEY, name TEXT NOT NULL, market TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'TWD', created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO stocks(code, name, market) VALUES ('TEST1', '測試一', 'TWSE');
      `);
      legacy.close();
      const db = newDb(kind, file);
      await db.exec(`
        CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, stock_code TEXT NOT NULL, type TEXT NOT NULL, date TEXT NOT NULL, shares REAL NOT NULL, price_per_share REAL NOT NULL, brokerage_fee REAL NOT NULL DEFAULT 0, transaction_tax REAL NOT NULL DEFAULT 0, net_amount REAL NOT NULL, notes TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        INSERT INTO transactions(stock_code, type, date, shares, price_per_share, brokerage_fee, net_amount) VALUES ('TEST1','BUY','2020-01-01',1000,10,20,-9980);
        CREATE TABLE radar_stocks (id INTEGER PRIMARY KEY AUTOINCREMENT, stock_code TEXT NOT NULL, stock_name TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'TWSE', buy_at REAL, stop_loss REAL, target_shares INTEGER, note TEXT, remark TEXT, is_holding INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        INSERT INTO radar_stocks(stock_code, stock_name, target_shares) VALUES ('TEST1','測試一',2);
      `);
      await initSchema(db, () => {});
      assert.equal((await db.get<{ net_amount: number }>('SELECT net_amount FROM transactions'))!.net_amount, -10020);
      assert.equal((await db.get<{ target_shares: number }>('SELECT target_shares FROM radar_stocks'))!.target_shares, 2000);
      const st = await updateStockMeta(db, { code: 'TEST1', category: 'holding', industry: ' 測試業 ' });
      assert.equal(st.category, 'holding');
      assert.equal(st.industry, '測試業');
      // 再跑一次不會重複 ×1000
      await initSchema(db, () => {});
      assert.equal((await db.get<{ target_shares: number }>('SELECT target_shares FROM radar_stocks'))!.target_shares, 2000);
      await db.close();
    });

    await test(`[${kind}] FIFO: buy/sell/update/delete, rollback on insufficient shares`, async () => {
      const db = await freshDb(kind);
      await addStock(db, { code: 'TEST1', name: '測試一', market: 'TWSE' });
      const b1 = await addTransaction(db, buy('TEST1', '2020-01-02', 1000, 10));
      const b2 = await addTransaction(db, buy('TEST1', '2020-02-02', 1000, 20));
      assert.deepEqual(await lotState(db, 'TEST1'), [1000, 1000]);

      const s1 = await addTransaction(db, sell('TEST1', '2020-03-02', 1500, 30));
      assert.deepEqual(await lotState(db, 'TEST1'), [0, 500]);
      const pnl = await getRealizedPnl(db, 'TEST1');
      assert.equal(pnl.length, 2);
      assert.equal(pnl.reduce((s, r) => s + r.sharesSold, 0), 1500);
      // lot1 成本 (10000+20)/1000=10.02；lot2 (20000+20)/1000=20.02；費用 30 依股數比例分攤
      const net = pnl.reduce((s, r) => s + r.netProfit, 0);
      assert.ok(Math.abs(net - ((30 - 10.02) * 1000 + (30 - 20.02) * 500 - 30)) < 1e-6, String(net));

      // 庫存不足 → 整筆回滾（交易紀錄也不留）
      const before = await count(db, 'transactions');
      await assert.rejects(addTransaction(db, sell('TEST1', '2020-04-01', 600, 30)), /庫存不足/);
      assert.equal(await count(db, 'transactions'), before);
      assert.deepEqual(await lotState(db, 'TEST1'), [0, 500]);

      // 已部分賣出的買入不能改、不能刪
      await assert.rejects(updateTransaction(db, b1, buy('TEST1', '2020-01-02', 900, 10)), /已部分賣出/);
      await assert.rejects(deleteTransaction(db, b1), /已部分賣出/);

      // 修改賣出：還原後依新股數重算
      await updateTransaction(db, s1, sell('TEST1', '2020-03-02', 1200, 30));
      assert.deepEqual(await lotState(db, 'TEST1'), [0, 800]);
      // 刪除賣出：批次全數還原
      await deleteTransaction(db, s1);
      assert.deepEqual(await lotState(db, 'TEST1'), [1000, 1000]);
      assert.equal(await count(db, 'realized_pnl'), 0);
      // 刪除買入（未消耗）
      await deleteTransaction(db, b2);
      assert.deepEqual(await lotState(db, 'TEST1'), [1000]);
      await deleteTransaction(db, 99999); // 不存在：靜默略過

      // 仍有交易的股票不能刪（不依賴外鍵）
      await assert.rejects(deleteStock(db, 'TEST1'), /仍有交易紀錄/);
      await addStock(db, { code: 'TEST9', name: '測試九', market: 'ETF' });
      await deleteStock(db, 'TEST9');
      assert.deepEqual((await listStocks(db)).map(s => s.code), ['TEST1']);

      // 費用試算＋配息匯入＋年度彙總
      const fees = await calcFeesForInput(db, { type: 'SELL', shares: 1000, pricePerShare: 100 });
      assert.deepEqual(fees, { brokerageFee: 142, transactionTax: 300, netAmount: 100000 - 142 - 300 });
      await importDividends(db, [{ stockCode: 'TEST1', stockName: '測試一', date: '2020-08-01', perShare: 1.5, sharesHeld: 1000, total: 1500 }]);
      const divs = await listTransactions(db, { type: 'DIVIDEND' });
      assert.equal(divs.length, 1);
      assert.equal(divs[0].notes, '自動同步');
      const yearly = await getYearlyPnl(db);
      assert.equal(yearly[0].year, 2020);
      assert.equal(yearly[0].dividendIncome, 1500);
      await db.close();
    });

    await test(`[${kind}] concurrent sells on one Db never over-consume lots`, async () => {
      const db = await freshDb(kind);
      await addStock(db, { code: 'TEST1', name: '測試一', market: 'TWSE' });
      await addTransaction(db, buy('TEST1', '2020-01-02', 1000, 10));
      await addTransaction(db, buy('TEST1', '2020-01-03', 1000, 10));
      // 5 筆同時賣 600 股，只有 2000 股 → 恰好 3 筆成功
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, (_, i) => addTransaction(db, sell('TEST1', `2020-02-0${i + 1}`, 600, 12))),
      );
      const ok = results.filter(r => r.status === 'fulfilled').length;
      const failed = results.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
      assert.equal(ok, 3);
      for (const f of failed) assert.match(String(f.reason?.message), /庫存不足/);
      assert.deepEqual(await lotState(db, 'TEST1'), [0, 200]);
      assert.equal((await getRealizedPnl(db, 'TEST1')).reduce((s, r) => s + r.sharesSold, 0), 1800);
      assert.equal((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE type='SELL'"))!.n, 3);
      await db.close();
    });

    await test(`[${kind}] processSell guard: lot changed after read → rollback`, async () => {
      const db = await freshDb(kind);
      await addStock(db, { code: 'TEST1', name: '測試一', market: 'TWSE' });
      await addTransaction(db, buy('TEST1', '2020-01-02', 1000, 10));
      // 模擬「讀完 lots 之後，別人把批次消耗掉」：在 SELECT 回傳前偷偷把 remaining 改成 0
      await assert.rejects(db.transaction(async tx => {
        const sneaky: DbExecutor = {
          ...tx,
          all: async <T,>(sql: string, params?: readonly (string | number | bigint | null | Uint8Array)[]) => {
            const rows = await tx.all<T>(sql, params);
            if (/FROM fifo_lots/.test(sql)) await tx.run('UPDATE fifo_lots SET remaining_shares = 0');
            return rows;
          },
        };
        await processSell(sneaky, 999, 'TEST1', '2020-02-01', 500, 12, 0, 0);
      }), /已被其他交易變動/);
      assert.deepEqual(await lotState(db, 'TEST1'), [1000], 'rolled back');
      await db.close();
    });

    await test(`[${kind}] portfolio summary + rules check (fake prices → cost fallback)`, async () => {
      const db = await freshDb(kind);
      const ps = new PriceService(db, fakeProvider);
      await addStock(db, { code: 'TEST1', name: '測試一', market: 'TWSE' });
      await addStock(db, { code: 'TEST2', name: '測試二', market: 'ETF' });
      await updateStockMeta(db, { code: 'TEST1', category: 'holding', industry: '測試業' });
      await addTransaction(db, buy('TEST1', '2020-01-02', 1000, 10, 0));
      await addTransaction(db, buy('TEST2', '2020-01-02', 2000, 5, 0));
      const sum = await buildPortfolioSummary(db, ps);
      assert.equal(sum.holdings.length, 2);
      assert.equal(sum.totalCost, 20000);
      assert.ok(sum.holdings.every(h => h.priceIsFallback));
      await setSetting(db, 'rules_holding_cash_twd', '40000');
      const rules = await runRulesCheck(db, ps);
      assert.equal(rules.cashConfigured, true);
      await db.close();
    });
  }

  await test('[libsql] two instances (worker threads) selling concurrently on the same file', async () => {
    // 每個 worker 有自己的 libsql client 與執行緒，等同兩個 serverless instance 打同一顆 DB。
    // （同一執行緒裡開兩個本機 client 搶鎖不是有效模擬：本機驅動是同步的，busy 等待會卡住整條執行緒。）
    const file = path.join(dir, 'shared-libsql.db');
    const setup = newDb('libsql', file);
    await setup.exec('PRAGMA journal_mode = WAL');
    await initSchema(setup, () => {});
    await addStock(setup, { code: 'TEST1', name: '測試一', market: 'TWSE' });
    await addTransaction(setup, buy('TEST1', '2020-01-02', 1000, 10));
    await addTransaction(setup, buy('TEST1', '2020-01-03', 1000, 10));
    await setup.close();

    const runWorker = (tag: string) => new Promise<Array<{ ok: boolean; error?: string }>>((resolve, reject) => {
      const w = new Worker(new URL('./lib/concurrent-sell-worker.mts', import.meta.url), {
        workerData: { file, count: 4, shares: 300, tag },
      });
      w.once('message', resolve);
      w.once('error', reject);
    });
    // 2 個 instance × 4 筆 × 300 股 = 2400 股，庫存只有 2000 → 恰好 6 筆成功
    const all = (await Promise.all([runWorker('A'), runWorker('B')])).flat();
    const ok = all.filter(r => r.ok).length;
    const errs = all.filter(r => !r.ok).map(r => r.error!);
    assert.equal(ok, 6, errs.join(' | '));
    for (const e of errs) assert.match(e, /庫存不足/);

    const db = newDb('libsql', file);
    assert.deepEqual(await lotState(db, 'TEST1'), [0, 200]);
    assert.equal((await getRealizedPnl(db, 'TEST1')).reduce((s, r) => s + r.sharesSold, 0), 1800);
    assert.equal((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE type='SELL'"))!.n, 6);
    assert.equal((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM fifo_lots WHERE remaining_shares < 0'))!.n, 0);
    await db.close();
  });

  await test('export from libsql → import into sqlite: identical tables', async () => {
    const src = await freshDb('libsql');
    await addStock(src, { code: 'TEST1', name: '測試一', market: 'TWSE' });
    await updateStockMeta(src, { code: 'TEST1', category: 'experiment', industry: null });
    await addTransaction(src, buy('TEST1', '2020-01-02', 1000, 10));
    await addTransaction(src, sell('TEST1', '2020-03-02', 400, 12));
    await setSetting(src, 'rules_holding_cash_twd', '123');
    const exp = await buildExport(src);
    assert.ok(!Object.keys(exp.tables).some(t => t.startsWith('sqlite_') || t.startsWith('libsql_')));

    const dst = await freshDb('sqlite');
    await addStock(dst, { code: 'TEST9', name: '會被取代', market: 'OTC' });
    const res = await importTables(dst, JSON.parse(JSON.stringify(exp.tables)));
    assert.deepEqual(res.skipped, []);
    assert.deepEqual(res.warnings, []);
    for (const t of ['stocks', 'transactions', 'fifo_lots', 'realized_pnl']) {
      assert.deepEqual(await dst.all(`SELECT * FROM ${t} ORDER BY 1`), await src.all(`SELECT * FROM ${t} ORDER BY 1`), t);
    }
    assert.equal(await getSetting(dst, 'rules_holding_cash_twd'), '123');
    // 匯入後 FIFO 仍可繼續運作
    await addTransaction(dst, sell('TEST1', '2020-04-02', 600, 12));
    assert.deepEqual(await lotState(dst, 'TEST1'), [0]);
    await src.close();
    await dst.close();
  });

  console.log(`\n${passed} tests passed`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
