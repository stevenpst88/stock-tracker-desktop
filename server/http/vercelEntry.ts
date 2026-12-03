// Vercel function 入口（由 scripts/build-web.mts 用 rolldown 打包成單一檔案）。
// 打包時 '@libsql/client' 會被換成 '@libsql/client/http'（純 HTTP，不需 native 模組）。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createLibsqlDb } from '../db/libsqlAdapter.ts';
import { YahooFinanceProvider } from '../providers/yahooFinanceProvider.ts';
import { TwQuoteProvider } from '../providers/twQuoteProvider.ts';
import { createApiHandler } from './router.ts';
import { lazyContext } from './context.ts';

/**
 * libsql HTTP client 遇到非 JSON 的錯誤回應時會丟掉伺服器訊息（只剩 "HTTP status 400"）。
 * 初始化失敗時用原始請求再打一次，把 Turso 回的訊息與 token「形狀」寫進日誌（不含 token 內容）。
 */
async function diagnoseTurso(): Promise<void> {
  const url = process.env.TURSO_DATABASE_URL ?? '';
  const token = process.env.TURSO_AUTH_TOKEN ?? '';
  const shape = `token: length=${token.length} dots=${(token.match(/\./g) ?? []).length} eyJ=${token.startsWith('eyJ')} ws=${/\s/.test(token)}`;
  try {
    const base = url.replace(/^libsql:/, 'https:').replace(/\/+$/, '');
    const r = await fetch(`${base}/v2/pipeline`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql: 'SELECT 1' } }, { type: 'close' }] }),
    });
    const body = (await r.text()).slice(0, 300);
    console.error(`[turso-diagnose] host=${new URL(base).host} ${shape} -> HTTP ${r.status} (${r.headers.get('content-type')}) ${body}`);
  } catch (e) {
    console.error(`[turso-diagnose] ${shape} fetch failed`, e);
  }
}

const baseContext = lazyContext(
  () => {
    const url = process.env.TURSO_DATABASE_URL;
    if (!url) throw new Error('伺服器尚未設定 TURSO_DATABASE_URL');
    return createLibsqlDb({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  },
  () => new TwQuoteProvider(),
);

let diagnosed = false;
const getContext: typeof baseContext = () => baseContext().catch(async e => {
  if (!diagnosed) { diagnosed = true; await diagnoseTurso(); }
  throw e;
});

const handler = createApiHandler({
  getContext,
  env: () => ({
    sessionSecret: process.env.SESSION_SECRET,
    jarvisIngestToken: process.env.JARVIS_INGEST_TOKEN,
    passwordHash: process.env.AUTH_PASSWORD_HASH,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    allowedGoogleEmails: process.env.ALLOWED_GOOGLE_EMAILS,
    publicBaseUrl: process.env.PUBLIC_BASE_URL,
  }),
  secureCookies: true,
});

export default function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  return handler(req, res);
}

// 測試用：讓 scripts/test-web-bundle.mts 能對打包後的檔案注入本機 DB
export { createApiHandler, lazyContext, YahooFinanceProvider, TwQuoteProvider };
