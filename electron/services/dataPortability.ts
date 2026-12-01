// 桌面版資料匯出／匯入：檔案讀寫、讀取另一顆 .db、VACUUM INTO 備份。
// 匯出入核心（驗證、整批取代、外鍵檢查）在 server/services/dataPortability.ts，桌面與網頁共用。
// 注意：此檔不可 import 'electron'，讓純 Node 腳本（scripts/test-data-portability.mts）可以直接測試。
// 對話框、app.getPath 等 Electron 相關部分放在 ipc/handlers.ts。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../../server/db/types.ts';
import { createSqliteDb } from '../../server/db/sqliteAdapter.ts';
import type { SqliteDb } from '../../server/db/sqliteAdapter.ts';
import {
  buildExportJson, dumpTables, importTables, listUserTables, parseExportJson, stampSecond,
} from '../../server/services/dataPortability.ts';
import type { ImportOutcome, TablesDump } from '../../server/services/dataPortability.ts';

export {
  EXPORT_APP_ID, EXPORT_FORMAT_VERSION, buildExport, buildExportJson, countRows, defaultExportFileName,
  dumpTables, importTables, listUserTables, parseExportJson, stampMinute, stampSecond, tableColumns,
} from '../../server/services/dataPortability.ts';
export type { ExportFile, ImportOutcome, SqlValue, TableRows, TablesDump } from '../../server/services/dataPortability.ts';

/** 匯出到檔案（2 空白縮排 JSON），回傳每張表筆數 */
export async function writeExportFile(db: Db, filePath: string): Promise<Record<string, number>> {
  const { json, counts } = await buildExportJson(db);
  fs.writeFileSync(filePath, json, 'utf8');
  return counts;
}

/** 以唯讀方式開啟另一個 .db（例如舊 Windows 版的 stock-tracker.db）並讀出所有資料表 */
export async function readSqliteFile(filePath: string): Promise<TablesDump> {
  let raw: DatabaseSync;
  try {
    raw = new DatabaseSync(filePath, { readOnly: true });
  } catch (e) {
    throw new Error(`無法開啟 .db 檔：${(e as Error).message}`);
  }
  const src = createSqliteDb(raw);
  try {
    const tables = await listUserTables(src);
    if (!tables.includes('stocks') || !tables.includes('transactions')) {
      throw new Error('這個 .db 不像是 stock-tracker 的資料庫（缺少 stocks / transactions 資料表）');
    }
    return await dumpTables(src);
  } catch (e) {
    const msg = (e as Error).message;
    if (/stock-tracker/.test(msg)) throw e;
    throw new Error(`讀取 .db 失敗（若有 -wal / -shm 檔，請放在同一資料夾）：${msg}`);
  } finally {
    await src.close();
  }
}

export async function readImportSource(filePath: string): Promise<{ source: 'json' | 'db'; tables: TablesDump }> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.json') {
    return { source: 'json', tables: parseExportJson(fs.readFileSync(filePath, 'utf8')) };
  }
  if (ext === '.db' || ext === '.sqlite' || ext === '.sqlite3') {
    return { source: 'db', tables: await readSqliteFile(filePath) };
  }
  throw new Error(`不支援的檔案類型：${ext || '（無副檔名）'}`);
}

/** 用 VACUUM INTO 備份目前 DB；回傳備份路徑。失敗會 throw。 */
export async function backupDatabase(db: SqliteDb, backupDir: string, now = new Date()): Promise<string> {
  fs.mkdirSync(backupDir, { recursive: true });
  const base = `stock-tracker-before-import-${stampSecond(now)}`;
  let target = path.join(backupDir, `${base}.db`);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(backupDir, `${base}-${i}.db`);
  await db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  if (!fs.existsSync(target)) throw new Error('備份檔未產生');
  return target;
}

/** 完整流程：讀檔驗證 → 備份 → 匯入 */
export async function importFromFile(
  db: SqliteDb,
  filePath: string,
  backupDir: string,
): Promise<ImportOutcome & { source: 'json' | 'db'; backupPath: string }> {
  const { source, tables } = await readImportSource(filePath);
  let backupPath: string;
  try {
    backupPath = await backupDatabase(db, backupDir);
  } catch (e) {
    throw new Error(`備份目前資料失敗，已中止匯入：${(e as Error).message}`);
  }
  try {
    const outcome = await importTables(db, tables);
    return { ...outcome, source, backupPath };
  } catch (e) {
    const err = new Error((e as Error).message) as Error & { backupPath?: string };
    err.backupPath = backupPath;
    throw err;
  }
}
