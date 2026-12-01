// 網頁版 API：Node (req, res) handler。Vercel function 與本機 dev server 共用。
// 每個 route 只做「驗證參數 → 呼叫 server/services」。除了 /api/login 與 /api/logout，
// 所有 /api/* 都要通過伺服器端 session 驗證。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Db } from '../db/types.ts';
import type { PriceService } from '../services/prices.ts';
import { invalidatePriceCache } from '../services/prices.ts';
import { listStocks, addStock, deleteStock, updateStockMeta } from '../services/stocks.ts';
import {
  listTransactions, addTransaction, updateTransaction, deleteTransaction, calcFeesForInput, importDividends,
} from '../services/transactions.ts';
import { getRealizedPnl, getYearlyPnl } from '../services/fifo.ts';
import { buildPortfolioSummary, buildPortfolioHistory } from '../services/portfolio.ts';
import { previewDividendSync } from '../services/dividends.ts';
import { runRulesCheck } from '../services/rules.ts';
import { getSetting, setSetting } from '../services/settings.ts';
import { buildExportJson, defaultExportFileName, importTables, parseExportJson } from '../services/dataPortability.ts';
import {
  SESSION_COOKIE, clearSessionCookie, createSessionToken, isValidPasswordHash, parseCookies, sessionCookie,
  verifyPassword, verifySessionToken, MIN_SECRET_LENGTH,
} from './auth.ts';
import {
  DEFAULT_LOGIN_LIMITS, clearLoginFailures, getImportBackup, listImportBackups, loginBlockedForMs, loginOverLimit,
  recordLoginAttempt, removeLoginAttempt, saveImportBackup,
} from './webTables.ts';
import type { LoginLimits } from './webTables.ts';
import * as v from './validate.ts';
import { HttpError } from './validate.ts';

export interface ApiContext {
  db: Db;
  priceService: PriceService;
}

export interface ApiOptions {
  /** 取得已初始化（initSchema + ensureWebTables）的 DB 與價格服務；第一次呼叫時才建立 */
  getContext: () => Promise<ApiContext>;
  /** AUTH_PASSWORD_HASH / SESSION_SECRET；每次請求讀取，方便測試 */
  env: () => { passwordHash?: string; sessionSecret?: string };
  /** cookie 加 Secure（正式環境 true；本機 http 開發 false） */
  secureCookies: boolean;
  loginLimits?: LoginLimits;
  now?: () => number;
  log?: (msg: string, err?: unknown) => void;
}

/** 前端每個請求都帶這個標頭；跨站表單／<img> 無法帶自訂標頭 → 擋 CSRF */
export const CLIENT_HEADER = 'x-requested-with';
export const CLIENT_HEADER_VALUE = 'stock-tracker';

/** Vercel function 請求內容上限約 4.5MB */
export const MAX_IMPORT_BYTES = 4_400_000;
const MAX_JSON_BYTES = 256 * 1024;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface Req {
  method: Method;
  path: string[];
  query: URLSearchParams;
  raw: IncomingMessage;
  ctx: () => Promise<ApiContext>;
  body: () => Promise<unknown>;
  text: (limit: number) => Promise<string>;
}

type Reply =
  | { kind: 'json'; status?: number; data: unknown; headers?: Record<string, string> }
  | { kind: 'empty'; status?: number; headers?: Record<string, string> }
  | { kind: 'download'; filename: string; body: string };

interface Route {
  method: Method;
  pattern: string[]; // ':name' = 參數
  handle: (req: Req, params: Record<string, string>) => Promise<Reply>;
}

const json = (data: unknown, status = 200): Reply => ({ kind: 'json', status, data });
const ok = (data: unknown): Reply => (data === undefined ? { kind: 'empty', status: 204 } : json(data));

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > limit) {
      reject(new HttpError(413, `請求內容太大（上限 ${(limit / 1_000_000).toFixed(1)}MB）`));
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (c: Buffer) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(new HttpError(413, `請求內容太大（上限 ${(limit / 1_000_000).toFixed(1)}MB）`));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks).toString('utf8')); } });
    req.on('error', e => { if (!done) { done = true; reject(e); } });
  });
}

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function clientIp(req: IncomingMessage): string {
  const h = req.headers;
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
  return pick(h['x-vercel-forwarded-for']) || pick(h['x-real-ip']) || pick(h['x-forwarded-for'])
    || req.socket?.remoteAddress || 'unknown';
}

