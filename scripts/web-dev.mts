// 本機跑網頁版（取代 `vercel dev`，不需登入 Vercel）。只綁 127.0.0.1。
//
//   開發模式（Vite 熱更新＋原始碼 API）：
//     node --experimental-strip-types --no-warnings --env-file=<env 檔> scripts/web-dev.mts
//   正式建置預覽（先 npm run build:web；前端用建置結果、API 用打包後的 function，路由模擬 Vercel）：
//     node --experimental-strip-types --no-warnings --env-file=<env 檔> scripts/web-dev.mts --preview
//
// env 檔需要：AUTH_PASSWORD_HASH、SESSION_SECRET（用 scripts/hash-password.mts 產生）。
// 資料庫預設 file:~/stock-tracker-test/web/dev.db（假資料）；TURSO_DATABASE_URL 若不是 file: 會拒絕，
// 除非加 --allow-remote（避免不小心連到正式 Turso）。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLibsqlDb } from '../server/db/libsqlAdapter.ts';
import type { createApiHandler as CreateApiHandler } from '../server/http/router.ts';
import type { lazyContext as LazyContext } from '../server/http/context.ts';
import type { TwQuoteProvider as QuoteCtor } from '../server/providers/twQuoteProvider.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const preview = args.includes('--preview');
const allowRemote = args.includes('--allow-remote');
const portArg = args.indexOf('--port');
const port = portArg >= 0 ? Number(args[portArg + 1]) : 5174;

function fail(msg: string): never {
  console.error(`\n[web-dev] ${msg}\n`);
  process.exit(1);
}

if (!process.env.SESSION_SECRET || !(process.env.AUTH_PASSWORD_HASH || process.env.GOOGLE_CLIENT_ID)) {
  fail('缺少 SESSION_SECRET，以及 AUTH_PASSWORD_HASH 或 GOOGLE_CLIENT_ID 等 Google 設定。\n' +
    '  先執行：node --experimental-strip-types --no-warnings scripts/hash-password.mts > ~/stock-tracker-test/web/.env.web\n' +
    '  再加上 --env-file=$HOME/stock-tracker-test/web/.env.web 啟動。');
}

const defaultDb = path.join(os.homedir(), 'stock-tracker-test', 'web', 'dev.db');
const dbUrl = process.env.TURSO_DATABASE_URL || `file:${defaultDb}`;
if (!dbUrl.startsWith('file:') && !allowRemote) {
  fail(`TURSO_DATABASE_URL 不是本機 file: DB（${dbUrl.split('?')[0]}）。本機開發請用假資料；確定要連遠端請加 --allow-remote。`);
}
if (dbUrl.startsWith('file:')) fs.mkdirSync(path.dirname(dbUrl.slice('file:'.length)), { recursive: true });

interface Mods { createApiHandler: typeof CreateApiHandler; lazyContext: typeof LazyContext; TwQuoteProvider: typeof QuoteCtor }
let mods: Mods;
if (preview) {
  const bundle = path.join(root, '.vercel', 'output', 'functions', 'api.func', 'index.mjs');
  if (!fs.existsSync(bundle)) fail('找不到 .vercel/output，請先 npm run build:web');
  mods = await import(pathToFileURL(bundle).href) as Mods;
} else {
  mods = {
    createApiHandler: (await import('../server/http/router.ts')).createApiHandler,
    lazyContext: (await import('../server/http/context.ts')).lazyContext,
    TwQuoteProvider: (await import('../server/providers/twQuoteProvider.ts')).TwQuoteProvider,
  };
}

const api = mods.createApiHandler({
  // 本機用 native @libsql/client（支援 file:）；Vercel 上則是打包進去的 HTTP 版
  getContext: mods.lazyContext(
    () => createLibsqlDb({ url: dbUrl, authToken: process.env.TURSO_AUTH_TOKEN }),
    () => new mods.TwQuoteProvider(),
  ),
  env: () => ({
    sessionSecret: process.env.SESSION_SECRET, jarvisIngestToken: process.env.JARVIS_INGEST_TOKEN,
    passwordHash: process.env.AUTH_PASSWORD_HASH,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    allowedGoogleEmails: process.env.ALLOWED_GOOGLE_EMAILS,
    publicBaseUrl: process.env.PUBLIC_BASE_URL,
  }),
  secureCookies: false, // http://127.0.0.1
});

let frontend: (req: http.IncomingMessage, res: http.ServerResponse) => void;
if (preview) {
  const staticDir = path.join(root, '.vercel', 'output', 'static');
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
  };
  frontend = (req, res) => {
    const p = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    const file = path.join(staticDir, p === '/' ? 'index.html' : p);
    if (!file.startsWith(staticDir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.statusCode = 404;
      res.end('Not Found');
      return;
    }
    res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  };
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({
    root,
    configFile: path.join(root, 'vite.renderer.config.ts'),
    server: { middlewareMode: true },
    appType: 'spa',
  });
  frontend = (req, res) => vite.middlewares(req, res);
}

const server = http.createServer((req, res) => {
  const url = req.url ?? '/';
  if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?')) {
    if (preview && url.startsWith('/api/')) {
      // 模擬 .vercel/output/config.json：/api/(.*) → /api?__path=$1（保留原查詢字串）
      const u = new URL(url, 'http://x');
      const qs = new URLSearchParams(u.search);
      qs.set('__path', u.pathname.slice('/api/'.length));
      req.url = `/api?${qs.toString()}`;
    }
    api(req, res);
    return;
  }
  frontend(req, res);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`[web-dev] ${preview ? '預覽（建置結果＋打包 function）' : '開發模式'}：http://127.0.0.1:${port}`);
  console.log(`[web-dev] DB：${dbUrl.startsWith('file:') ? dbUrl : dbUrl.split('?')[0]}`);
});
