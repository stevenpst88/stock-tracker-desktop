// 網頁版 adapter：@libsql/client（Turso）。
// - 一般查詢直接 client.execute
// - 交易用 client.transaction('write')（BEGIN IMMEDIATE），同一個 Db 物件上的交易在程序內排隊；
//   跨程序／跨 serverless instance 的寫入由資料庫端序列化，遇到 SQLITE_BUSY 會整筆重試。
// - @libsql/client 連線預設 PRAGMA foreign_keys = ON（本機 file: 實測如此；Turso 也應視為會強制），
//   共用的 service 不得依賴 ON DELETE CASCADE。交易中無法關閉外鍵，foreignKeysOff 改用
//   PRAGMA defer_foreign_keys（延到 COMMIT 才檢查；整批取代後仍不一致 → COMMIT 失敗並整筆還原）。
// 注意（本機 file: DB，只用於測試）：
// - 請用 `file:` URL，不要用 `:memory:`（in-memory DB 只存在於單一連線）。
// - 本機驅動是同步的，busy 等待會卡住整條 JS 執行緒；同一執行緒內兩個 client 搶寫入鎖會互卡到 timeout。
//   要模擬多個 instance 請用 worker_threads / 子程序（見 scripts/test-db-core.mts）。
import { createClient } from '@libsql/client';
import type { Client, Config, InArgs, InStatement, ResultSet, Transaction } from '@libsql/client';
import { Mutex } from './mutex.ts';
import type { Db, DbExecutor, RunResult, Row, SqlParams, TransactionOptions } from './types.ts';

const BUSY_RETRIES = 8;
const LOCAL_BUSY_TIMEOUT_MS = 5000;

export interface LibsqlDb extends Db {
  readonly kind: 'libsql';
  readonly client: Client;
}

type Executable = Pick<Client, 'execute' | 'executeMultiple'> | Pick<Transaction, 'execute' | 'executeMultiple'>;

function toPlainRows<T>(rs: ResultSet): T[] {
  const cols = rs.columns;
  return rs.rows.map(r => {
    const o: Record<string, unknown> = {};
    for (let i = 0; i < cols.length; i++) {
      const v = r[i];
      o[cols[i]] = v instanceof ArrayBuffer ? new Uint8Array(v) : v;
    }
    return o as T;
  });
}

function stmt(sql: string, params: SqlParams): InStatement {
  return { sql, args: params as unknown as InArgs };
}

function executor(target: Executable): DbExecutor {
  return {
    async all<T = Row>(sql: string, params: SqlParams = []): Promise<T[]> {
      return toPlainRows<T>(await target.execute(stmt(sql, params)));
    },
    async get<T = Row>(sql: string, params: SqlParams = []): Promise<T | undefined> {
      return toPlainRows<T>(await target.execute(stmt(sql, params)))[0];
    },
    async run(sql: string, params: SqlParams = []): Promise<RunResult> {
      const rs = await target.execute(stmt(sql, params));
      return { changes: rs.rowsAffected, lastInsertRowid: Number(rs.lastInsertRowid ?? 0) };
    },
    async exec(sql: string): Promise<void> {
      await target.executeMultiple(sql);
    },
  };
}

export function isBusyError(e: unknown): boolean {
  const err = e as { code?: string; message?: string; cause?: { code?: string } };
  const code = String(err?.code ?? err?.cause?.code ?? '');
  return /SQLITE_BUSY|SQLITE_LOCKED/.test(code) || /database is locked|SQLITE_BUSY/i.test(String(err?.message ?? ''));
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export function createLibsqlDb(source: Client | Config): LibsqlDb {
  const client = 'execute' in source ? source : createClient({
    intMode: 'number',
    // 本機 file: DB：給 busy timeout，讓不同程序／執行緒的 BEGIN IMMEDIATE 等鎖而不是立刻 SQLITE_BUSY
    ...(source.url.startsWith('file:') ? { timeout: LOCAL_BUSY_TIMEOUT_MS } : {}),
    ...source,
  });
  const mutex = new Mutex();
  const base = executor(client);

  return {
    kind: 'libsql',
    client,
    ...base,

    transaction<T>(fn: (tx: DbExecutor) => Promise<T>, opts: TransactionOptions = {}): Promise<T> {
      return mutex.runExclusive(async () => {
        for (let attempt = 0; ; attempt++) {
          let tx: Transaction | null = null;
          try {
            tx = await client.transaction('write');
            if (opts.foreignKeysOff) await tx.execute('PRAGMA defer_foreign_keys = ON');
            const result = await fn(executor(tx));
            await tx.commit();
            return result;
          } catch (e) {
            if (tx) { try { await tx.rollback(); } catch { /* 已關閉 */ } }
            if (isBusyError(e) && attempt < BUSY_RETRIES) {
              await sleep(20 * 2 ** attempt + Math.random() * 20);
              continue;
            }
            throw e;
          } finally {
            if (tx) tx.close();
          }
        }
      });
    },

    async close() {
      await mutex.idle();
      client.close();
    },
  };
}
