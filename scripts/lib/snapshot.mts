// 把雲端（Turso）資料「唯讀」拉一份到本機：產生 SQLite .db（給回測程式讀）與 JSON（可匯入桌面版）。
// 對來源只做 SELECT / PRAGMA，不跑 initSchema、不寫入任何東西。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLibsqlDb } from '../../server/db/libsqlAdapter.ts';
import { createSqliteDb } from '../../server/db/sqliteAdapter.ts';
import { initSchema } from '../../server/db/migrate.ts';
import {
  EXPORT_APP_ID, EXPORT_FORMAT_VERSION, countRows, dumpTables, importTables, stampMinute,
} from '../../server/services/dataPortability.ts';
import type { ExportFile } from '../../server/services/dataPortability.ts';

export interface SnapshotResult {
  dbPath: string;
  jsonPath: string;
  latestDbPath: string;
  latestJsonPath: string;
  counts: Record<string, number>;
  warnings: string[];
}

export async function pullSnapshot(opts: {
  url: string;
  authToken?: string;
  outDir: string;
  now?: Date;
}): Promise<SnapshotResult> {
  const now = opts.now ?? new Date();
  // 快照是個人財務資料：資料夾 700、檔案 600（只有自己的帳號能讀）
  fs.mkdirSync(opts.outDir, { recursive: true, mode: 0o700 });

  // 1) 讀來源（唯讀）
  const source = createLibsqlDb({ url: opts.url, authToken: opts.authToken });
  let exportFile: ExportFile;
  try {
    exportFile = {
      app: EXPORT_APP_ID,
      formatVersion: EXPORT_FORMAT_VERSION,
      exportedAt: now.toISOString(),
      tables: await dumpTables(source),
    };
  } finally {
    await source.close();
  }
  if (!exportFile.tables.transactions && !exportFile.tables.stocks) {
    throw new Error('來源資料庫沒有 stocks / transactions 資料表，可能連錯資料庫');
  }

  // 2) 寫成本機 SQLite（與 app 相同 schema），先寫暫存檔再改名，避免留下半成品
  const stamp = stampMinute(now);
  const dbPath = path.join(opts.outDir, `stock-tracker-${stamp}.db`);
  const jsonPath = path.join(opts.outDir, `stock-tracker-${stamp}.json`);
  const tmpDb = `${dbPath}.tmp`;
  fs.rmSync(tmpDb, { force: true });
  const local = createSqliteDb(new DatabaseSync(tmpDb));
  let warnings: string[];
  try {
    await initSchema(local, () => {});
    ({ warnings } = await importTables(local, exportFile.tables));
  } finally {
    await local.close();
  }
  fs.renameSync(tmpDb, dbPath);
  fs.writeFileSync(jsonPath, JSON.stringify(exportFile, null, 2));

  // 3) latest.* 永遠指向最新一份（複製，不用 symlink，Windows／雲端硬碟也能用）
  const latestDbPath = path.join(opts.outDir, 'latest.db');
  const latestJsonPath = path.join(opts.outDir, 'latest.json');
  fs.copyFileSync(dbPath, latestDbPath);
  fs.copyFileSync(jsonPath, latestJsonPath);
  for (const f of [dbPath, jsonPath, latestDbPath, latestJsonPath]) fs.chmodSync(f, 0o600);

  return { dbPath, jsonPath, latestDbPath, latestJsonPath, counts: countRows(exportFile.tables), warnings };
}
