// 執行：node --experimental-strip-types --no-warnings scripts/test-web-api.mts （Node 22）
// 網頁版 API＋登入（原始碼版）：本機 file: libsql DB、假價格資料，不連遠端。
import { createApiHandler } from '../server/http/router.ts';
import { lazyContext } from '../server/http/context.ts';
import { runWebApiSuite } from './lib/web-api-suite.mts';

const n = await runWebApiSuite('source', { createApiHandler, lazyContext });
console.log(`\n${n} tests passed`);
