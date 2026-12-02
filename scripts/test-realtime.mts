// 執行：node --experimental-strip-types --no-warnings scripts/test-realtime.mts （Node 22）
// 台股即時報價：交易時段判斷、盤中快取壓縮、證交所 MIS 解析與批次抓取、Yahoo 備援；不連網路。
import assert from 'node:assert/strict';
import { isTwTradingSession, isQuoteStale, pollIntervalMs, LIVE_POLL_MS, IDLE_POLL_MS } from '../shared/twHours.ts';
import { parseMisMessages, fetchTwseMisQuotes } from '../server/providers/twseMisProvider.ts';
import type { FetchLike } from '../server/providers/twseMisProvider.ts';
import { TwQuoteProvider } from '../server/providers/twQuoteProvider.ts';
import { YahooFinanceProvider } from '../server/providers/yahooFinanceProvider.ts';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

/** 台北時間 → epoch ms（2026-12-02 是週三） */
const tw = (day: number, hh: number, mm: number) => Date.UTC(2026, 11, day, hh - 8, mm);

await test('交易時段：週一至週五 09:00–13:35（台北），週末與盤外不是', () => {
  assert.equal(isTwTradingSession(tw(2, 8, 59)), false);
  assert.equal(isTwTradingSession(tw(2, 9, 0)), true);
  assert.equal(isTwTradingSession(tw(2, 13, 34)), true);
  assert.equal(isTwTradingSession(tw(2, 13, 35)), false);
  assert.equal(isTwTradingSession(tw(5, 10, 0)), false); // 12/05 週六
  assert.equal(isTwTradingSession(tw(6, 10, 0)), false); // 週日
  assert.equal(pollIntervalMs(tw(2, 10, 0)), LIVE_POLL_MS);
  assert.equal(pollIntervalMs(tw(2, 15, 0)), IDLE_POLL_MS);
});

await test('快取過期：盤中 TTL 壓到 15 秒、盤後用設定值、盤中抓的快取收盤後作廢', () => {
  const ttl = 900;
  assert.equal(isQuoteStale(tw(2, 10, 0), ttl, tw(2, 10, 0) + 10_000), false);
  assert.equal(isQuoteStale(tw(2, 10, 0), ttl, tw(2, 10, 0) + 20_000), true);
  assert.equal(isQuoteStale(tw(2, 15, 0), ttl, tw(2, 15, 0) + 600_000), false); // 盤後 10 分鐘內仍有效
  assert.equal(isQuoteStale(tw(2, 15, 0), ttl, tw(2, 15, 0) + 901_000), true);
  assert.equal(isQuoteStale(tw(2, 13, 34), ttl, tw(2, 13, 36)), true); // 13:34 抓的，收盤後要重抓最終價
  assert.equal(isQuoteStale(tw(2, 10, 0), 5, tw(2, 10, 0) + 6_000), true); // 設定值比 15 秒短時以設定為準
});

await test('parseMisMessages：成交價、漲跌、張→股；查無代碼與無法判讀的列略過', () => {
  const q = parseMisMessages([
    { c: '2330', n: '台積電', z: '2300.0000', y: '2280.0000', v: '1234' },
    { c: '2330' },                                       // otc_2330 查無此股
    { c: '0050', n: '元大台灣50', z: '-', y: '97.9000', v: '0' }, // 尚未成交 → 昨收
    { c: '9999', n: '壞資料', z: '-', y: '-' },
    { c: '2454', n: '聯發科', z: '-', y: '4160', v: '3302', trade: { z: '4195.0000' }, b: '4185_4180', a: '4190_4195' }, // 該 tick 沒成交 → 用最近一筆
    { c: '2317', n: '鴻海', z: '-', y: '226.5', v: '10', b: '227.0_226.5', a: '227.5_228' },                           // 沒有 trade → 買賣中間值
  ], new Date('2026-12-02T01:00:00Z'));
  assert.equal(q.length, 4);
  assert.equal(q.find(x => x.stockCode === '2454')!.price, 4195);
  assert.equal(q.find(x => x.stockCode === '2317')!.price, 227.25);
  const tsmc = q.find(x => x.stockCode === '2330')!;
  assert.equal(tsmc.price, 2300);
  assert.equal(tsmc.changeAbs, 20);
  assert.ok(Math.abs(tsmc.changePct - (20 / 2280) * 100) < 1e-9);
  assert.equal(tsmc.volume, 1_234_000);
  assert.equal(tsmc.isDelayed, false);
  const etf = q.find(x => x.stockCode === '0050')!;
  assert.equal(etf.price, 97.9);
  assert.equal(etf.changeAbs, 0);
});

const okFetch = (msgArray: unknown): FetchLike => async () => ({ ok: true, status: 200, json: async () => ({ msgArray }) });

await test('fetchTwseMisQuotes：tse 與 otc 一次批次查、任何失敗都回空陣列不丟錯', async () => {
  let url = '';
  const spy: FetchLike = async u => { url = u; return { ok: true, status: 200, json: async () => ({ msgArray: [] }) }; };
  await fetchTwseMisQuotes(['2330', '00878', 'bad code!'], spy);
  const exCh = decodeURIComponent(new URL(url).searchParams.get('ex_ch')!);
  assert.equal(exCh, 'tse_2330.tw|otc_2330.tw|tse_00878.tw|otc_00878.tw');
  assert.deepEqual(await fetchTwseMisQuotes(['2330'], async () => ({ ok: false, status: 403, json: async () => ({}) })), []);
  assert.deepEqual(await fetchTwseMisQuotes(['2330'], async () => { throw new Error('boom'); }), []);
  assert.deepEqual(await fetchTwseMisQuotes(['2330'], async () => ({ ok: true, status: 200, json: async () => ({ html: 'changed' }) })), []);
});

await test('TwQuoteProvider：證交所有的用即時、沒有的逐檔退 Yahoo、全掛也全退 Yahoo', async () => {
  const yahooCalls: string[] = [];
  const orig = YahooFinanceProvider.prototype.fetchQuote;
  YahooFinanceProvider.prototype.fetchQuote = async function (code: string) {
    yahooCalls.push(code);
    return { stockCode: code, price: 11, changeAbs: 0, changePct: 0, volume: 0, fetchedAt: 'y', isDelayed: true };
  };
  try {
    const p = new TwQuoteProvider({ fetchImpl: okFetch([{ c: '2330', n: '台積電', z: '2300', y: '2280', v: '1' }]) });
    const r = await p.fetchQuotes(['2330', '0050']);
    assert.equal(r.find(x => x.stockCode === '2330')!.isDelayed, false);
    assert.equal(r.find(x => x.stockCode === '0050')!.price, 11);
    assert.deepEqual(yahooCalls, ['0050']);

    yahooCalls.length = 0;
    const down = new TwQuoteProvider({ fetchImpl: async () => { throw new Error('blocked'); } });
    const all = await down.fetchQuotes(['2330', '0050']);
    assert.deepEqual(yahooCalls.sort(), ['0050', '2330']);
    assert.ok(all.every(x => x.isDelayed));
    assert.equal((await down.fetchQuote('2454')).price, 11);
  } finally {
    YahooFinanceProvider.prototype.fetchQuote = orig;
  }
  assert.equal(new TwQuoteProvider().name, 'yahoo');
});

console.log(`\n${passed} passed`);
