// Jarvis 用：抓市場風險數據 → 本機 Ollama 解讀 → 核對 → 回傳網頁版。
//   node --experimental-strip-types --no-warnings scripts/jarvis-risk-commentary.mts [--dry-run]
// 設定（環境變數，或 ~/.stock-tracker-jarvis.env）：STOCK_TRACKER_URL、JARVIS_INGEST_TOKEN；
// 選用 OLLAMA_URL、RISK_MODEL。只送市場數據給模型，不含持股。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwQuoteProvider } from '../server/providers/twQuoteProvider.ts';
import { RiskService } from '../server/services/risk.ts';
import { buildFacts, buildPrompt, checkCommentary } from '../server/services/riskCommentary.ts';

const envFile = path.join(os.homedir(), '.stock-tracker-jarvis.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const dryRun = process.argv.includes('--dry-run');
const ollama = process.env.OLLAMA_URL || 'http://localhost:11434';
const model = process.env.RISK_MODEL || 'qwen3.6:35b-a3b';
const target = process.env.STOCK_TRACKER_URL?.replace(/\/+$/, '');
const token = process.env.JARVIS_INGEST_TOKEN;

function fail(msg: string): never {
  console.error(`[risk-commentary] ${msg}`);
  process.exit(1);
}

if (!dryRun) {
  if (!target || !token) fail(`缺少 STOCK_TRACKER_URL 或 JARVIS_INGEST_TOKEN（${envFile}）；只想看結果請加 --dry-run`);
  if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(target)) fail('STOCK_TRACKER_URL 必須是 https');
}

const board = await new RiskService(new TwQuoteProvider()).getBoard();
if (board.failed.length > 3) fail(`太多指標抓不到（${board.failed.join(', ')}），不產生解讀`);
const dataAsOf = board.groups.flatMap(g => g.items).map(i => i.asOf ?? '').sort().at(-1)!;
const facts = buildFacts(board);

const MAX_ATTEMPTS = 5; // 每版只要幾秒，多給幾次比當天沒有解讀好
let text = '';
let problems: string[] = [];
for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
  const retry = problems.length > 0 ? `\n\n上一版有問題，請修正：${problems.join('；')}` : '';
  const res = await fetch(`${ollama}/api/generate`, {
    method: 'POST',
    body: JSON.stringify({ model, prompt: buildPrompt(facts) + retry, stream: false, think: false, options: { temperature: 0.2, num_predict: 700 } }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) fail(`Ollama HTTP ${res.status}`);
  text = ((await res.json()) as { response?: string }).response?.trim() ?? '';
  problems = checkCommentary(text, facts);
  if (problems.length === 0) break;
  console.warn(`[risk-commentary] 第 ${attempt} 版未通過：${problems.join('；')}`);
}
if (problems.length > 0) fail(`${MAX_ATTEMPTS} 次都未通過核對，不送出`);
console.log(text);
if (!dryRun) {
  const res = await fetch(`${target}/api/risk/commentary`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'stock-tracker', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, model, dataAsOf }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) fail(`回傳失敗 HTTP ${res.status}：${(await res.text()).slice(0, 200)}`);
  console.log('[risk-commentary] 已回傳');
}
process.exit(0);
