// 網頁版專屬資料表（底線開頭 → listUserTables 會排除，不進 JSON 匯出／匯入）
import type { Db, DbExecutor } from '../db/types.ts';

export const WEB_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS _web_login_attempts (
  id  INTEGER PRIMARY KEY,
  ip  TEXT    NOT NULL,
  at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS _web_login_attempts_at ON _web_login_attempts(at);

CREATE TABLE IF NOT EXISTS _web_import_backups (
  id          INTEGER PRIMARY KEY,
  created_at  TEXT    NOT NULL,
  json        TEXT    NOT NULL
);
`;

export async function ensureWebTables(db: DbExecutor): Promise<void> {
  await db.exec(WEB_TABLES_SQL);
}

// ── 登入失敗限流 ─────────────────────────────────────────
export interface LoginLimits {
  windowMs: number;
  perIp: number;
  global: number;
}

export const DEFAULT_LOGIN_LIMITS: LoginLimits = {
  windowMs: 15 * 60_000,
  perIp: 5,
  // 單一使用者：全域上限可擋住換 IP 的暴力嘗試
  global: 20,
};

/** 若已達上限，回傳需等待的毫秒數；否則 0 */
export async function loginBlockedForMs(db: DbExecutor, ip: string, now: number, limits = DEFAULT_LOGIN_LIMITS): Promise<number> {
  const since = now - limits.windowMs;
  const ipRows = await db.all<{ at: number }>(
    'SELECT at FROM _web_login_attempts WHERE ip = ? AND at > ? ORDER BY at ASC', [ip, since],
  );
  const globalRows = await db.all<{ at: number }>(
    'SELECT at FROM _web_login_attempts WHERE at > ? ORDER BY at ASC', [since],
  );
  let wait = 0;
  // 等到「視窗內最早那筆」過期，數量就會降到上限以下
  if (ipRows.length >= limits.perIp) {
    wait = Math.max(wait, ipRows[ipRows.length - limits.perIp].at + limits.windowMs - now);
  }
  if (globalRows.length >= limits.global) {
    wait = Math.max(wait, globalRows[globalRows.length - limits.global].at + limits.windowMs - now);
  }
  return Math.max(0, wait);
}

/**
 * 驗證密碼「之前」先記一筆嘗試（成功再清掉）。並發請求各自先寫入再檢查，
 * 不會出現一批請求同時通過檢查的競態。回傳該筆 id。
 */
export async function recordLoginAttempt(db: DbExecutor, ip: string, now: number): Promise<number> {
  const r = await db.run('INSERT INTO _web_login_attempts(ip, at) VALUES (?, ?)', [ip, now]);
  // 順手清掉一天以前的紀錄
  await db.run('DELETE FROM _web_login_attempts WHERE at < ?', [now - 24 * 60 * 60_000]);
  return r.lastInsertRowid;
}

export async function removeLoginAttempt(db: DbExecutor, id: number): Promise<void> {
  await db.run('DELETE FROM _web_login_attempts WHERE id = ?', [id]);
}

/** 寫入自己那筆之後，視窗內次數是否已超過上限 */
export async function loginOverLimit(db: DbExecutor, ip: string, now: number, limits = DEFAULT_LOGIN_LIMITS): Promise<boolean> {
  const since = now - limits.windowMs;
  const ipN = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM _web_login_attempts WHERE ip = ? AND at > ?', [ip, since]))!.n;
  const allN = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM _web_login_attempts WHERE at > ?', [since]))!.n;
  return ipN > limits.perIp || allN > limits.global;
}

export async function clearLoginFailures(db: DbExecutor, ip: string): Promise<void> {
  await db.run('DELETE FROM _web_login_attempts WHERE ip = ?', [ip]);
}

// ── 匯入前備份 ───────────────────────────────────────────
export const KEEP_IMPORT_BACKUPS = 3;

export async function saveImportBackup(db: Db, json: string, now = new Date()): Promise<number> {
  return db.transaction(async tx => {
    const r = await tx.run('INSERT INTO _web_import_backups(created_at, json) VALUES (?, ?)', [now.toISOString(), json]);
    await tx.run(
      `DELETE FROM _web_import_backups WHERE id NOT IN (
         SELECT id FROM _web_import_backups ORDER BY id DESC LIMIT ?
       )`,
      [KEEP_IMPORT_BACKUPS],
    );
    return r.lastInsertRowid;
  });
}

export async function listImportBackups(db: DbExecutor): Promise<{ id: number; createdAt: string; bytes: number }[]> {
  const rows = await db.all<{ id: number; created_at: string; bytes: number }>(
    'SELECT id, created_at, length(json) AS bytes FROM _web_import_backups ORDER BY id DESC',
  );
  return rows.map(r => ({ id: r.id, createdAt: r.created_at, bytes: r.bytes }));
}

export async function getImportBackup(db: DbExecutor, id: number): Promise<{ createdAt: string; json: string } | null> {
  const row = await db.get<{ created_at: string; json: string }>(
    'SELECT created_at, json FROM _web_import_backups WHERE id = ?', [id],
  );
  return row ? { createdAt: row.created_at, json: row.json } : null;
}
