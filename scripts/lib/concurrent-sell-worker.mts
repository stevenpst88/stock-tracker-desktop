// test-db-core.mts 用的 worker：模擬一個獨立的網頁 instance（自己的 libsql client、自己的執行緒），
// 對同一個本機 file: DB 連續送出 FIFO 賣出。回報每筆成功或錯誤訊息。
import { parentPort, workerData } from 'node:worker_threads';
import { createLibsqlDb } from '../../server/db/libsqlAdapter.ts';
import { addTransaction } from '../../server/services/transactions.ts';

const { file, count, shares, tag } = workerData as { file: string; count: number; shares: number; tag: string };
const db = createLibsqlDb({ url: `file:${file}` });
const results: Array<{ ok: boolean; error?: string }> = [];
await Promise.all(Array.from({ length: count }, async (_, i) => {
  try {
    await addTransaction(db, {
      stockCode: 'TEST1', type: 'SELL', date: `2020-02-${String(i + 1).padStart(2, '0')}`,
      shares, pricePerShare: 12, brokerageFee: 0, transactionTax: 0, notes: tag,
    });
    results.push({ ok: true });
  } catch (e) {
    results.push({ ok: false, error: (e as Error).message });
  }
}));
await db.close();
parentPort!.postMessage(results);
