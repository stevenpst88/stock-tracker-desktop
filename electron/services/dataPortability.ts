// 資料匯出／匯入核心邏輯
// 注意：此檔不可 import 'electron'，也不可 import 其他專案模組（只用 node 內建），
// 讓純 Node 腳本（scripts/test-data-portability.ts）可以直接測試。
// 對話框、app.getPath 等 Electron 相關部分放在 ipc/handlers.ts。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const EXPORT_APP_ID = 'stock-tracker';
export const EXPORT_FORMAT_VERSION = 1;

export type SqlValue = string | number | null;
export type TableRows = Record<string, SqlValue>[];
export type TablesDump = Record<string, TableRows>;

export interface ExportFile {
  app: typeof EXPORT_APP_ID;
  formatVersion: number;
  exportedAt: string;
  tables: TablesDump;
}

export interface ImportOutcome {
  imported: Record<string, number>;
  skipped: string[];
  warnings: string[];
}

/** 互相依賴、必須一起匯入的表（FIFO 批次與已實現損益都指向 transactions.id） */
const LEDGER_TABLES = ['transactions', 'fifo_lots', 'realized_pnl'] as const;

/** 會改寫資料內容的遷移（純加欄位或已停用的不列入）；來源缺這些旗標時提出警告 */
const DATA_MIGRATION_FLAGS: string[] = ['migration_v2_buy_net', 'migration_v4_target_shares_to_股'];

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0');
}

/** YYYYMMDD-HHmm（本地時間） */
export function stampMinute(d = new Date()): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** YYYYMMDD-HHmmss（本地時間） */
export function stampSecond(d = new Date()): string {
  return `${stampMinute(d)}${pad(d.getSeconds())}`;
}

export function defaultExportFileName(d = new Date()): string {
  return `stock-tracker-export-${stampMinute(d)}.json`;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** 所有使用者資料表（排除 sqlite_ 內部表，例如 sqlite_sequence） */
export function listUserTables(db: DatabaseSync): string[] {
  const rows = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all() as unknown as { name: string }[];
  return rows.map(r => r.name);
}

export function tableColumns(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as unknown as { name: string }[];
  return rows.map(r => r.name);
}

function normalizeValue(v: unknown): SqlValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new Error(`不支援的欄位值型別：${typeof v}`);
}

