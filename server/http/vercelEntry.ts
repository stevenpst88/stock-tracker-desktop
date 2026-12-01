// Vercel function 入口（由 scripts/build-web.mts 用 rolldown 打包成單一檔案）。
// 打包時 '@libsql/client' 會被換成 '@libsql/client/http'（純 HTTP，不需 native 模組）。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createLibsqlDb } from '../db/libsqlAdapter.ts';
import { YahooFinanceProvider } from '../providers/yahooFinanceProvider.ts';
import { createApiHandler } from './router.ts';
import { lazyContext } from './context.ts';

const getContext = lazyContext(
  () => {
    const url = process.env.TURSO_DATABASE_URL;
    if (!url) throw new Error('伺服器尚未設定 TURSO_DATABASE_URL');
    return createLibsqlDb({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  },
  () => new YahooFinanceProvider(),
);

const handler = createApiHandler({
  getContext,
  env: () => ({ passwordHash: process.env.AUTH_PASSWORD_HASH, sessionSecret: process.env.SESSION_SECRET }),
  secureCookies: true,
});

export default function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  return handler(req, res);
}

// 測試用：讓 scripts/test-web-bundle.mts 能對打包後的檔案注入本機 DB
export { createApiHandler, lazyContext, YahooFinanceProvider };
