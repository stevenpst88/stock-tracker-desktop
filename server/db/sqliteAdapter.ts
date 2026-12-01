// 桌面版 adapter：node:sqlite DatabaseSync（同步）包成 async Db 介面。
// 交易用程序內 mutex 排隊；交易進行中，外層 db.all/get/run/exec 會等交易結束才執行，
// 避免別的非同步流程的語句「混進」目前交易。
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';
import { Mutex } from './mutex.ts';
import type { Db, DbExecutor, RunResult, Row, SqlParams, TransactionOptions } from './types.ts';

const STMT_CACHE_LIMIT = 300;

export interface SqliteDb extends Db {
  readonly kind: 'sqlite';
  /** 底層同步連線（雷達／AI 等尚未改 async 的程式、VACUUM INTO 備份用） */
  readonly raw: DatabaseSync;
}

export function createSqliteDb(source: DatabaseSync | string): SqliteDb {
  const raw = typeof source === 'string' ? new DatabaseSync(source) : source;
  const mutex = new Mutex();
  const cache = new Map<string, StatementSync>();

  function stmt(sql: string): StatementSync {
    let s = cache.get(sql);
    if (!s) {
      if (cache.size >= STMT_CACHE_LIMIT) cache.clear();
      s = raw.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  }

  // 同步執行（不等鎖）；交易內與外層共用
  const direct: DbExecutor = {
    async all<T = Row>(sql: string, params: SqlParams = []): Promise<T[]> {
      // node:sqlite 回傳 null-prototype 物件；轉成一般物件，與 libsql adapter 一致
      return stmt(sql).all(...(params as never[])).map(r => ({ ...r })) as unknown as T[];
    },
    async get<T = Row>(sql: string, params: SqlParams = []): Promise<T | undefined> {
      const r = stmt(sql).get(...(params as never[]));
      return (r ? { ...r } : undefined) as unknown as T | undefined;
    },
    async run(sql: string, params: SqlParams = []): Promise<RunResult> {
      const r = stmt(sql).run(...(params as never[]));
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
    async exec(sql: string): Promise<void> {
      raw.exec(sql);
    },
  };

  let closed = false;

  return {
    kind: 'sqlite',
    raw,
    async all(sql, params) { await mutex.idle(); return direct.all(sql, params); },
    async get(sql, params) { await mutex.idle(); return direct.get(sql, params); },
    async run(sql, params) { await mutex.idle(); return direct.run(sql, params); },
    async exec(sql) { await mutex.idle(); return direct.exec(sql); },

    transaction<T>(fn: (tx: DbExecutor) => Promise<T>, opts: TransactionOptions = {}): Promise<T> {
      return mutex.runExclusive(async () => {
        // PRAGMA foreign_keys 在交易內是 no-op，必須在 BEGIN 之前切換
        let restoreFk: number | null = null;
        if (opts.foreignKeysOff) {
          const cur = raw.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number } | undefined;
          restoreFk = Number(cur?.foreign_keys ?? 0);
          raw.exec('PRAGMA foreign_keys = OFF');
        }
        try {
          raw.exec('BEGIN IMMEDIATE');
          try {
            const result = await fn(direct);
            raw.exec('COMMIT');
            return result;
          } catch (e) {
            try { raw.exec('ROLLBACK'); } catch { /* 交易可能已被 SQLite 自動回滾 */ }
            throw e;
          }
        } finally {
          if (restoreFk !== null) raw.exec(`PRAGMA foreign_keys = ${restoreFk ? 'ON' : 'OFF'}`);
        }
      });
    },

    async close() {
      if (closed) return;
      await mutex.idle();
      closed = true;
      cache.clear();
      raw.close();
    },
  };
}
