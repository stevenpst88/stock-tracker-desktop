// 資料匯出／匯入核心邏輯（桌面與網頁共用，async Db）
// 注意：此檔不可 import 'electron' 或檔案系統；讀寫檔案、.db 匯入、VACUUM INTO 備份等桌面專屬部分
// 放在 electron/services/dataPortability.ts。
import type { Db, DbExecutor } from '../db/types.ts';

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
export async function listUserTables(db: DbExecutor): Promise<string[]> {
  // 也排除 libsql/Turso 內部表（libsql_ 開頭、_litestream 等底線開頭）
  const rows = await db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' " +
    "AND name NOT LIKE 'libsql\\_%' ESCAPE '\\' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name",
  );
  return rows.map(r => r.name);
}

export async function tableColumns(db: DbExecutor, table: string): Promise<string[]> {
  const rows = await db.all<{ name: string }>(`PRAGMA table_info(${quoteIdent(table)})`);
  return rows.map(r => r.name);
}

function normalizeValue(v: unknown): SqlValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new Error(`不支援的欄位值型別：${typeof v}`);
}

export async function dumpTables(db: DbExecutor): Promise<TablesDump> {
  const out: TablesDump = {};
  for (const t of await listUserTables(db)) {
    const rows = await db.all<Record<string, unknown>>(`SELECT * FROM ${quoteIdent(t)}`);
    out[t] = rows.map(r => {
      const o: Record<string, SqlValue> = {};
      for (const [k, v] of Object.entries(r)) o[k] = normalizeValue(v);
      return o;
    });
  }
  return out;
}

export async function buildExport(db: DbExecutor, now = new Date()): Promise<ExportFile> {
  return {
    app: EXPORT_APP_ID,
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: now.toISOString(),
    tables: await dumpTables(db),
  };
}

/** 匯出成 JSON 字串（2 空白縮排）＋每張表筆數 */
export async function buildExportJson(db: DbExecutor, now = new Date()): Promise<{ json: string; counts: Record<string, number> }> {
  const data = await buildExport(db, now);
  return { json: JSON.stringify(data, null, 2), counts: countRows(data.tables) };
}

export function countRows(tables: TablesDump): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [t, rows] of Object.entries(tables)) counts[t] = rows.length;
  return counts;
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

/**
 * 以「整批取代」方式匯入。呼叫前應先備份。
 * - 只匯入目前 schema 存在的表；未知表列入 skipped
 * - 檔案中沒有的表保持不動；但 transactions / fifo_lots / realized_pnl 必須同時存在
 * - 只寫入「來源列與目前表」都有的欄位（舊匯出檔缺新欄位 → 用預設值）
 * - settings：保留目前 DB 的 migration_* 旗標，只取代其他 key
 * 失敗會 ROLLBACK 並 throw。
 */
export async function importTables(db: Db, tables: TablesDump): Promise<ImportOutcome> {
  const current = new Set(await listUserTables(db));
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

  // 保留目前 DB 的 migration_* 旗標；若來源缺少某些旗標，代表資料可能來自較舊版本，
  // 這些遷移不會對匯入的資料重新執行 → 提醒使用者
  if (targets.includes('settings')) {
    const srcKeys = new Set(tables.settings.map(r => String(r.key)));
    const curFlags = (await db.all<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'migration\\_%' ESCAPE '\\'"))
      .map(r => r.key);
    const missingFlags = curFlags.filter(k => DATA_MIGRATION_FLAGS.includes(k) && !srcKeys.has(k));
    if (missingFlags.length > 0) {
      warnings.push(`來源資料沒有這些遷移旗標：${missingFlags.join(', ')}（可能來自較舊版本；這些資料遷移不會對匯入資料重新執行）`);
    }
  }

  // 欄位清單在交易外先查好（PRAGMA table_info 唯讀）
  const colsByTable = new Map<string, Set<string>>();
  for (const t of targets) colsByTable.set(t, new Set(await tableColumns(db, t)));

  let imported: Record<string, number>;
  try {
    imported = await db.transaction(async tx => {
      // 先全部清空、再全部寫入：libsql 外鍵無法關閉（只能延後檢查），而 ON DELETE CASCADE 仍會立刻觸發；
      // 若邊清邊寫，之後 DELETE FROM transactions 會把剛寫入的 fifo_lots / realized_pnl 一起刪掉。
      for (const t of targets) {
        if (t === 'settings') {
          await tx.exec("DELETE FROM settings WHERE key NOT LIKE 'migration\\_%' ESCAPE '\\'");
        } else {
          await tx.exec(`DELETE FROM ${quoteIdent(t)}`);
        }
      }

      const counts: Record<string, number> = {};
      for (const t of targets) {
        const cols = colsByTable.get(t)!;
        const isSettings = t === 'settings';
        let n = 0;
        for (const row of tables[t]) {
          if (isSettings && typeof row.key === 'string' && row.key.startsWith('migration_')) continue;
          const useCols = Object.keys(row).filter(c => cols.has(c));
          if (useCols.length === 0) continue;
          const sql = isSettings
            ? `INSERT OR REPLACE INTO settings(${useCols.map(quoteIdent).join(',')}) VALUES (${useCols.map(() => '?').join(',')})`
            : `INSERT INTO ${quoteIdent(t)}(${useCols.map(quoteIdent).join(',')}) VALUES (${useCols.map(() => '?').join(',')})`;
          await tx.run(sql, useCols.map(c => row[c]));
          n++;
        }
        counts[t] = n;
      }
      return counts;
    }, { foreignKeysOff: true });
  } catch (e) {
    const msg = (e as Error).message;
    const hint = db.kind === 'libsql' && /FOREIGN KEY/i.test(msg)
      ? '（匯入檔內有外鍵不一致的資料，例如交易指向不存在的股票；網頁版資料庫會強制外鍵，請先在桌面版匯入並修正後再匯出）'
      : '';
    throw new Error(`匯入失敗，已還原（目前資料未變動）：${msg}${hint}`);
  }

  for (const t of targets) {
    const cols = colsByTable.get(t)!;
    const dropped = new Set<string>();
    for (const row of tables[t]) for (const c of Object.keys(row)) if (!cols.has(c)) dropped.add(c);
    if (dropped.size > 0) warnings.push(`${t}：忽略目前版本沒有的欄位 ${[...dropped].join(', ')}`);
  }

  const violations = await db.all<{ table: string; rowid: number; parent: string; fkid: number }>('PRAGMA foreign_key_check');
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
