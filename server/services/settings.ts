import type { DbExecutor } from '../db/types.ts';

export async function getSetting(db: DbExecutor, key: string): Promise<string | null> {
  const row = await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
  return row?.value ?? null;
}

export async function setSetting(db: DbExecutor, key: string, value: string): Promise<void> {
  await db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)', [key, value]);
}
