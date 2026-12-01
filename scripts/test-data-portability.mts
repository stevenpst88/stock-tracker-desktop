// 執行：node --experimental-strip-types scripts/test-data-portability.mts （Node 22）
// 只使用假資料，所有檔案放在系統暫存資料夾，結束後刪除。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL } from '../server/db/schema.ts';
import {
  writeExportFile, importFromFile, importTables, parseExportJson, readImportSource,
  defaultExportFileName,
} from '../electron/services/dataPortability.ts';
import { createSqliteDb } from '../server/db/sqliteAdapter.ts';

/** 用 async Db adapter 包住同一條同步連線（測試仍用 DatabaseSync 塞假資料、驗證結果） */
const A = (db: DatabaseSync) => createSqliteDb(db);

const baseTmp = process.env.TEST_TMPDIR ?? os.tmpdir();
const dir = fs.mkdtempSync(path.join(baseTmp, 'stock-tracker-portability-'));
let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

function freshDb(file: string, wal = false): DatabaseSync {
  const db = new DatabaseSync(file);
  if (wal) db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA_SQL);
  db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('migration_v2_buy_net', 'done');
  db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('migration_v4_target_shares_to_股', 'done');
  db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('migration_v5_stock_category_industry', 'done');
  return db;
}

function seedFake(db: DatabaseSync) {
  db.prepare("INSERT INTO stocks(code, name, market, category, industry) VALUES ('9901','測試股A','TWSE','holding','測試產業')").run();
  db.prepare("INSERT INTO stocks(code, name, market) VALUES ('9902','測試股B','OTC')").run();
  db.prepare("INSERT INTO transactions(id, stock_code, type, date, shares, price_per_share, brokerage_fee, transaction_tax, net_amount, notes) VALUES (1,'9901','BUY','2020-01-02',1000,10,20,0,-10020,'假資料')").run();
  db.prepare("INSERT INTO transactions(id, stock_code, type, date, shares, price_per_share, brokerage_fee, transaction_tax, net_amount) VALUES (2,'9901','SELL','2020-02-03',400,12,20,14,4766)").run();
  db.prepare("INSERT INTO transactions(id, stock_code, type, date, shares, price_per_share, brokerage_fee, transaction_tax, net_amount) VALUES (3,'9902','BUY','2020-03-04',2000,5,20,0,-10020)").run();
  db.prepare("INSERT INTO fifo_lots(id, transaction_id, stock_code, purchase_date, original_shares, remaining_shares, cost_per_share) VALUES (1,1,'9901','2020-01-02',1000,600,10.02)").run();
  db.prepare("INSERT INTO fifo_lots(id, transaction_id, stock_code, purchase_date, original_shares, remaining_shares, cost_per_share) VALUES (2,3,'9902','2020-03-04',2000,2000,5.01)").run();
  db.prepare("INSERT INTO realized_pnl(sell_txn_id, lot_id, stock_code, sell_date, shares_sold, cost_per_share, sell_price, gross_profit, brokerage_fee, transaction_tax, net_profit) VALUES (2,1,'9901','2020-02-03',400,10.02,12,792,20,14,758)").run();
  db.prepare("INSERT INTO price_cache(stock_code, price, fetched_at) VALUES ('9901', 11.5, '2020-02-04T00:00:00Z')").run();
  db.prepare("INSERT INTO radar_stocks(stock_code, stock_name, buy_at, note) VALUES ('9902','測試股B',4.5,'假備註')").run();
  db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('rules_holding_cash_twd','123456')").run();
  db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_fake_only_in_source','x')").run();
}

