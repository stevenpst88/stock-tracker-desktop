// 執行：node --experimental-strip-types --no-warnings scripts/test-snapshot.mts （Node 22）
// 拉資料腳本核心：用本機 file: libsql DB 假裝是 Turso，只用假資料；不連遠端。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLibsqlDb } from '../server/db/libsqlAdapter.ts';
import { createSqliteDb } from '../server/db/sqliteAdapter.ts';
import { initSchema } from '../server/db/migrate.ts';
import { addStock } from '../server/services/stocks.ts';
import { addTransaction } from '../server/services/transactions.ts';
import { setSetting } from '../server/services/settings.ts';
import { dumpTables, parseExportJson } from '../server/services/dataPortability.ts';
import { pullSnapshot } from './lib/snapshot.mts';

const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR ?? os.tmpdir(), 'stock-tracker-snapshot-'));
let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

try {
  const srcFile = path.join(dir, 'cloud.db');
  const src = createLibsqlDb({ url: `file:${srcFile}` });
  await initSchema(src, () => {});
  await addStock(src, { code: 'TEST1', name: '測試一', market: 'TWSE' });
  await addTransaction(src, { stockCode: 'TEST1', type: 'BUY', date: '2026-11-03', shares: 2000, pricePerShare: 100, brokerageFee: 285, transactionTax: 0 });
  await addTransaction(src, { stockCode: 'TEST1', type: 'SELL', date: '2026-11-20', shares: 500, pricePerShare: 110, brokerageFee: 78, transactionTax: 165 });
  await setSetting(src, 'rules_holding_cash_twd', '100000');
  const expected = await dumpTables(src);
  await src.close();

  const outDir = path.join(dir, 'snapshots');
  const before = sha(srcFile);

  await test('拉下快照：.db 與來源逐表一致（含 FIFO 批次與已實現損益）', async () => {
    const r = await pullSnapshot({ url: `file:${srcFile}`, outDir, now: new Date('2026-12-02T09:30:00') });
    assert.match(path.basename(r.dbPath), /^stock-tracker-20261202-0930\.db$/);
    assert.equal(r.counts.transactions, 2);
    assert.ok(r.counts.fifo_lots > 0 && r.counts.realized_pnl > 0);
    const local = createSqliteDb(new DatabaseSync(r.dbPath, { readOnly: true }));
    const got = await dumpTables(local);
    await local.close();
    const norm = (t: typeof got) => ({ ...t, settings: [...t.settings].sort((a, b) => String(a.key).localeCompare(String(b.key))) });
    assert.deepEqual(norm(got), norm(expected));
    assert.equal(fs.existsSync(`${r.dbPath}.tmp`), false, '不留暫存檔');
    for (const f of [r.dbPath, r.jsonPath, r.latestDbPath, r.latestJsonPath]) {
      assert.equal(fs.statSync(f).mode & 0o777, 0o600, `${path.basename(f)} 權限應為 600`);
    }
  });

  await test('來源資料庫完全沒被改動（只讀）', async () => {
    assert.equal(sha(srcFile), before);
  });

  await test('JSON 可被 app 匯入功能讀取；latest.* 指向最新一份', async () => {
    const r = await pullSnapshot({ url: `file:${srcFile}`, outDir, now: new Date('2026-12-03T08:00:00') });
    const tables = parseExportJson(fs.readFileSync(r.jsonPath, 'utf8'));
    assert.equal(tables.transactions.length, 2);
    assert.equal(sha(r.latestDbPath), sha(r.dbPath));
    assert.equal(sha(r.latestJsonPath), sha(r.jsonPath));
    const files = fs.readdirSync(outDir).sort();
    assert.deepEqual(files, [
      'latest.db', 'latest.json',
      'stock-tracker-20261202-0930.db', 'stock-tracker-20261202-0930.json',
      'stock-tracker-20261203-0800.db', 'stock-tracker-20261203-0800.json',
    ]);
  });

  await test('連到不是 stock-tracker 的資料庫 → 明確錯誤', async () => {
    const empty = path.join(dir, 'empty.db');
    const e = createLibsqlDb({ url: `file:${empty}` });
    await e.exec('CREATE TABLE other(x)');
    await e.close();
    await assert.rejects(pullSnapshot({ url: `file:${empty}`, outDir: path.join(dir, 'x') }), /連錯資料庫/);
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} tests passed`);
