// 建置網頁版（Vercel Build Output API v3）：
//   .vercel/output/static/                 ← Vite 建置的前端
//   .vercel/output/functions/api.func/     ← 單一 Node function（rolldown 打包 server/http/vercelEntry.ts）
//   .vercel/output/config.json             ← /api/* 全部導到該 function
// 執行：node --experimental-strip-types --no-warnings scripts/build-web.mts（Node 22）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { build as rolldownBuild } from 'rolldown';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.vercel', 'output');
const funcDir = path.join(out, 'functions', 'api.func');

fs.rmSync(out, { recursive: true, force: true });

// 1) 前端
await viteBuild({
  root,
  configFile: path.join(root, 'vite.renderer.config.ts'),
  base: '/',
  logLevel: 'warn',
  build: { outDir: path.join(out, 'static'), emptyOutDir: true },
});

// 2) API function：@libsql/client 換成純 HTTP 版（不需 native 模組；Turso 的 libsql:// 會走 https）
await rolldownBuild({
  cwd: root,
  input: path.join(root, 'server', 'http', 'vercelEntry.ts'),
  platform: 'node',
  logLevel: 'warn',
  resolve: {
    alias: { '@libsql/client': path.join(root, 'node_modules', '@libsql', 'client', 'lib-esm', 'http.js') },
  },
  output: {
    file: path.join(funcDir, 'index.mjs'),
    format: 'esm',
    codeSplitting: false,
    // 打包進來的 CommonJS 相依會用到 require() / __dirname / __filename，ESM 裡要自己補
    banner: [
      "import { createRequire as __stCreateRequire } from 'node:module';",
      "import { fileURLToPath as __stFileURLToPath } from 'node:url';",
      "import { dirname as __stDirname } from 'node:path';",
      'const require = __stCreateRequire(import.meta.url);',
      'const __filename = __stFileURLToPath(import.meta.url);',
      'const __dirname = __stDirname(__filename);',
    ].join('\n'),
  },
});

fs.writeFileSync(path.join(funcDir, '.vc-config.json'), JSON.stringify({
  runtime: 'nodejs22.x',
  handler: 'index.mjs',
  launcherType: 'Nodejs',
  shouldAddHelpers: false,
  maxDuration: 60,
  regions: ['hnd1'],
}, null, 2));

const securityHeaders = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};
fs.writeFileSync(path.join(out, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    { src: '/(.*)', headers: securityHeaders, continue: true },
    // service worker 與 manifest 要能即時更新，不可被長期快取
    { src: '^/sw\\.js$', headers: { 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' }, continue: true },
    { src: '^/manifest\\.webmanifest$', headers: { 'Cache-Control': 'no-cache', 'Content-Type': 'application/manifest+json' }, continue: true },
    // 所有 /api/* 都進同一個 function；原路徑放在 __path（function 內再做登入驗證與路由）
    { src: '^/api/(.*)$', dest: '/api?__path=$1' },
    { handle: 'filesystem' },
  ],
}, null, 2));

const size = fs.statSync(path.join(funcDir, 'index.mjs')).size;
console.log(`built .vercel/output (function bundle ${(size / 1024).toFixed(0)} KB)`);
