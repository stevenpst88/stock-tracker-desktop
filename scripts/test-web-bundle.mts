// 執行：node --experimental-strip-types --no-warnings scripts/test-web-bundle.mts （Node 22）
// 先跑 scripts/build-web.mts，再對「打包後的 Vercel function」跑同一套 API 測試，
// 確認 rolldown 打包（含 @libsql/client → http 替換）後仍可在 Node 執行。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runWebApiSuite } from './lib/web-api-suite.mts';
import type { SuiteModules } from './lib/web-api-suite.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', path.join(root, 'scripts', 'build-web.mts')], {
  cwd: root, stdio: ['ignore', 'ignore', 'inherit'],
});
const bundle = path.join(root, '.vercel', 'output', 'functions', 'api.func', 'index.mjs');
const mod = await import(pathToFileURL(bundle).href) as SuiteModules & { default: unknown };
if (typeof mod.default !== 'function') throw new Error('bundle 沒有 default export handler');
const n = await runWebApiSuite('bundle', mod);
console.log(`\n${n} tests passed`);