function counts(db: DatabaseSync): Record<string, number> {
  const out: Record<string, number> = {};
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").all() as { name: string }[]).map(r => r.name);
  for (const t of tables) {
    out[t] = Number((db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n);
  }
  return out;
}
function rows(db: DatabaseSync, sql: string) {
  return (db.prepare(sql).all() as Record<string, unknown>[]).map(r => ({ ...r }));
}
function setting(db: DatabaseSync, key: string) {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

try {
  const srcPath = path.join(dir, 'source.db');
  const src = freshDb(srcPath, true);
  seedFake(src);
  const srcCounts = counts(src);
  const backupDir = path.join(dir, 'backups');
  const exportPath = path.join(dir, defaultExportFileName());

  await test('export writes formatted JSON with all user tables', async () => {
    assert.match(path.basename(exportPath), /^stock-tracker-export-\d{8}-\d{4}\.json$/);
    const c = await writeExportFile(A(src), exportPath);
    const text = fs.readFileSync(exportPath, 'utf8');
    assert.ok(text.startsWith('{\n  "app": "stock-tracker"'), 'pretty-printed with 2 spaces');
    const data = JSON.parse(text);
    assert.equal(data.app, 'stock-tracker');
    assert.equal(data.formatVersion, 1);
    assert.ok(!Number.isNaN(Date.parse(data.exportedAt)));
    assert.deepEqual(c, srcCounts);
    assert.ok(!Object.keys(data.tables).some((t: string) => t.startsWith('sqlite_')), 'no sqlite_ tables');
    assert.equal(data.tables.stocks.length, 2);
  });

  await test('roundtrip import into a second fresh DB (replace all)', async () => {
    const dst = freshDb(path.join(dir, 'dest.db'));
    dst.prepare("INSERT INTO stocks(code, name, market) VALUES ('9999','測試舊股Z','TWSE')").run();
    dst.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_only_in_dest','keep')").run();
    const res = await importFromFile(A(dst), exportPath, backupDir);
    assert.equal(res.source, 'json');
    assert.ok(fs.existsSync(res.backupPath), 'backup created');
    assert.match(path.basename(res.backupPath), /^stock-tracker-before-import-\d{8}-\d{6}(-\d+)?\.db$/);
    // 備份檔是匯入前的狀態
    const bk = new DatabaseSync(res.backupPath, { readOnly: true });
    assert.deepEqual(rows(bk, 'SELECT code FROM stocks'), [{ code: '9999' }]);
    bk.close();

    assert.deepEqual(res.skipped, []);
    assert.deepEqual(res.warnings, []);
    const dc = counts(dst);
    for (const t of Object.keys(srcCounts)) {
      if (t === 'settings') continue;
      assert.equal(dc[t], srcCounts[t], `row count of ${t}`);
      assert.equal(res.imported[t], srcCounts[t], `reported count of ${t}`);
    }
    assert.deepEqual(rows(dst, 'SELECT * FROM transactions ORDER BY id'), rows(src, 'SELECT * FROM transactions ORDER BY id'));
    assert.deepEqual(rows(dst, 'SELECT * FROM stocks ORDER BY code'), rows(src, 'SELECT * FROM stocks ORDER BY code'));
    assert.deepEqual(rows(dst, 'SELECT * FROM realized_pnl'), rows(src, 'SELECT * FROM realized_pnl'));
    // settings：一般 key 被取代、migration_* 保留目前 DB 的
    assert.equal(setting(dst, 'rules_holding_cash_twd'), '123456');
    assert.equal(setting(dst, 'migration_only_in_dest'), 'keep');
    assert.equal(setting(dst, 'migration_fake_only_in_source'), undefined);
    assert.equal(setting(dst, 'migration_v5_stock_category_industry'), 'done');
    // AUTOINCREMENT 接續
    const r = dst.prepare("INSERT INTO transactions(stock_code, type, date, shares, price_per_share, net_amount) VALUES ('9902','BUY','2020-05-05',1,1,-1)").run();
    assert.equal(Number(r.lastInsertRowid), 4);
    // foreign_keys 已恢復
    assert.equal(Number((dst.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys), 1);
    dst.close();
  });

  await test('import an older export missing the new stocks columns', async () => {
    const data = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    for (const s of data.tables.stocks) { delete s.category; delete s.industry; }
    data.tables.stocks[0].legacy_col = 'old';
    data.tables.some_removed_table = [{ a: 1 }];
    const oldPath = path.join(dir, 'old-export.json');
    fs.writeFileSync(oldPath, JSON.stringify(data));
    const dst = freshDb(path.join(dir, 'dest-old.db'));
    const res = await importFromFile(A(dst), oldPath, backupDir);
    assert.equal(res.imported.stocks, 2);
    assert.deepEqual(res.skipped, ['some_removed_table']);
    assert.ok(res.warnings.some(w => w.includes('legacy_col')));
    const st = rows(dst, 'SELECT code, category, industry FROM stocks ORDER BY code');
    assert.deepEqual(st, [
      { code: '9901', category: null, industry: null },
      { code: '9902', category: null, industry: null },
    ]);
    dst.close();
  });

  await test('import directly from a .db file (read-only)', async () => {
    src.close();
    const dst = freshDb(path.join(dir, 'dest-from-db.db'));
    const res = await importFromFile(A(dst), srcPath, backupDir);
    assert.equal(res.source, 'db');
    const dc = counts(dst);
    for (const t of Object.keys(srcCounts)) if (t !== 'settings') assert.equal(dc[t], srcCounts[t], t);
    dst.close();
  });

  await test('ledger tables must come together; otherwise abort and leave data untouched', async () => {
    const { tables } = await readImportSource(exportPath);
    const partial = { stocks: tables.stocks, transactions: tables.transactions };
    const dst = freshDb(path.join(dir, 'dest-partial.db'));
    dst.prepare("INSERT INTO stocks(code, name, market) VALUES ('9999','測試舊股Z','TWSE')").run();
    await assert.rejects(() => importTables(A(dst), partial), /fifo_lots/);
    assert.deepEqual(rows(dst, 'SELECT code FROM stocks'), [{ code: '9999' }]);
    dst.close();
  });

  await test('error mid-import rolls back', async () => {
    const { tables } = await readImportSource(exportPath);
    const bad = { ...tables, stocks: [...tables.stocks, tables.stocks[0]] }; // 重複主鍵
    const dst = freshDb(path.join(dir, 'dest-rollback.db'));
    dst.prepare("INSERT INTO stocks(code, name, market) VALUES ('9999','測試舊股Z','TWSE')").run();
    await assert.rejects(() => importTables(A(dst), bad), /已還原/);
    assert.deepEqual(rows(dst, 'SELECT code FROM stocks'), [{ code: '9999' }]);
    assert.equal(Number((dst.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys), 1);
    dst.close();
  });

  await test('foreign key violations are reported as warnings', async () => {
    const { tables } = await readImportSource(exportPath);
    const noB = { ...tables, stocks: tables.stocks.filter(s => s.code !== '9902') };
    const dst = freshDb(path.join(dir, 'dest-fk.db'));
    const res = await importTables(A(dst), noB);
    assert.ok(res.warnings.some(w => w.includes('transactions → stocks')), res.warnings.join('\n'));
    dst.close();
  });

  await test('missing data-migration flags in source produce a warning', async () => {
    const { tables } = await readImportSource(exportPath);
    const noFlags = { ...tables, settings: tables.settings.filter(s => !String(s.key).startsWith('migration_')) };
    const dst = freshDb(path.join(dir, 'dest-flags.db'));
    const res = await importTables(A(dst), noFlags);
    assert.ok(res.warnings.some(w => w.includes('migration_v2_buy_net')));
    assert.equal(setting(dst, 'migration_v2_buy_net'), 'done');
    dst.close();
  });

  await test('validation rejects wrong files', async () => {
    assert.throws(() => parseExportJson('not json'), /JSON/);
    assert.throws(() => parseExportJson(JSON.stringify({ app: 'other', formatVersion: 1, tables: {} })), /app/);
    assert.throws(() => parseExportJson(JSON.stringify({ app: 'stock-tracker', formatVersion: 99, tables: {} })), /版本/);
    assert.throws(() => parseExportJson(JSON.stringify({ app: 'stock-tracker', formatVersion: 1, tables: { stocks: {} } })), /陣列/);
    const other = path.join(dir, 'other.db');
    const o = new DatabaseSync(other); o.exec('CREATE TABLE foo(x)'); o.close();
    await assert.rejects(() => readImportSource(other), /stock-tracker/);
    await assert.rejects(() => readImportSource(path.join(dir, 'x.txt')), /不支援/);
  });

  console.log(`\n${passed} tests passed`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
