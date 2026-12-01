// schema 建立＋ migration_* 旗標遷移（v2–v5），桌面與網頁共用、async 執行。
// 連線層級設定（WAL、foreign_keys）不在這裡：桌面版在 electron/database/index.ts 設定。
import { SCHEMA_SQL } from './schema.ts';
import type { Db, DbExecutor } from './types.ts';

const FLAG_SQL = 'SELECT value FROM settings WHERE key = ?';
const SET_FLAG_SQL = 'INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)';

interface Migration {
  key: string;
  /** 回傳要寫進旗標的值（'done' / 'skipped'） */
  up: (tx: DbExecutor) => Promise<string>;
  log: string;
}

export const MIGRATIONS: Migration[] = [
  {
    // v2：修正 BUY 的 net_amount 計算（舊：-(gross - fee)，新：-(gross + fee)）
    key: 'migration_v2_buy_net',
    log: 'Migration v2: BUY net_amount corrected',
    up: async tx => {
      await tx.exec(`
        UPDATE transactions
        SET net_amount = -(shares * price_per_share + brokerage_fee)
        WHERE type = 'BUY'
      `);
      return 'done';
    },
  },
  {
    // v3：（已停用）原本會插入 8 支預設雷達股。那些是初版開發測試資料，不應強加給新使用者；
    // 仍寫入旗標避免之後改回時意外又跑一次。
    key: 'migration_v3_radar_defaults',
    log: 'Migration v3: skipped (no default stocks inserted)',
    up: async () => 'skipped',
  },
  {
    // v4：target_shares 從「張」改為「股」單位（× 1000）
    key: 'migration_v4_target_shares_to_股',
    log: 'Migration v4: target_shares 張 → 股 (×1000)',
    up: async tx => {
      await tx.exec(`
        UPDATE radar_stocks
        SET target_shares = target_shares * 1000
        WHERE target_shares IS NOT NULL
      `);
      return 'done';
    },
  },
  {
    // v5：stocks 新增 category（標的分類）與 industry（產業）。
    // 新 DB 由 schema 直接建立欄位；舊 DB 用 table_info 檢查後 ALTER，可重複執行
    key: 'migration_v5_stock_category_industry',
    log: 'Migration v5: stocks.category / stocks.industry added',
    up: async tx => {
      const cols = await tx.all<{ name: string }>('PRAGMA table_info(stocks)');
      const names = new Set(cols.map(c => c.name));
      if (!names.has('category')) await tx.exec('ALTER TABLE stocks ADD COLUMN category TEXT');
      if (!names.has('industry')) await tx.exec('ALTER TABLE stocks ADD COLUMN industry TEXT');
      return 'done';
    },
  },
];

/** 建表＋跑尚未執行過的遷移。可重複呼叫。回傳本次實際執行的遷移 key */
export async function initSchema(db: Db, log: (msg: string) => void = m => console.log(`[DB] ${m}`)): Promise<string[]> {
  await db.exec(SCHEMA_SQL);
  const applied: string[] = [];
  // 先在交易外看一次，已完成的就不必開寫入交易（網頁版冷啟動時省往返）
  const doneRows = await db.all<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'migration\\_%' ESCAPE '\\'");
  const done = new Set(doneRows.map(r => r.key));
  for (const m of MIGRATIONS) {
    if (done.has(m.key)) continue;
    const ran = await db.transaction(async tx => {
      // 交易內再檢查一次旗標，避免兩個 instance 同時啟動時重跑（v2/v4 不是冪等的）
      if (await tx.get(FLAG_SQL, [m.key])) return false;
      const value = await m.up(tx);
      await tx.run(SET_FLAG_SQL, [m.key, value]);
      return true;
    });
    if (ran) {
      applied.push(m.key);
      log(m.log);
    }
  }
  return applied;
}