export function dumpTables(db: DatabaseSync): TablesDump {
  const out: TablesDump = {};
  for (const t of listUserTables(db)) {
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(t)}`).all() as unknown as Record<string, unknown>[];
    out[t] = rows.map(r => {
      const o: Record<string, SqlValue> = {};
      for (const [k, v] of Object.entries(r)) o[k] = normalizeValue(v);
      return o;
    });
  }
  return out;
}

export function buildExport(db: DatabaseSync, now = new Date()): ExportFile {
  return {
    app: EXPORT_APP_ID,
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: now.toISOString(),
    tables: dumpTables(db),
  };
}

export function countRows(tables: TablesDump): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [t, rows] of Object.entries(tables)) counts[t] = rows.length;
  return counts;
}

/** 匯出到檔案（2 空白縮排 JSON），回傳每張表筆數 */
export function writeExportFile(db: DatabaseSync, filePath: string): Record<string, number> {
  const data = buildExport(db);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  return countRows(data.tables);
}

/** 驗證 JSON 匯出檔，回傳 tables */
export function parseExportJson(text: string): TablesDump {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('檔案不是有效的 JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('匯出檔格式錯誤');
  const obj = data as Record<string, unknown>;
  if (obj.app !== EXPORT_APP_ID) throw new Error('這不是 stock-tracker 的匯出檔（app 欄位不符）');
  if (typeof obj.formatVersion !== 'number' || obj.formatVersion > EXPORT_FORMAT_VERSION) {
    throw new Error(`不支援的匯出格式版本：${String(obj.formatVersion)}`);
  }
  const tables = obj.tables;
  if (!tables || typeof tables !== 'object' || Array.isArray(tables)) throw new Error('匯出檔缺少 tables');
  const out: TablesDump = {};
  for (const [t, rows] of Object.entries(tables as Record<string, unknown>)) {
    if (!Array.isArray(rows)) throw new Error(`資料表 ${t} 的內容不是陣列`);
    out[t] = rows.map((r, i) => {
      if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`資料表 ${t} 第 ${i + 1} 筆格式錯誤`);
      const o: Record<string, SqlValue> = {};
      for (const [k, v] of Object.entries(r as Record<string, unknown>)) {
        try {
          o[k] = normalizeValue(v);
        } catch {
          throw new Error(`資料表 ${t} 第 ${i + 1} 筆欄位 ${k} 的值型別不支援`);
        }
      }
      return o;
    });
  }
  return out;
}

/** 以唯讀方式開啟另一個 .db（例如舊 Windows 版的 stock-tracker.db）並讀出所有資料表 */
export function readSqliteFile(filePath: string): TablesDump {
  let src: DatabaseSync;
  try {
    src = new DatabaseSync(filePath, { readOnly: true });
  } catch (e) {
    throw new Error(`無法開啟 .db 檔：${(e as Error).message}`);
  }
  try {
    const tables = listUserTables(src);
    if (!tables.includes('stocks') || !tables.includes('transactions')) {
      throw new Error('這個 .db 不像是 stock-tracker 的資料庫（缺少 stocks / transactions 資料表）');
    }
    return dumpTables(src);
  } catch (e) {
    const msg = (e as Error).message;
    if (/stock-tracker/.test(msg)) throw e;
    throw new Error(`讀取 .db 失敗（若有 -wal / -shm 檔，請放在同一資料夾）：${msg}`);
  } finally {
    src.close();
  }
}

export function readImportSource(filePath: string): { source: 'json' | 'db'; tables: TablesDump } {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.json') {
    return { source: 'json', tables: parseExportJson(fs.readFileSync(filePath, 'utf8')) };
  }
  if (ext === '.db' || ext === '.sqlite' || ext === '.sqlite3') {
    return { source: 'db', tables: readSqliteFile(filePath) };
  }
  throw new Error(`不支援的檔案類型：${ext || '（無副檔名）'}`);
}

/** 用 VACUUM INTO 備份目前 DB；回傳備份路徑。失敗會 throw。 */
export function backupDatabase(db: DatabaseSync, backupDir: string, now = new Date()): string {
  fs.mkdirSync(backupDir, { recursive: true });
  const base = `stock-tracker-before-import-${stampSecond(now)}`;
  let target = path.join(backupDir, `${base}.db`);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(backupDir, `${base}-${i}.db`);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  if (!fs.existsSync(target)) throw new Error('備份檔未產生');
  return target;
}

/**
 * 以「整批取代」方式匯入。呼叫前應先備份。
 * - 只匯入目前 schema 存在的表；未知表列入 skipped
 * - 檔案中沒有的表保持不動；但 transactions / fifo_lots / realized_pnl 必須同時存在
 * - 只寫入「來源列與目前表」都有的欄位（舊匯出檔缺新欄位 → 用預設值）
 * - settings：保留目前 DB 的 migration_* 旗標，只取代其他 key
 * 失敗會 ROLLBACK 並 throw。
 */
export function importTables(db: DatabaseSync, tables: TablesDump): ImportOutcome {
  const current = new Set(listUserTables(db));
  const incoming = Object.keys(tables);
  const targets = incoming.filter(t => current.has(t));
  const skipped = incoming.filter(t => !current.has(t));
  const warnings: string[] = [];

  const hasLedger = LEDGER_TABLES.filter(t => targets.includes(t));
  if (hasLedger.length > 0 && hasLedger.length < LEDGER_TABLES.length) {
    const missing = LEDGER_TABLES.filter(t => !targets.includes(t));
    throw new Error(
      `匯入檔包含 ${hasLedger.join(', ')} 但缺少 ${missing.join(', ')}；` +
      '交易紀錄、FIFO 批次與已實現損益必須來自同一份檔案，已中止匯入（目前資料未變動）。',
    );
  }

  const imported: Record<string, number> = {};

  // 保留目前 DB 的 migration_* 旗標；若來源缺少某些旗標，代表資料可能來自較舊版本，
  // 這些遷移不會對匯入的資料重新執行 → 提醒使用者
  if (targets.includes('settings')) {
    const srcKeys = new Set(tables.settings.map(r => String(r.key)));
    const curFlags = (db.prepare("SELECT key FROM settings WHERE key LIKE 'migration\\_%' ESCAPE '\\'").all() as unknown as { key: string }[])
      .map(r => r.key);
    const missingFlags = curFlags.filter(k => DATA_MIGRATION_FLAGS.includes(k) && !srcKeys.has(k));
    if (missingFlags.length > 0) {
      warnings.push(`來源資料沒有這些遷移旗標：${missingFlags.join(', ')}（可能來自較舊版本；這些資料遷移不會對匯入資料重新執行）`);
    }
  }

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    try {
      for (const t of targets) {
        const cols = new Set(tableColumns(db, t));
        const isSettings = t === 'settings';
        if (isSettings) {
          db.exec("DELETE FROM settings WHERE key NOT LIKE 'migration\\_%' ESCAPE '\\'");
        } else {
          db.exec(`DELETE FROM ${quoteIdent(t)}`);
        }

        const stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
        let n = 0;
        for (const row of tables[t]) {
          if (isSettings && typeof row.key === 'string' && row.key.startsWith('migration_')) continue;
          const useCols = Object.keys(row).filter(c => cols.has(c));
          if (useCols.length === 0) continue;
          const sig = useCols.join('\u0000');
          let stmt = stmtCache.get(sig);
          if (!stmt) {
            const sql = isSettings
              ? `INSERT OR REPLACE INTO settings(${useCols.map(quoteIdent).join(',')}) VALUES (${useCols.map(() => '?').join(',')})`
              : `INSERT INTO ${quoteIdent(t)}(${useCols.map(quoteIdent).join(',')}) VALUES (${useCols.map(() => '?').join(',')})`;
            stmt = db.prepare(sql);
            stmtCache.set(sig, stmt);
          }
          stmt.run(...useCols.map(c => row[c]));
          n++;
        }
        imported[t] = n;

        const dropped = new Set<string>();
        for (const row of tables[t]) for (const c of Object.keys(row)) if (!cols.has(c)) dropped.add(c);
        if (dropped.size > 0) warnings.push(`${t}：忽略目前版本沒有的欄位 ${[...dropped].join(', ')}`);
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw new Error(`匯入失敗，已還原（目前資料未變動）：${(e as Error).message}`);
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }

  const violations = db.prepare('PRAGMA foreign_key_check').all() as unknown as {
    table: string; rowid: number; parent: string; fkid: number;
  }[];
  if (violations.length > 0) {
    const grouped = new Map<string, number>();
    for (const v of violations) {
      const k = `${v.table} → ${v.parent}`;
      grouped.set(k, (grouped.get(k) ?? 0) + 1);
    }
    for (const [k, c] of grouped) warnings.push(`外鍵不一致：${k} 共 ${c} 筆找不到對應資料`);
  }

  return { imported, skipped, warnings };
}

/** 完整流程：讀檔驗證 → 備份 → 匯入 */
export function importFromFile(
  db: DatabaseSync,
  filePath: string,
  backupDir: string,
): ImportOutcome & { source: 'json' | 'db'; backupPath: string } {
  const { source, tables } = readImportSource(filePath);
  let backupPath: string;
  try {
    backupPath = backupDatabase(db, backupDir);
  } catch (e) {
    throw new Error(`備份目前資料失敗，已中止匯入：${(e as Error).message}`);
  }
  try {
    const outcome = importTables(db, tables);
    return { ...outcome, source, backupPath };
  } catch (e) {
    const err = new Error((e as Error).message) as Error & { backupPath?: string };
    err.backupPath = backupPath;
    throw err;
  }
}
