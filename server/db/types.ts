// 與傳輸／資料庫實作無關的 async Db 介面。
// 桌面版：node:sqlite DatabaseSync 包成 Promise（sqliteAdapter.ts）
// 網頁版：@libsql/client（Turso），交易用 client.transaction('write')（libsqlAdapter.ts）
//
// 注意：server/ 底下的 import 一律寫 .ts 副檔名、型別一律用 `import type`，
// 讓 `node --experimental-strip-types` 可以直接跑 scripts/test-*.mts。

export type SqlValue = string | number | bigint | null | Uint8Array;
export type SqlParams = readonly SqlValue[];

/** 一列資料（欄位名 → 值）。查詢端自行 cast 成具體 Row 型別 */
export type Row = Record<string, unknown>;

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

/** 單一連線／交易內可用的操作 */
export interface DbExecutor {
  all<T = Row>(sql: string, params?: SqlParams): Promise<T[]>;
  get<T = Row>(sql: string, params?: SqlParams): Promise<T | undefined>;
  run(sql: string, params?: SqlParams): Promise<RunResult>;
  /** 執行一段（可多句）不帶參數的 SQL */
  exec(sql: string): Promise<void>;
}

export interface TransactionOptions {
  /**
   * 交易期間暫時放寬外鍵檢查（整批匯入用）。
   * sqlite adapter：交易前 PRAGMA foreign_keys = OFF（之後可用 foreign_key_check 列出不一致）。
   * libsql adapter：PRAGMA defer_foreign_keys = ON（延到 COMMIT 檢查，仍不一致則整筆失敗）。
   */
  foreignKeysOff?: boolean;
}

export interface Db extends DbExecutor {
  readonly kind: 'sqlite' | 'libsql';
  /**
   * 寫入交易：fn 內請只用傳進來的 tx 下 SQL（不要用外層 db，避免死結或跑到交易外）。
   * fn 丟例外 → ROLLBACK 並把例外往外丟；否則 COMMIT 並回傳 fn 的結果。
   * 同一個 Db 物件上的交易會在程序內排隊，不會交錯。
   */
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>, opts?: TransactionOptions): Promise<T>;
  close(): Promise<void>;
}
