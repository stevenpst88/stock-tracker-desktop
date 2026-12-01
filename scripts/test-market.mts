// 執行：node --experimental-strip-types --no-warnings scripts/test-market.mts （Node 22）
// 行情的純計算（均線、疊加正規化）與 MarketService 快取；不連網路。
import assert from 'node:assert/strict';
import { alignCloses, normalizeOverlay, rangeStart, sma } from '../shared/market.ts';
import type { MarketBar } from '../shared/market.ts';
import { MarketService, MA_WARMUP_DAYS } from '../server/services/market.ts';
import type { IMarketDataProvider } from '../server/providers/IPriceProvider.ts';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

await test('sma：前 n-1 筆為 null，之後為移動平均', () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.deepEqual(sma([10], 5), [null]);
  assert.deepEqual(sma([], 5), []);
});

await test('normalizeOverlay：以各自第一筆為 0%、日期聯集排序', () => {
  const rows = normalizeOverlay({
    taiex: [{ date: '2026-11-03', close: 100 }, { date: '2026-11-04', close: 110 }],
    nasdaq: [{ date: '2026-11-03', close: 200 }, { date: '2026-11-04', close: 190 }],
  });
  assert.deepEqual(rows, [
    { date: '2026-11-03', taiex: 0, nasdaq: 0 },
    { date: '2026-11-04', taiex: 10, nasdaq: -5 },
  ]);
});

await test('normalizeOverlay：休市日沿用前一筆、序列開始前留空、忽略 0 與非數字', () => {
  const rows = normalizeOverlay({
    taiex: [{ date: '2026-11-03', close: 100 }, { date: '2026-11-05', close: 102 }],
    nasdaq: [{ date: '2026-11-04', close: 50 }, { date: '2026-11-05', close: 0 }, { date: '2026-11-06', close: 55 }],
    wti: [],
  });
  assert.deepEqual(rows, [
    { date: '2026-11-03', taiex: 0 },
    { date: '2026-11-04', taiex: 0, nasdaq: 0 },
    { date: '2026-11-05', taiex: 2, nasdaq: 0 },
    { date: '2026-11-06', taiex: 2, nasdaq: 10 },
  ]);
});

await test('alignCloses：實際收盤價對齊、休市日沿用前一筆', () => {
  const rows = alignCloses({
    usdTwd: [{ date: '2026-11-03', close: 32.5 }, { date: '2026-11-05', close: 32.9 }],
    nasdaq: [{ date: '2026-11-04', close: 24000 }],
  });
  assert.deepEqual(rows, [
    { date: '2026-11-03', usdTwd: 32.5 },
    { date: '2026-11-04', usdTwd: 32.5, nasdaq: 24000 },
    { date: '2026-11-05', usdTwd: 32.9, nasdaq: 24000 },
  ]);
});

await test('rangeStart：月份與暖身天數', () => {
  const now = new Date('2026-12-01T12:00:00');
  assert.equal(rangeStart('1mo', now).getMonth(), 10);
  assert.equal(rangeStart('1y', now).getFullYear(), 2025);
  const w = rangeStart('3mo', now, 10);
  assert.equal(w.toISOString().slice(0, 10) < rangeStart('3mo', now).toISOString().slice(0, 10), true);
});

await test('MarketService：報價快取 60 秒、部分失敗照常回傳、全失敗不快取', async () => {
  let t = 1_000_000;
  let calls = 0;
  let failAll = false;
  const provider: IMarketDataProvider = {
    async fetchTickerQuote(ticker) {
      calls++;
      if (failAll || ticker === 'BZ=F') return null;
      return { value: 10, change: 1, changePct: 10, time: '2026-12-01T00:00:00Z' };
    },
    async fetchTickerBars() { return []; },
  };
  const m = new MarketService(provider, () => t);
  const b1 = await m.getBoard();
  assert.equal(calls, 5);
  assert.deepEqual(b1.failed, ['brent']);
  assert.equal(b1.quotes.usdTwd?.value, 10);
  await m.getBoard();
  assert.equal(calls, 5, '60 秒內用快取');
  t += 61_000;
  failAll = true;
  const b2 = await m.getBoard();
  assert.equal(b2.failed.length, 5);
  assert.equal(calls, 10);
  await m.getBoard();
  assert.equal(calls, 15, '全部失敗不快取，下次重抓');
});

await test('MarketService：日 K 多抓均線暖身期、用對代號、快取 15 分鐘', async () => {
  let t = Date.parse('2026-12-01T12:00:00Z');
  const seen: { ticker: string; from: Date }[] = [];
  const bars: MarketBar[] = [{ date: '2026-11-30', open: 1, high: 2, low: 0.5, close: 1.5, volume: 9 }];
  const provider: IMarketDataProvider = {
    async fetchTickerQuote() { return null; },
    async fetchTickerBars(ticker, from) { seen.push({ ticker, from }); return bars; },
  };
  const m = new MarketService(provider, () => t);
  assert.deepEqual(await m.getHistory('nasdaq', '3mo'), bars);
  assert.equal(seen[0].ticker, '^IXIC');
  const expectFrom = rangeStart('3mo', new Date(t), MA_WARMUP_DAYS).getTime();
  assert.ok(Math.abs(seen[0].from.getTime() - expectFrom) < 1000);
  await m.getHistory('nasdaq', '3mo');
  assert.equal(seen.length, 1);
  t += 16 * 60_000;
  await m.getHistory('nasdaq', '3mo');
  assert.equal(seen.length, 2);
});

console.log(`\n${passed} tests passed`);
