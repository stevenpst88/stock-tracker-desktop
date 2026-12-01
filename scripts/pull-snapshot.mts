// 把網頁版（Turso）資料拉一份到本機，給回測用。只讀，不會改動雲端資料。
//
// 第一次：建立設定（貼上 Turso「唯讀」token，輸入時不顯示）
//   npm run snapshot -- --setup
// 之後每次：
//   npm run snapshot
// 產出（預設 ~/stock-tracker-snapshots/）：
//   stock-tracker-YYYYMMDD-HHmm.db / .json，以及 latest.db / latest.json（永遠是最新一份）
//   .db 與 app 相同 schema，Python 可直接 sqlite3 / pandas.read_sql 讀；.json 可在桌面版「匯入」。
//
// 設定檔：~/.stock-tracker/snapshot.env（權限 600，不在 repo 裡）
//   TURSO_DATABASE_URL=libsql://...
//   TURSO_READONLY_TOKEN=...
// 參數：--out <資料夾>（預設 ~/stock-tracker-snapshots）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pullSnapshot } from './lib/snapshot.mts';

const CONFIG_DIR = path.join(os.homedir(), '.stock-tracker');
const CONFIG_FILE = path.join(CONFIG_DIR, 'snapshot.env');
const DEFAULT_URL = 'libsql://stock-tracker-stevennlee.aws-ap-northeast-1.turso.io';
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(os.homedir(), 'stock-tracker-snapshots');

function fail(msg: string): never {
  console.error(`\n[snapshot] ${msg}\n`);
  process.exit(1);
}

function readConfig(): Record<string, string> {
  if (!fs.existsSync(CONFIG_FILE)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(CONFIG_FILE, 'utf8').split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

async function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(prompt);
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').trim();
  }
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (s: string) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          resolve(buf.trim());
          return;
        }
        if (ch === '\u0003') { stdin.setRawMode(false); reject(new Error('已取消')); return; }
        if (ch === '\u007f') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function setup(): Promise<void> {
  console.error('請在 Turso 網頁 stock-tracker 資料庫按「Create Token」，權限選「Read only」，複製那串 eyJ 開頭的 token。');
  const token = await readHidden('貼上唯讀 token（不會顯示）：');
  if (/^(libsql|https):\/\//.test(token)) fail('這是資料庫網址，不是 token。');
  if (!token.startsWith('eyJ') || token.split('.').length !== 3 || token.length < 100) {
    fail(`token 格式不對（應為 eyJ 開頭、三段；目前長度 ${token.length}）。`);
  }
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CONFIG_FILE, `TURSO_DATABASE_URL=${DEFAULT_URL}\nTURSO_READONLY_TOKEN=${token}\n`, { mode: 0o600 });
  fs.chmodSync(CONFIG_FILE, 0o600);
  console.error(`已存到 ${CONFIG_FILE}（只有你的帳號可讀）。接著執行：npm run snapshot`);
}

if (args.includes('--setup')) {
  await setup();
  process.exit(0);
}

const cfg = readConfig();
const url = process.env.TURSO_DATABASE_URL || cfg.TURSO_DATABASE_URL;
const token = process.env.TURSO_READONLY_TOKEN || cfg.TURSO_READONLY_TOKEN;
if (!url || (!token && !url.startsWith('file:'))) fail('還沒設定。先執行：npm run snapshot -- --setup');

const started = Date.now();
try {
  const r = await pullSnapshot({ url, authToken: token, outDir });
  const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
  console.log(`已拉下 ${total} 筆（${((Date.now() - started) / 1000).toFixed(1)} 秒）`);
  for (const [t, n] of Object.entries(r.counts).sort()) if (n > 0) console.log(`  ${t}: ${n}`);
  for (const w of r.warnings) console.log(`  注意：${w}`);
  console.log(`\n回測請讀：${r.latestDbPath}\n本次快照：${r.dbPath}\nJSON（可匯入桌面版）：${r.jsonPath}`);
} catch (e) {
  const msg = (e as Error).message;
  if (/HTTP status 40[013]|JWT|Unauthorized/i.test(msg)) {
    fail(`Turso 拒絕連線（token 可能失效或貼錯）：${msg}\n重新設定：npm run snapshot -- --setup`);
  }
  fail(msg);
}