// ── 路由表 ──────────────────────────────────────────────
function buildRoutes(opts: ApiOptions): Route[] {
  const now = () => (opts.now ? opts.now() : Date.now());

  const r = (method: Method, path: string, handle: Route['handle']): Route =>
    ({ method, pattern: path.split('/').filter(Boolean), handle });

  return [
    // --- Session ---
    r('GET', 'me', async () => json({ ok: true })),
    r('POST', 'logout', async () => ({
      kind: 'empty', status: 204, headers: { 'Set-Cookie': clearSessionCookie(opts.secureCookies) },
    })),

    // --- Stocks ---
    r('GET', 'stocks', async req => ok(await listStocks((await req.ctx()).db))),
    r('POST', 'stocks', async req => ok(await addStock((await req.ctx()).db, v.addStockInput(await req.body())))),
    r('DELETE', 'stocks/:code', async (req, p) => ok(await deleteStock((await req.ctx()).db, v.code(p.code, 'code')))),
    r('PATCH', 'stocks/:code/meta', async (req, p) =>
      ok(await updateStockMeta((await req.ctx()).db, v.stockMetaInput(v.code(p.code, 'code'), await req.body())))),

    // --- Transactions ---
    r('GET', 'transactions', async req => ok(await listTransactions((await req.ctx()).db, v.txnFilter(req.query)))),
    r('POST', 'transactions', async req => ok(await addTransaction((await req.ctx()).db, v.transactionInput(await req.body())))),
    r('POST', 'transactions/calc-fees', async req =>
      ok(await calcFeesForInput((await req.ctx()).db, v.calcFeesInput(await req.body())))),
    r('PUT', 'transactions/:id', async (req, p) =>
      ok(await updateTransaction((await req.ctx()).db, v.id(p.id), v.transactionInput(await req.body())))),
    r('DELETE', 'transactions/:id', async (req, p) => ok(await deleteTransaction((await req.ctx()).db, v.id(p.id)))),

    // --- Portfolio ---
    r('GET', 'portfolio/summary', async req => {
      const { db, priceService } = await req.ctx();
      return ok(await buildPortfolioSummary(db, priceService));
    }),
    r('GET', 'portfolio/history', async req => {
      const { db, priceService } = await req.ctx();
      const days = req.query.get('days') ? v.num(req.query.get('days'), 'days', { int: true, min: 1, max: 3650 }) : 90;
      return ok(await buildPortfolioHistory(db, priceService, days));
    }),
    r('GET', 'portfolio/realized', async req => {
      const sc = req.query.get('stockCode');
      return ok(await getRealizedPnl(
        (await req.ctx()).db,
        sc ? v.code(sc) : undefined,
        v.optDate(req.query.get('dateFrom'), 'dateFrom'),
        v.optDate(req.query.get('dateTo'), 'dateTo'),
      ));
    }),
    r('GET', 'portfolio/yearly', async req => ok(await getYearlyPnl((await req.ctx()).db))),

    // --- Prices ---
    r('GET', 'prices/market-context', async req => ok(await (await req.ctx()).priceService.getMarketContext())),
    r('GET', 'prices/history', async req => {
      const stockCode = v.code(req.query.get('stockCode'));
      const from = v.date(req.query.get('from'), 'from');
      const to = v.date(req.query.get('to'), 'to');
      return ok(await (await req.ctx()).priceService.getHistory(stockCode, new Date(from), new Date(to)));
    }),
    r('POST', 'prices/batch', async req => {
      const codes = v.codeList(await req.body());
      return ok(Object.fromEntries(await (await req.ctx()).priceService.getPrices(codes)));
    }),
    r('POST', 'prices/invalidate', async req => {
      await invalidatePriceCache((await req.ctx()).db);
      return json({ ok: true });
    }),
    r('GET', 'prices/:code', async (req, p) => ok(await (await req.ctx()).priceService.getPrice(v.code(p.code, 'code')))),

    // --- Settings ---
    r('GET', 'settings/:key', async (req, p) => json(await getSetting((await req.ctx()).db, v.settingKey(p.key)))),
    r('PUT', 'settings/:key', async (req, p) => {
      const key = v.writableSettingKey(p.key);
      const value = v.settingValue(await req.body());
      return ok(await setSetting((await req.ctx()).db, key, value));
    }),

    // --- Dividends ---
    r('GET', 'dividends/sync', async req => {
      const { db, priceService } = await req.ctx();
      return ok(await previewDividendSync(db, priceService));
    }),
    r('POST', 'dividends/import', async req => ok(await importDividends((await req.ctx()).db, v.dividendItems(await req.body())))),

    // --- Rules（唯讀） ---
    r('GET', 'rules/check', async req => {
      const { db, priceService } = await req.ctx();
      return ok(await runRulesCheck(db, priceService));
    }),

    // --- 資料匯出／匯入（JSON；.db 匯入只在桌面版） ---
    r('GET', 'data/export', async req => {
      const { json: body } = await buildExportJson((await req.ctx()).db, new Date(now()));
      return { kind: 'download', filename: defaultExportFileName(new Date(now())), body };
    }),
    r('POST', 'data/import', async req => {
      const fileName = (req.query.get('name') ?? 'upload.json').slice(0, 200);
      let text: string;
      try {
        text = await req.text(MAX_IMPORT_BYTES);
      } catch (e) {
        if (e instanceof HttpError && e.status === 413) {
          return json({ ok: false, error: `${e.message}；網頁版暫不支援這麼大的匯入檔` });
        }
        throw e;
      }
      let tables;
      try {
        tables = parseExportJson(text);
      } catch (e) {
        return json({ ok: false, error: (e as Error).message });
      }
      const { db } = await req.ctx();
      // 匯入前先把目前資料備份到 DB（_web_import_backups，保留最近幾份，可下載）
      const { json: backupJson } = await buildExportJson(db, new Date(now()));
      const backupId = await saveImportBackup(db, backupJson, new Date(now()));
      const backupPath = `/api/data/backups/${backupId}`;
      try {
        const out = await importTables(db, tables);
        return json({ ok: true, source: 'json', filePath: fileName, backupPath, ...out });
      } catch (e) {
        return json({ ok: false, error: (e as Error).message, backupPath });
      }
    }),
    r('GET', 'data/backups', async req => ok(await listImportBackups((await req.ctx()).db))),
    r('GET', 'data/backups/:id', async (req, p) => {
      const b = await getImportBackup((await req.ctx()).db, v.id(p.id));
      if (!b) throw new HttpError(404, '找不到這份備份');
      const stamp = b.createdAt.replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
      return { kind: 'download', filename: `stock-tracker-before-import-${stamp}.json`, body: b.json };
    }),

    // （雷達與 AI 只在桌面版；網頁版第一版不提供）
  ];
}

