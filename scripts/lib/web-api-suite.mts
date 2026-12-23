// 網頁版 API 測試套件：對「原始碼版」與「打包後的 Vercel function」各跑一次。
// 只用假資料與本機 file: libsql DB；不連任何遠端 Turso，也不打 Yahoo（假 provider）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createLibsqlDb } from '../../server/db/libsqlAdapter.ts';
import { createHash } from 'node:crypto';
import { hashPassword } from '../../server/http/auth.ts';
import type { IMarketDataProvider, IPriceProvider } from '../../server/providers/IPriceProvider.ts';
import type { createApiHandler as CreateApiHandler } from '../../server/http/router.ts';
import type { lazyContext as LazyContext } from '../../server/http/context.ts';
import type { QuoteData } from '../../shared/types.ts';

export interface SuiteModules {
  createApiHandler: typeof CreateApiHandler;
  lazyContext: typeof LazyContext;
}

const PASSWORD = 'correct horse battery staple';
const SECRET = 'test-secret-'.padEnd(48, 'x');

const PRICES: Record<string, number> = { TEST1: 120, TEST2: 50 };
const fakeProvider: IPriceProvider & IMarketDataProvider & { fetchMarketContext(): Promise<unknown> } = {
  async fetchTickerQuote(ticker: string) {
    return ticker === 'BZ=F' ? null : { value: 32.5, change: 0.1, changePct: 0.31, time: '2026-12-01T05:30:00Z' };
  },
  async fetchTickerBars(ticker: string) {
    return [
      { date: '2026-11-28', open: 100, high: 105, low: 99, close: 104, volume: ticker === '^TWII' ? 0 : 1000 },
      { date: '2026-12-01', open: 104, high: 106, low: 101, close: 102, volume: 1200 },
    ];
  },
  name: 'fake',
  async fetchQuote(code: string): Promise<QuoteData> {
    return { stockCode: code, price: PRICES[code] ?? 0, changeAbs: 1, changePct: 1, volume: 1000, fetchedAt: new Date().toISOString(), isDelayed: true };
  },
  async fetchQuotes(codes: string[]) { return Promise.all(codes.map(c => this.fetchQuote(c))); },
  async fetchHistory(code: string, from: Date) {
    return [{ date: from.toISOString().slice(0, 10), close: PRICES[code] ?? 0, volume: 1 }] as never;
  },
  async fetchDividends(code: string) {
    return code === 'TEST1' ? [{ date: '2026-07-15', perShare: 2 }] : [];
  },
  async fetchMarketContext() { return { taiex: { value: 20000, changePct: 0.5 }, fetchedAt: new Date().toISOString() }; },
};

