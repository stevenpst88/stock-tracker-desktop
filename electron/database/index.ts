import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import { app } from 'electron';
import { createSqliteDb } from '../../server/db/sqliteAdapter.ts';
import type { SqliteDb } from '../../server/db/sqliteAdapter.ts';
import { initSchema } from '../../server/db/migrate.ts';

let appDb: SqliteDb | null = null;

/** async Db（共用 service 用） */
export function getAppDb(): SqliteDb {
  if (!appDb) throw new Error('Database not initialized');
  return appDb;
}

/** 底層同步連線：只給尚未改 async 的雷達／AI handler 用（第二版再改） */
export function getDb(): DatabaseSync {
  return getAppDb().raw;
}

export async function initDatabase(): Promise<SqliteDb> {
  const dbPath = path.join(app.getPath('userData'), 'stock-tracker.db');
  const raw = new DatabaseSync(dbPath);
  // 連線層級設定（桌面專屬）：WAL、外鍵
  raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA foreign_keys = ON;');
  appDb = createSqliteDb(raw);
  await initSchema(appDb);
  return appDb;
}