function match(pattern: string[], path: string[]): Record<string, string> | null {
  if (pattern.length !== path.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i].startsWith(':')) params[pattern[i].slice(1)] = path[i];
    else if (pattern[i] !== path[i]) return null;
  }
  return params;
}

function send(res: ServerResponse, reply: Reply): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (reply.kind === 'download') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(reply.filename));
    res.end(reply.body);
    return;
  }
  for (const [k, val] of Object.entries(reply.headers ?? {})) res.setHeader(k, val);
  res.statusCode = reply.status ?? 200;
  if (reply.kind === 'empty') {
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(reply.data ?? null));
}

const errorReply = (status: number, error: string, headers?: Record<string, string>): Reply =>
  ({ kind: 'json', status, data: { error }, headers });

export function createApiHandler(opts: ApiOptions) {
  const routes = buildRoutes(opts);
  const log = opts.log ?? ((msg: string, err?: unknown) => console.error(`[api] ${msg}`, err ?? ''));
  const now = () => (opts.now ? opts.now() : Date.now());
  const limits = opts.loginLimits ?? DEFAULT_LOGIN_LIMITS;

  /** 設定是否齊全（缺了就拒絕所有登入與 API，避免誤以為有保護） */
  function authConfig(): { passwordHash: string; sessionSecret: string } | null {
    const { passwordHash, sessionSecret } = opts.env();
    if (!isValidPasswordHash(passwordHash) || !sessionSecret || sessionSecret.length < MIN_SECRET_LENGTH) return null;
    return { passwordHash, sessionSecret };
  }

  async function login(raw: IncomingMessage): Promise<Reply> {
    const cfg = authConfig();
    if (!cfg) return errorReply(500, '伺服器尚未設定登入（AUTH_PASSWORD_HASH / SESSION_SECRET）');
    let password: string;
    try {
      const b = v.obj(JSON.parse(await readBody(raw, 4096) || '{}'));
      if (typeof b.password !== 'string' || b.password.length === 0 || b.password.length > 1024) throw v.bad('請輸入密碼');
      password = b.password;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw v.bad('請求格式錯誤');
    }
    const { db } = await opts.getContext();
    const ip = clientIp(raw);
    const t = now();
    const tooMany = (waitMs: number) => {
      const sec = Math.max(1, Math.ceil(waitMs / 1000));
      return errorReply(429, `登入失敗次數過多，請 ${Math.ceil(sec / 60)} 分鐘後再試`, { 'Retry-After': String(sec) });
    };

    const wait = await loginBlockedForMs(db, ip, t, limits);
    if (wait > 0) return tooMany(wait);
    const attemptId = await recordLoginAttempt(db, ip, t);
    if (await loginOverLimit(db, ip, t, limits)) {
      await removeLoginAttempt(db, attemptId);
      return tooMany(Math.max(1000, await loginBlockedForMs(db, ip, t, limits)));
    }

    if (!(await verifyPassword(password, cfg.passwordHash))) {
      return errorReply(401, '密碼錯誤');
    }
    await clearLoginFailures(db, ip);
    const token = createSessionToken(cfg.sessionSecret, cfg.passwordHash, t);
    return { kind: 'json', status: 200, data: { ok: true }, headers: { 'Set-Cookie': sessionCookie(token, opts.secureCookies) } };
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      // Vercel 路由把 /api/(.*) 導到單一 function，原路徑放在 __path；本機則直接是 /api/...
      const rawPath = url.searchParams.get('__path') ?? url.pathname.replace(/^\/api\/?/, '');
      url.searchParams.delete('__path');
      let path: string[];
      try {
        path = rawPath.split('/').filter(Boolean).map(decodeURIComponent);
      } catch {
        return send(res, errorReply(400, '路徑格式錯誤'));
      }
      const method = (req.method ?? 'GET').toUpperCase() as Method;

      // CSRF：非 GET 請求一律要求自訂標頭（瀏覽器跨站送不出自訂標頭）
      if (method !== 'GET' && req.headers[CLIENT_HEADER] !== CLIENT_HEADER_VALUE) {
        return send(res, errorReply(403, '缺少必要的請求標頭'));
      }

      if (path.length === 1 && path[0] === 'login') {
        if (method !== 'POST') return send(res, errorReply(405, 'Method Not Allowed'));
        return send(res, await login(req));
      }

      // 其餘所有 API：伺服器端驗證 session
      const cfg = authConfig();
      if (!cfg) return send(res, errorReply(500, '伺服器尚未設定登入（AUTH_PASSWORD_HASH / SESSION_SECRET）'));
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (!verifySessionToken(token, cfg.sessionSecret, cfg.passwordHash, now())) {
        return send(res, errorReply(401, '請先登入'));
      }

      let matched: { route: Route; params: Record<string, string> } | null = null;
      let pathExists = false;
      for (const route of routes) {
        const params = match(route.pattern, path);
        if (!params) continue;
        pathExists = true;
        if (route.method === method) { matched = { route, params }; break; }
      }
      if (!matched) return send(res, errorReply(pathExists ? 405 : 404, pathExists ? 'Method Not Allowed' : 'Not Found'));

      let bodyCache: Promise<unknown> | null = null;
      const r: Req = {
        method,
        path,
        query: url.searchParams,
        raw: req,
        ctx: opts.getContext,
        text: limit => readBody(req, limit),
        body: () => {
          bodyCache ??= readBody(req, MAX_JSON_BYTES).then(t => {
            if (!t) return {};
            try { return JSON.parse(t); } catch { throw v.bad('JSON 格式錯誤'); }
          });
          return bodyCache;
        },
      };
      send(res, await matched.route.handle(r, matched.params));
    } catch (e) {
      if (e instanceof HttpError) return send(res, errorReply(e.status, e.message));
      // 服務層錯誤（例如「仍有交易的股票不可刪除」）多半是使用者可讀訊息；單一使用者自己的資料，直接回傳
      log(`${req.method} ${req.url} failed`, e);
      if (!res.headersSent) send(res, errorReply(500, (e as Error)?.message || '伺服器錯誤'));
    }
  };
}