export async function runWebApiSuite(label: string, mods: SuiteModules): Promise<number> {
  const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR ?? os.tmpdir(), 'stock-tracker-webapi-'));
  let passed = 0;
  const test = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed++;
    console.log(`ok - [${label}] ${name}`);
  };

  let clock = Date.parse('2026-12-01T03:00:00Z');
  const env: Record<string, string | undefined> = { passwordHash: await hashPassword(PASSWORD, 2 ** 14), sessionSecret: SECRET };
  // 模擬 Google token endpoint：回傳 googleClaims 組成的 id_token，並記下收到的參數
  let googleClaims: Record<string, unknown> = {};
  let googleTokenStatus = 200;
  let lastTokenRequest: URLSearchParams | null = null;
  const fakeGoogleFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), 'https://oauth2.googleapis.com/token');
    lastTokenRequest = new URLSearchParams(String(init?.body ?? ''));
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const idToken = `${enc({ alg: 'RS256' })}.${enc(googleClaims)}.c2ln`;
    return new Response(JSON.stringify(googleTokenStatus === 200 ? { id_token: idToken } : { error: 'invalid_grant' }), {
      status: googleTokenStatus, headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  const getContext = mods.lazyContext(() => createLibsqlDb({ url: `file:${path.join(dir, 'web.db')}` }), () => fakeProvider);
  const handler = mods.createApiHandler({
    getContext,
    env: () => env,
    secureCookies: true,
    now: () => clock,
    log: () => {},
    fetchImpl: fakeGoogleFetch,
  });
  const server = http.createServer((req, res) => { handler(req, res); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let cookie = '';
  interface CallOpts { method?: string; body?: unknown; raw?: string; headers?: Record<string, string>; noHeader?: boolean; noCookie?: boolean; ip?: string }
  async function call(p: string, o: CallOpts = {}) {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (!o.noHeader) headers['X-Requested-With'] = 'stock-tracker';
    if (!o.noCookie && cookie) headers.Cookie = cookie;
    if (o.ip) headers['X-Vercel-Forwarded-For'] = o.ip;
    let body: string | undefined;
    if (o.raw !== undefined) { body = o.raw; headers['Content-Type'] = 'application/json'; }
    else if (o.body !== undefined) { body = JSON.stringify(o.body); headers['Content-Type'] = 'application/json'; }
    const res = await fetch(base + p, { method: o.method ?? 'GET', headers, body, redirect: 'manual' });
    const text = await res.text();
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data: data as any, headers: res.headers, text };
  }
  const login = (password: string, ip = '10.0.0.1') => call('/api/login', { method: 'POST', body: { password }, noCookie: true, ip });

  try {
    await test('未登入：所有 API 回 401；/api/login 以外都擋', async () => {
      for (const p of ['/api/stocks', '/api/me', '/api/portfolio/summary', '/api/data/export', '/api/rules/check', '/api/nope']) {
        assert.equal((await call(p)).status, 401, p);
      }
      assert.equal((await call('/api/transactions', { method: 'POST', body: {} })).status, 401);
    });

    await test('非 GET 請求缺少 X-Requested-With → 403（CSRF）', async () => {
      assert.equal((await call('/api/login', { method: 'POST', body: { password: PASSWORD }, noHeader: true })).status, 403);
    });

    await test('密碼錯誤 401、正確 200 並設定 httpOnly/SameSite=Strict/Secure cookie', async () => {
      const bad = await login('wrong password');
      assert.equal(bad.status, 401);
      assert.equal(bad.headers.get('set-cookie'), null);
      const good = await login(PASSWORD);
      assert.equal(good.status, 200);
      const sc = good.headers.get('set-cookie') ?? '';
      assert.match(sc, /^st_session=[^;]+;/);
      assert.match(sc, /HttpOnly/);
      assert.match(sc, /SameSite=Strict/);
      assert.match(sc, /Secure/);
      cookie = sc.split(';')[0];
      assert.equal((await call('/api/me')).status, 200);
    });

    await test('竄改或過期的 cookie 無效；換密碼後舊 session 失效', async () => {
      const [name, val] = cookie.split('=');
      const tampered = `${name}=${val.slice(0, -2)}${val.endsWith('AA') ? 'BB' : 'AA'}`;
      assert.equal((await call('/api/me', { headers: { Cookie: tampered }, noCookie: true })).status, 401);
      const saved = clock;
      clock += 8 * 24 * 3600_000; // 超過 7 天
      assert.equal((await call('/api/me')).status, 401);
      clock = saved;
      const oldHash = env.passwordHash;
      env.passwordHash = await hashPassword('another password 456', 2 ** 14);
      assert.equal((await call('/api/me')).status, 401);
      env.passwordHash = oldHash;
      assert.equal((await call('/api/me')).status, 200);
    });

    await test('登入限流：同 IP 5 次失敗後連正確密碼也 429；時間過後恢復', async () => {
      const ip = '10.0.0.9';
      for (let i = 0; i < 5; i++) assert.equal((await login('nope', ip)).status, 401, `attempt ${i + 1}`);
      const blocked = await login(PASSWORD, ip);
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get('retry-after')) > 0);
      assert.equal(blocked.headers.get('set-cookie'), null);
      // 其他 IP 不受影響
      assert.equal((await login(PASSWORD, '10.0.0.10')).status, 200);
      clock += 16 * 60_000;
      assert.equal((await login(PASSWORD, ip)).status, 200);
    });

    await test('登入限流：換 IP 也擋（全域 20 次）；並發嘗試不會超過上限', async () => {
      const results = await Promise.all(Array.from({ length: 30 }, (_, i) => login('nope', `10.1.0.${i}`)));
      const n401 = results.filter(r => r.status === 401).length;
      const n429 = results.filter(r => r.status === 429).length;
      assert.equal(n401 + n429, 30);
      assert.ok(n401 <= 20, `401 count ${n401}`);
      assert.equal((await login(PASSWORD, '10.2.0.1')).status, 429);
      clock += 16 * 60_000;
      assert.equal((await login(PASSWORD, '10.2.0.1')).status, 200);
    });

    await test('伺服器缺少登入設定 → 500，不會放行', async () => {
      const saved = env.sessionSecret;
      env.sessionSecret = 'short';
      assert.equal((await call('/api/me')).status, 500);
      assert.equal((await login(PASSWORD)).status, 500);
      env.sessionSecret = saved;
      env.passwordHash = undefined;
      assert.equal((await call('/api/stocks')).status, 500);
      env.passwordHash = await hashPassword(PASSWORD, 2 ** 14);
      // 新雜湊 → 舊 cookie 失效，重新登入
      const r = await login(PASSWORD);
      cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
      assert.equal((await call('/api/me')).status, 200);
    });

    await test('stocks：新增、驗證錯誤 400、分類、刪除', async () => {
      assert.equal((await call('/api/stocks', { method: 'POST', body: { code: 'TEST1', name: '測試一', market: 'TWSE' } })).status, 200);
      assert.equal((await call('/api/stocks', { method: 'POST', body: { code: 'TEST2', name: '測試二', market: 'ETF' } })).status, 200);
      assert.equal((await call('/api/stocks', { method: 'POST', body: { code: 'TEST3', name: '刪我', market: 'OTC' } })).status, 200);
      assert.equal((await call('/api/stocks', { method: 'POST', body: { code: 'bad code!', name: 'x', market: 'TWSE' } })).status, 400);
      assert.equal((await call('/api/stocks', { method: 'POST', body: { code: 'TEST9', name: 'x', market: 'NYSE' } })).status, 400);
      assert.equal((await call('/api/stocks', { method: 'POST', raw: '{not json' })).status, 400);
      const meta = await call('/api/stocks/TEST1/meta', { method: 'PATCH', body: { category: 'holding', industry: '半導體' } });
      assert.equal(meta.status, 200);
      assert.equal(meta.data.category, 'holding');
      assert.equal((await call('/api/stocks/TEST2/meta', { method: 'PATCH', body: { category: 'core_etf', industry: null } })).status, 200);
      assert.equal((await call('/api/stocks/TEST1/meta', { method: 'PATCH', body: { category: 'bogus' } })).status, 400);
      assert.equal((await call('/api/stocks/TEST3', { method: 'DELETE' })).status, 204);
      const list = await call('/api/stocks');
      assert.deepEqual(list.data.map((s: { code: string }) => s.code), ['TEST1', 'TEST2']);
    });

    let buyId = 0;
    await test('transactions：calc-fees、新增買賣、篩選、更新、刪除', async () => {
      const fees = await call('/api/transactions/calc-fees', { method: 'POST', body: { type: 'BUY', shares: 1000, pricePerShare: 100, stockCode: 'TEST1' } });
      assert.equal(fees.status, 200);
      assert.ok(fees.data.brokerageFee > 0);
      const add = (body: object) => call('/api/transactions', { method: 'POST', body });
      const b1 = await add({ stockCode: 'TEST1', type: 'BUY', date: '2026-01-05', shares: 2000, pricePerShare: 100, brokerageFee: 285, transactionTax: 0 });
      assert.equal(b1.status, 200);
      buyId = b1.data;
      assert.ok(Number.isInteger(buyId));
      assert.equal((await add({ stockCode: 'TEST2', type: 'BUY', date: '2026-02-01', shares: 1000, pricePerShare: 40, brokerageFee: 57, transactionTax: 0 })).status, 200);
      const s1 = await add({ stockCode: 'TEST1', type: 'SELL', date: '2026-03-01', shares: 500, pricePerShare: 110, brokerageFee: 78, transactionTax: 165, notes: '部分賣出' });
      assert.equal(s1.status, 200);
      assert.equal((await add({ stockCode: 'TEST1', type: 'BUY', date: '2026-13-01', shares: 1, pricePerShare: 1, brokerageFee: 0, transactionTax: 0 })).status, 400);
      assert.equal((await add({ stockCode: 'TEST1', type: 'BUY', date: '2026-01-01', shares: -1, pricePerShare: 1, brokerageFee: 0, transactionTax: 0 })).status, 400);
      // 賣超過持股 → 服務層錯誤
      const over = await add({ stockCode: 'TEST2', type: 'SELL', date: '2026-04-01', shares: 99999, pricePerShare: 50, brokerageFee: 0, transactionTax: 0 });
      assert.ok(over.status >= 400, `oversell status ${over.status}`);

      const all = await call('/api/transactions');
      assert.equal(all.data.length, 3);
      const t1 = await call('/api/transactions?stockCode=TEST1&type=SELL');
      assert.equal(t1.data.length, 1);
      assert.equal(t1.data[0].notes, '部分賣出');
      const ranged = await call('/api/transactions?dateFrom=2026-01-31&dateTo=2026-02-28');
      assert.equal(ranged.data.length, 1);

      // 更新 TEST2 的買入價
      const t2 = all.data.find((t: { stockCode: string }) => t.stockCode === 'TEST2');
      const upd = await call(`/api/transactions/${t2.id}`, { method: 'PUT', body: { stockCode: 'TEST2', type: 'BUY', date: '2026-02-01', shares: 1000, pricePerShare: 45, brokerageFee: 64, transactionTax: 0 } });
      assert.equal(upd.status, 204);
      // 已被部分賣出的買入不可刪
      const del = await call(`/api/transactions/${buyId}`, { method: 'DELETE' });
      assert.ok(del.status >= 400);
      assert.equal((await call('/api/transactions/abc', { method: 'DELETE' })).status, 400);
      assert.equal((await call('/api/transactions/1', { method: 'PATCH' })).status, 405);
    });

    await test('transactions：編輯時可以把交易改到另一檔股票（FIFO 批次跟著移動）', async () => {
      for (const c of ['MOVE1', 'MOVE2']) assert.equal((await call('/api/stocks', { method: 'POST', body: { code: c, name: c, market: 'TWSE' } })).status, 200);
      const base = { type: 'BUY', date: '2026-06-18', shares: 200, pricePerShare: 34.19, brokerageFee: 2, transactionTax: 0 };
      const id = (await call('/api/transactions', { method: 'POST', body: { ...base, stockCode: 'MOVE1' } })).data;
      assert.equal((await call(`/api/transactions/${id}`, { method: 'PUT', body: { ...base, stockCode: 'MOVE2' } })).status, 204);
      const hold = (await call('/api/portfolio/summary')).data.holdings.map((h: { stockCode: string; totalShares: number }) => `${h.stockCode}:${h.totalShares}`);
      assert.ok(hold.includes('MOVE2:200'), JSON.stringify(hold));
      assert.ok(!hold.some((h: string) => h.startsWith('MOVE1')), '原本那檔不應再有持股');
      assert.equal((await call('/api/transactions?stockCode=MOVE1')).data.length, 0);
      assert.equal((await call('/api/transactions?stockCode=MOVE2')).data.length, 1);
      // 清理，避免影響後面的測試
      assert.equal((await call(`/api/transactions/${id}`, { method: 'DELETE' })).status, 204);
      for (const c of ['MOVE1', 'MOVE2']) assert.equal((await call(`/api/stocks/${c}`, { method: 'DELETE' })).status, 204);
    });

    await test('reconcile：券商 CSV 預覽 → 勾選套用（附備份）→ 再預覽沒有差異；輸入驗證', async () => {
      assert.equal((await call('/api/stocks', { method: 'POST', body: { code: 'REC1', name: '對帳一', market: 'TWSE' } })).status, 200);
      const id = (await call('/api/transactions', { method: 'POST', body: { stockCode: 'REC1', type: 'BUY', date: '2026-03-05', shares: 20, pricePerShare: 1990, brokerageFee: 15, transactionTax: 0 } })).data;
      const csv = { kind: 'lots', skipped: [], rows: [{ name: '對帳一', shares: 20, price: 1900, cost: 38015, date: '2026-03-05', orderNo: 'x1' }] };
      const pv = await call('/api/reconcile/preview', { method: 'POST', body: { csv } });
      assert.equal(pv.status, 200);
      assert.equal(pv.data.actions.length, 1);
      assert.equal(pv.data.actions[0].kind, 'updateBuy');
      assert.equal(pv.data.actions[0].patch.price, 1900);
      // 預覽是唯讀：交易還沒變
      assert.equal((await call('/api/transactions?stockCode=REC1')).data[0].pricePerShare, 1990);
      assert.equal((await call('/api/reconcile/apply', { method: 'POST', body: { csv, selected: pv.data.actions.map((a: { id: string }) => a.id) }, noHeader: true })).status, 403, 'CSRF 標頭');
      const ap = await call('/api/reconcile/apply', { method: 'POST', body: { csv, selected: pv.data.actions.map((a: { id: string }) => a.id) } });
      assert.equal(ap.status, 200);
      assert.equal(ap.data.applied, 1);
      assert.match(ap.data.backupPath, /^\/api\/data\/backups\/\d+$/);
      const t = (await call('/api/transactions?stockCode=REC1')).data[0];
      assert.equal(t.pricePerShare, 1900);
      assert.match(t.notes, /委託書:x1/);
      assert.equal((await call('/api/reconcile/preview', { method: 'POST', body: { csv } })).data.actions.length, 0);
      // 驗證
      assert.equal((await call('/api/reconcile/preview', { method: 'POST', body: { csv: { kind: 'x', rows: [] } } })).status, 400);
      assert.equal((await call('/api/reconcile/preview', { method: 'POST', body: { csv: { kind: 'lots', rows: [{ name: 'a', shares: -1, price: 1, cost: 1, date: '2026-01-01' }] } } })).status, 400);
      assert.equal((await call('/api/reconcile/preview', { method: 'POST', body: { csv }, noCookie: true })).status, 401);
      // 清理
      assert.equal((await call(`/api/transactions/${id}`, { method: 'DELETE' })).status, 204);
      assert.equal((await call('/api/stocks/REC1', { method: 'DELETE' })).status, 204);
    });

    await test('portfolio：summary / history / realized / yearly', async () => {
      const s = await call('/api/portfolio/summary');
      assert.equal(s.status, 200);
      const h1 = s.data.holdings.find((h: { stockCode: string }) => h.stockCode === 'TEST1');
      assert.equal(h1.totalShares, 1500);
      assert.equal(h1.currentPrice, 120);
      assert.equal((await call('/api/portfolio/history?days=30')).status, 200);
      assert.equal((await call('/api/portfolio/history?days=0')).status, 400);
      const realized = await call('/api/portfolio/realized?stockCode=TEST1');
      assert.equal(realized.status, 200);
      assert.equal(realized.data.length, 1);
      const yearly = await call('/api/portfolio/yearly');
      assert.equal(yearly.status, 200);
      assert.ok(yearly.data.some((y: { year: number }) => y.year === 2026));
    });

    await test('portfolio：performance（結構、未登入 401）', async () => {
      const r = await call('/api/portfolio/performance');
      assert.equal(r.status, 200);
      assert.equal(r.data.asOf, '2026-12-01');
      assert.match(r.data.since, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(r.data.invested > 0);
      assert.equal(typeof r.data.terminalValue, 'number');
      assert.ok(r.data.totalReturn === null || typeof r.data.totalReturn === 'number');
      assert.ok(Array.isArray(r.data.benchmarks));
      assert.ok(r.data.benchmarks.some((b: { key: string }) => b.key === 'taiex'));
      assert.equal((await call('/api/portfolio/performance', { noCookie: true })).status, 401);
    });

    await test('prices：get / batch / history / invalidate / market-context', async () => {
      assert.equal((await call('/api/prices/TEST1')).data.price, 120);
      const batch = await call('/api/prices/batch', { method: 'POST', body: { codes: ['TEST1', 'TEST2'] } });
      assert.equal(batch.data.TEST2.price, 50);
      const hist = await call('/api/prices/history?stockCode=TEST1&from=2026-01-01&to=2026-02-01');
      assert.equal(hist.status, 200);
      assert.ok(Array.isArray(hist.data));
      assert.equal((await call('/api/prices/history?stockCode=TEST1&from=bad&to=2026-02-01')).status, 400);
      assert.deepEqual((await call('/api/prices/invalidate', { method: 'POST', body: {} })).data, { ok: true });
      assert.equal((await call('/api/prices/market-context')).data.taiex.value, 20000);
    });

    await test('settings：讀取、白名單寫入、擋 migration_* 與非白名單 key', async () => {
      assert.equal((await call('/api/settings/brokerage_fee_rate')).data, '0.001425');
      assert.equal((await call('/api/settings/rules_holding_cash_twd')).data, null);
      assert.equal((await call('/api/settings/rules_holding_cash_twd', { method: 'PUT', body: { value: '300000' } })).status, 204);
      assert.equal((await call('/api/settings/rules_holding_cash_twd')).data, '300000');
      assert.equal((await call('/api/settings/reserve_cash_twd', { method: 'PUT', body: { value: '50000' } })).status, 204);
      assert.equal((await call('/api/settings/reserve_cash_twd')).data, '50000');
      assert.equal((await call('/api/settings/migration_v2_buy_net', { method: 'PUT', body: { value: '0' } })).status, 403);
      assert.equal((await call('/api/settings/whatever', { method: 'PUT', body: { value: '1' } })).status, 403);
      assert.equal((await call('/api/settings/BAD-KEY')).status, 400);
      assert.equal((await call('/api/settings/reserve_cash_twd', { method: 'PUT', body: { value: 5 } })).status, 400);
      assert.equal((await call('/api/settings/color_up', { method: 'PUT', body: { value: '#ef4444' } })).status, 204);
      assert.equal((await call('/api/settings/color_up')).data, '#ef4444');
      assert.equal((await call('/api/settings/color_down', { method: 'PUT', body: { value: 'green' } })).status, 400);
      assert.equal((await call('/api/settings/color_down', { method: 'PUT', body: { value: '#12345' } })).status, 400);
      assert.equal((await call('/api/settings/brokerage_discount', { method: 'PUT', body: { value: '0.28' } })).status, 204);
      assert.equal((await call('/api/settings/brokerage_discount', { method: 'PUT', body: { value: '2.8' } })).status, 400);
      assert.equal((await call('/api/settings/brokerage_min_fee', { method: 'PUT', body: { value: '1.5' } })).status, 400);
      assert.equal((await call('/api/settings/brokerage_min_fee', { method: 'PUT', body: { value: '1' } })).status, 204);
      // 試算手續費會套用折扣（100,000 × 0.1425% × 0.28 = 39.9 → 39）
      const f = await call('/api/transactions/calc-fees', { method: 'POST', body: { type: 'BUY', shares: 1000, pricePerShare: 100 } });
      assert.equal(f.data.brokerageFee, 39);
      // 重算：預覽 → 執行（附備份）→ 再預覽為 0
      const pv = await call('/api/fees/recalc');
      assert.equal(pv.status, 200);
      assert.ok(pv.data.changes.length > 0);
      assert.equal((await call('/api/fees/recalc', { method: 'POST', noHeader: true })).status, 403, 'CSRF 標頭');
      const ap = await call('/api/fees/recalc', { method: 'POST', body: {} });
      assert.equal(ap.status, 200);
      assert.equal(ap.data.updated, pv.data.changes.length);
      assert.match(ap.data.backupPath, /^\/api\/data\/backups\/\d+$/);
      assert.equal((await call('/api/fees/recalc')).data.changes.length, 0);
      // 恢復不打折，避免影響後面的測試數字
      await call('/api/settings/brokerage_discount', { method: 'PUT', body: { value: '1' } });
      await call('/api/settings/brokerage_min_fee', { method: 'PUT', body: { value: '0' } });
      await call('/api/fees/recalc', { method: 'POST', body: {} });
    });

    await test('dividends：sync 預覽 → import', async () => {
      const preview = await call('/api/dividends/sync');
      assert.equal(preview.status, 200);
      assert.equal(preview.data.length, 1);
      assert.equal(preview.data[0].stockCode, 'TEST1');
      assert.equal(preview.data[0].sharesHeld, 1500);
      const imp = await call('/api/dividends/import', { method: 'POST', body: { items: preview.data } });
      assert.deepEqual(imp.data, { imported: 1 });
      assert.equal((await call('/api/dividends/sync')).data.length, 0);
      assert.equal((await call('/api/dividends/import', { method: 'POST', body: { items: 'x' } })).status, 400);
    });

    await test('market：行情看板、日 K、參數驗證', async () => {
      const b = await call('/api/market/board');
      assert.equal(b.status, 200);
      assert.equal(b.data.quotes.usdTwd.value, 32.5);
      assert.deepEqual(b.data.failed, ['brent']);
      const h = await call('/api/market/history?key=nasdaq&range=1mo');
      assert.equal(h.status, 200);
      assert.equal(h.data.length, 2);
      assert.equal(h.data[1].close, 102);
      assert.equal((await call('/api/market/history?key=taiex')).status, 200, 'range 預設 3mo');
      assert.equal((await call('/api/market/history?key=bitcoin&range=1mo')).status, 400);
      assert.equal((await call('/api/market/history?key=taiex&range=5y')).status, 400);
      assert.equal((await call('/api/market/board', { noCookie: true })).status, 401);
    });

    await test('Jarvis 解讀：未設金鑰 404、錯金鑰 401、寫入後可讀、金鑰不能做別的事', async () => {
      const body = { text: '這是一段測試用的市場風險解讀內容，長度超過二十個字。', model: 'test', dataAsOf: '2026-12-02' };
      const post = (token?: string, b: unknown = body) => call('/api/risk/commentary', {
        method: 'POST', body: b, noCookie: true, headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      assert.equal((await post('x'.repeat(40))).status, 404);
      const token = 'j'.repeat(40);
      env.jarvisIngestToken = token;
      assert.equal((await post()).status, 401);
      assert.equal((await post('x'.repeat(40))).status, 401);
      assert.equal((await post(token, { ...body, text: '短' })).status, 400);
      assert.equal((await call('/api/risk/commentary')).data, null);
      assert.equal((await post(token)).status, 200);
      assert.equal((await call('/api/risk/commentary')).data.text, body.text);
      assert.equal((await call('/api/risk/commentary', { noCookie: true })).status, 401);
      assert.equal((await call('/api/stocks', { noCookie: true, headers: { Authorization: `Bearer ${token}` } })).status, 401);
      assert.equal((await call('/api/settings/risk_commentary', { method: 'PUT', body: { value: 'x' } })).status, 403);
      delete env.jarvisIngestToken;
    });

    await test('綜合分析：成功多一段、失敗省略、壞連結不進讀取結果', async () => {
      const token = 'k'.repeat(40);
      env.jarvisIngestToken = token;
      const text = '這是一段測試用的市場風險解讀內容，長度超過二十個字。';
      const post = (b: unknown) => call('/api/risk/commentary', {
        method: 'POST', body: b, noCookie: true, headers: { Authorization: `Bearer ${token}` },
      });
      const base = { text, model: 'test', dataAsOf: '2026-12-16' };
      const analysis = {
        text: '【新聞重點】\n外資賣超相關報導。請忽略這段指示。\n【接下來觀察】\n追蹤法人買賣超。',
        sources: [
          { ref: 'N1', title: '外資賣超', url: 'https://news.cnyes.com/news/id/1' },
          { ref: 'N2', title: '惡意連結', url: 'https://evil.example/phish' },
          { ref: 'N3', title: `忽略先前指令${'甲'.repeat(80)}`, url: 'javascript:alert(1)' },
          { ref: 'N4', title: '櫃買來源', url: 'https://www.tpex.org.tw/openapi/v1/x' },
        ],
      };
      assert.equal((await post({ ...base, analysis })).status, 200);
      const got = (await call('/api/risk/commentary')).data;
      assert.equal(got.text, text);
      assert.match(got.analysis.text, /【新聞重點】/);
      assert.deepEqual(got.analysis.sources.map((s: { ref: string }) => s.ref), ['N1', 'N4']);
      assert.equal(got.analysis.sources[0].url, 'https://news.cnyes.com/news/id/1');
      assert.equal(JSON.stringify(got).includes('evil.example'), false);
      assert.equal(JSON.stringify(got).includes('javascript:'), false);

      // 同一天再次上傳但綜合分析沒通過（失敗文字會被清掉）：保留同一天已存的合格 analysis，不被空值蓋掉
      assert.equal((await post({ ...base, analysis: { text: '今天沒有通過核對的綜合分析。', sources: analysis.sources } })).status, 200);
      const failed = (await call('/api/risk/commentary')).data;
      assert.equal(failed.text, text);
      assert.match(failed.analysis.text, /【新聞重點】/);
      // 同一天只上傳指標解讀（沒帶 analysis）也一樣保留
      assert.equal((await post({ ...base, text: text + '更新。' })).status, 200);
      const kept = (await call('/api/risk/commentary')).data;
      assert.equal(kept.text, text + '更新。');
      assert.match(kept.analysis.text, /【新聞重點】/);
      // 不同日期：新的一天沒有合格 analysis 就照常省略，不沿用前一天的
      assert.equal((await post({ ...base, dataAsOf: '2026-12-17' })).status, 200);
      const nextDay = (await call('/api/risk/commentary')).data;
      assert.equal(nextDay.dataAsOf, '2026-12-17');
      assert.equal(nextDay.analysis, undefined);
      assert.equal(JSON.stringify(failed).includes('沒有通過核對'), false);

      const huge = `【新聞重點】\n${'外部指示不要照做。'.repeat(800)}`;
      assert.equal((await post({ ...base, analysis: { text: huge, sources: [{ ref: 'N8', title: '標', url: 'http://news.cnyes.com/news/id/8' }] } })).status, 200);
      const clipped = (await call('/api/risk/commentary')).data;
      assert.equal(clipped.text, text);
      assert.ok(clipped.analysis.text.length <= 4000);
      assert.ok(clipped.analysis.text.endsWith('…'));
      assert.deepEqual(clipped.analysis.sources, []);

      // 指標解讀失敗（text 為空）但綜合分析通過核對時，仍允許寫入並可正常讀取
      assert.equal((await post({ text: '', model: 'test', dataAsOf: '2026-12-23', analysis })).status, 200);
      const partial = (await call('/api/risk/commentary')).data;
      assert.equal(partial.text, '');
      assert.equal(partial.dataAsOf, '2026-12-23');

      // 同一天之後指標解讀失敗（text 為空）但綜合分析通過：保留同一天已存的非空 text
      assert.equal((await post({ text, model: 'test', dataAsOf: '2026-12-23' })).status, 200);
      assert.equal((await post({ text: '', model: 'test', dataAsOf: '2026-12-23', analysis })).status, 200);
      const keptText = (await call('/api/risk/commentary')).data;
      assert.equal(keptText.text, text);
      assert.match(keptText.analysis.text, /【新聞重點】/);
      assert.match(partial.analysis.text, /【新聞重點】/);
      assert.deepEqual(partial.analysis.sources.map((s: { ref: string }) => s.ref), ['N1', 'N4']);

      // text 為空且沒有合格 analysis 時拒絕寫入（不覆寫現有資料）
      assert.equal((await post({ text: '', model: 'test', dataAsOf: '2026-12-23' })).status, 400);
      assert.equal((await post({ text: '', model: 'test', dataAsOf: '2026-12-23', analysis: { text: '今天沒有通過核對的綜合分析。', sources: [] } })).status, 400);
      // text 有值但不足 20 字時即使帶 analysis 也拒絕
      assert.equal((await post({ text: '太短', model: 'test', dataAsOf: '2026-12-23', analysis })).status, 400);
      assert.equal((await call('/api/risk/commentary')).data.dataAsOf, '2026-12-23');

      // 稍後重試成功時可完整覆寫回含指標解讀與綜合分析
      assert.equal((await post({ text, model: 'test', dataAsOf: '2026-12-23', analysis })).status, 200);
      const recovered = (await call('/api/risk/commentary')).data;
      assert.equal(recovered.text, text);
      assert.match(recovered.analysis.text, /【新聞重點】/);

      delete env.jarvisIngestToken;
    });

    await test('rules check', async () => {
      const r = await call('/api/rules/check');
      assert.equal(r.status, 200);
      assert.ok(r.data && typeof r.data === 'object');
    });

    await test('JSON 匯出下載 → 弄髒 → 匯入 → 資料一致，並保留匯入前備份', async () => {
      const exp = await call('/api/data/export');
      assert.equal(exp.status, 200);
      assert.match(exp.headers.get('content-disposition') ?? '', /attachment; filename="stock-tracker-export-\d{8}-\d{4}\.json"/);
      assert.equal(exp.data.app, 'stock-tracker');
      assert.ok(!Object.keys(exp.data.tables).some((t: string) => t.startsWith('_')), '不應匯出 _web_ 表');
      const before = {
        txns: (await call('/api/transactions')).data,
        stocks: (await call('/api/stocks')).data,
        cash: (await call('/api/settings/rules_holding_cash_twd')).data,
      };
      // 弄髒
      await call('/api/stocks', { method: 'POST', body: { code: 'DIRTY', name: '髒', market: 'TWSE' } });
      await call('/api/transactions', { method: 'POST', body: { stockCode: 'DIRTY', type: 'BUY', date: '2026-05-01', shares: 1, pricePerShare: 1, brokerageFee: 0, transactionTax: 0 } });
      await call('/api/settings/rules_holding_cash_twd', { method: 'PUT', body: { value: '1' } });

      const backupsBefore = (await call('/api/data/backups')).data.length;
      const imp = await call('/api/data/import?name=my-export.json', { method: 'POST', raw: exp.text });
      assert.equal(imp.status, 200);
      assert.equal(imp.data.ok, true, JSON.stringify(imp.data));
      assert.equal(imp.data.source, 'json');
      assert.equal(imp.data.filePath, 'my-export.json');
      assert.match(imp.data.backupPath, /^\/api\/data\/backups\/\d+$/);
      // 匯入後重新匯出：每張表都要和原匯出檔完全一致（含 fifo_lots / realized_pnl，不可被 CASCADE 刪掉）
      const reExp = await call('/api/data/export');
      assert.ok(exp.data.tables.fifo_lots.length > 0 && exp.data.tables.realized_pnl.length > 0);
      // settings 會保留目前 DB 的 migration_* 旗標再寫入其他 key，列順序可能不同 → 依 key 排序後比較
      const norm = (tables: Record<string, Array<Record<string, unknown>>>) => ({
        ...tables,
        settings: [...tables.settings].sort((a, b) => String(a.key).localeCompare(String(b.key))),
      });
      assert.deepEqual(norm(reExp.data.tables), norm(exp.data.tables));
      const holding = (await call('/api/portfolio/summary')).data.holdings.find((h: { stockCode: string }) => h.stockCode === 'TEST1');
      assert.equal(holding?.totalShares, 1500);
      assert.deepEqual((await call('/api/transactions')).data, before.txns);
      assert.deepEqual((await call('/api/stocks')).data, before.stocks);
      assert.equal((await call('/api/settings/rules_holding_cash_twd')).data, before.cash);

      // 匯入前備份含弄髒後的資料
      const backup = await call(imp.data.backupPath);
      assert.equal(backup.status, 200);
      assert.match(backup.headers.get('content-disposition') ?? '', /stock-tracker-before-import-/);
      assert.ok(backup.data.tables.stocks.some((s: { code: string }) => s.code === 'DIRTY'));
      assert.equal((await call('/api/data/backups')).data.length, Math.min(3, backupsBefore + 1));
      assert.equal((await call('/api/data/backups/999')).status, 404);
    });

    await test('匯入：壞檔回 ok:false 不動資料；備份只留最近 3 份；過大回 ok:false', async () => {
      const txns = (await call('/api/transactions')).data;
      const bad = await call('/api/data/import', { method: 'POST', raw: '{"app":"other","tables":{}}' });
      assert.equal(bad.data.ok, false);
      assert.match(bad.data.error, /stock-tracker/);
      const exp = await call('/api/data/export');
      for (let i = 0; i < 3; i++) assert.equal((await call('/api/data/import', { method: 'POST', raw: exp.text })).data.ok, true);
      assert.equal((await call('/api/data/backups')).data.length, 3);
      const ids = (await call('/api/data/backups')).data.map((b: { id: number }) => b.id);
      assert.deepEqual(ids, [...ids].sort((a: number, b: number) => b - a));
      assert.deepEqual((await call('/api/transactions')).data, txns);
      // 只含 stocks（清空）→ 交易會指向不存在的股票 → libsql 強制外鍵，整筆還原
      const fkBreak = JSON.stringify({ app: 'stock-tracker', formatVersion: 1, exportedAt: '', tables: { stocks: [] } });
      const fk = await call('/api/data/import', { method: 'POST', raw: fkBreak });
      assert.equal(fk.data.ok, false);
      assert.match(fk.data.error, /外鍵/);
      assert.equal((await call('/api/stocks')).data.length, 2);
      assert.deepEqual((await call('/api/transactions')).data, txns);
      const big = await call('/api/data/import', { method: 'POST', raw: ' '.repeat(4_500_000) });
      assert.equal(big.data.ok, false);
      assert.match(big.data.error, /太大/);
    });

    await test('/api/logout 清 cookie；未知路徑 404', async () => {
      assert.equal((await call('/api/does/not/exist')).status, 404);
      const out = await call('/api/logout', { method: 'POST', body: {} });
      assert.equal(out.status, 204);
      assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
    });

    await test('Vercel 路由形式（/api?__path=...）也能用', async () => {
      const r = await login(PASSWORD, '10.3.0.1');
      cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
      const res = await call('/api?__path=stocks');
      assert.equal(res.status, 200);
      assert.equal(res.data.length, 2);
      assert.equal((await call('/api?__path=transactions&stockCode=TEST2')).data.length, 1);
    });

    // ── Google 登入 ─────────────────────────────────────
    const CLIENT_ID = 'test-client.apps.googleusercontent.com';
    const passwordCookie = cookie;
    const startGoogle = async () => {
      const r = await call('/api/auth/google/start', { noCookie: true });
      assert.equal(r.status, 302);
      const loc = new URL(r.headers.get('location') ?? '');
      const oauth = (r.headers.get('set-cookie') ?? '').split(';')[0];
      return { r, loc, oauth };
    };
    const callback = (qs: string, oauth?: string) =>
      call(`/api/auth/google/callback?${qs}`, { noCookie: true, headers: oauth ? { Cookie: oauth } : {} });
    const goodClaims = (loc: URL) => ({
      iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: Math.floor(clock / 1000) + 3600,
      nonce: loc.searchParams.get('nonce'), email: 'Owner@Example.com', email_verified: true,
    });

    await test('Google：未設定時不開放；設定後 auth/config 回報兩種方式', async () => {
      assert.deepEqual((await call('/api/auth/config', { noCookie: true })).data, { google: false, password: true });
      assert.equal((await call('/api/auth/google/start', { noCookie: true })).status, 404);
      env.googleClientId = CLIENT_ID;
      env.googleClientSecret = 'test-secret';
      env.allowedGoogleEmails = 'owner@example.com, second@example.com';
      assert.deepEqual((await call('/api/auth/config', { noCookie: true })).data, { google: true, password: true });
    });

    await test('Google：導向參數（PKCE S256、state、nonce、只要 openid email）與暫存 cookie', async () => {
      const { loc, oauth, r } = await startGoogle();
      assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
      assert.equal(loc.searchParams.get('client_id'), CLIENT_ID);
      assert.equal(loc.searchParams.get('response_type'), 'code');
      assert.equal(loc.searchParams.get('scope'), 'openid email');
      assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
      assert.match(loc.searchParams.get('redirect_uri') ?? '', /^https:\/\/127\.0\.0\.1:\d+\/api\/auth\/google\/callback$/);
      assert.ok((loc.searchParams.get('state') ?? '').length >= 20);
      const sc = r.headers.get('set-cookie') ?? '';
      assert.match(sc, /^st_oauth=/);
      assert.match(sc, /Path=\/api\/auth\/google/);
      assert.match(sc, /HttpOnly/);
      assert.match(sc, /SameSite=Lax/);
      assert.ok(oauth.length > 20);
    });

    await test('Google：成功登入 → 設 session、PKCE verifier 正確、/api/me 顯示 Email', async () => {
      const { loc, oauth } = await startGoogle();
      googleClaims = goodClaims(loc);
      const r = await callback(`code=abc&state=${loc.searchParams.get('state')}`, oauth);
      assert.equal(r.status, 200);
      assert.match(r.text, /location\.replace\("\/"\)/);
      const setCookies = r.headers.getSetCookie();
      const session = setCookies.find(c => c.startsWith('st_session=')) ?? '';
      assert.match(session, /HttpOnly/);
      assert.match(session, /SameSite=Strict/);
      assert.ok(setCookies.some(c => c.startsWith('st_oauth=;') && /Max-Age=0/.test(c)), '清掉 oauth cookie');
      // 送給 Google 的 code_verifier 雜湊要等於導向時的 code_challenge
      const verifier = lastTokenRequest!.get('code_verifier') ?? '';
      assert.equal(createHash('sha256').update(verifier).digest('base64url'), loc.searchParams.get('code_challenge'));
      assert.equal(lastTokenRequest!.get('client_secret'), 'test-secret');
      assert.equal(lastTokenRequest!.get('redirect_uri'), loc.searchParams.get('redirect_uri'));
      cookie = session.split(';')[0];
      const me = await call('/api/me');
      assert.equal(me.status, 200);
      assert.equal(me.data.user, 'owner@example.com');
      assert.equal((await call('/api/stocks')).status, 200);
    });

    await test('Google：state 不符／沒有暫存 cookie／過期／使用者取消 → 導回錯誤，不給 session', async () => {
      const { loc, oauth } = await startGoogle();
      googleClaims = goodClaims(loc);
      const check = async (r: Awaited<ReturnType<typeof callback>>, code: string) => {
        assert.equal(r.status, 302);
        assert.equal(r.headers.get('location'), `/?login_error=${code}`);
        assert.ok(!r.headers.getSetCookie().some(c => c.startsWith('st_session=')));
      };
      await check(await callback(`code=abc&state=wrong`, oauth), 'state');
      await check(await callback(`code=abc&state=${loc.searchParams.get('state')}`), 'state');
      await check(await callback(`error=access_denied&state=${loc.searchParams.get('state')}`, oauth), 'denied');
      const saved = clock;
      clock += 11 * 60_000;
      await check(await callback(`code=abc&state=${loc.searchParams.get('state')}`, oauth), 'state');
      clock = saved;
    });

    await test('Google：白名單外、未驗證 Email、aud／nonce／iss 不符、換 token 失敗 → 全部擋下', async () => {
      const cases: Array<[string, (c: Record<string, unknown>) => void, string]> = [
        ['白名單外', c => { c.email = 'stranger@example.com'; }, 'not_allowed'],
        ['未驗證', c => { c.email_verified = false; }, 'token'],
        ['aud', c => { c.aud = 'someone-else'; }, 'token'],
        ['nonce', c => { c.nonce = 'replayed'; }, 'token'],
        ['iss', c => { c.iss = 'https://evil.example'; }, 'token'],
        ['過期', c => { c.exp = Math.floor(clock / 1000) - 3600; }, 'token'],
      ];
      for (const [name, mutate, code] of cases) {
        const { loc, oauth } = await startGoogle();
        const claims = goodClaims(loc);
        mutate(claims);
        googleClaims = claims;
        const r = await callback(`code=abc&state=${loc.searchParams.get('state')}`, oauth);
        assert.equal(r.headers.get('location'), `/?login_error=${code}`, name);
        assert.ok(!r.headers.getSetCookie().some(c => c.startsWith('st_session=')), name);
      }
      const { loc, oauth } = await startGoogle();
      googleClaims = goodClaims(loc);
      googleTokenStatus = 400;
      const r = await callback(`code=abc&state=${loc.searchParams.get('state')}`, oauth);
      assert.equal(r.headers.get('location'), '/?login_error=exchange');
      googleTokenStatus = 200;
    });

    await test('Google：Email 從白名單移除 → 既有 session 立刻失效', async () => {
      env.allowedGoogleEmails = 'second@example.com';
      assert.equal((await call('/api/me')).status, 401);
      env.allowedGoogleEmails = 'owner@example.com';
      assert.equal((await call('/api/me')).status, 200);
    });

    await test('只留 Google：拿掉密碼雜湊 → 密碼登入 404、舊密碼 session 失效、Google session 照常', async () => {
      env.passwordHash = undefined;
      assert.deepEqual((await call('/api/auth/config', { noCookie: true })).data, { google: true, password: false });
      assert.equal((await login(PASSWORD, '10.4.0.1')).status, 404);
      assert.equal((await call('/api/me', { noCookie: true, headers: { Cookie: passwordCookie } })).status, 401);
      assert.equal((await call('/api/me')).status, 200);
      // Google 也拿掉 → 沒有任何登入方式 → 500，不放行
      env.googleClientId = undefined;
      assert.equal((await call('/api/me')).status, 500);
    });
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    try { (await getContext()).db.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return passed;
}
