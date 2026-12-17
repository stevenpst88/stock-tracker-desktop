// Jarvis 用：抓市場風險數據 → 本機 Ollama 解讀 → 核對 → 有存檔目錄時再產生「市場＋新聞綜合分析」。
// 指標解讀一定回傳網頁版；綜合分析通過核對才附在同一筆，失敗就只回傳指標解讀。公告與新聞仍寫進 Obsidian。
// 解讀提示詞在 server/services/riskCommentary.ts 的 buildPrompt：先講台股（加權、成交值、三大法人、融資餘額、台指期外資未平倉），美股、美債、美元當背景。仍不給買賣建議。
//   node --experimental-strip-types --no-warnings scripts/jarvis-risk-commentary.mts [--dry-run]
// 設定（環境變數，或 ~/.stock-tracker-jarvis.env）：STOCK_TRACKER_URL、JARVIS_INGEST_TOKEN；
// 選用 OLLAMA_URL、RISK_MODEL、RISK_ARCHIVE_DIR（預設 ~/Obsidian/Jarvis/04-Knowledge/市場風險；
// --dry-run 只有明確設了它才存檔）。回傳的指標解讀只用市場數據，不含持股，也不因綜合分析改寫。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwQuoteProvider } from '../server/providers/twQuoteProvider.ts';
import { RiskService } from '../server/services/risk.ts';
import { buildFacts, buildPrompt, checkCommentary } from '../server/services/riskCommentary.ts';
import { attachMarketAnalysis } from '../shared/risk.ts';
import type { RiskBoard } from '../shared/risk.ts';
import { fetchNews } from './lib/news.mts';
import type { Headline } from './lib/news.mts';
import { buildAnalysisPrompt, buildSelectPrompt, checkAnalysis, parseSelection, toAnalysis, usableHeadlines } from './lib/news-analysis.mts';
import type { Analysis } from './lib/news-analysis.mts';
import { toRun, writeArchive } from './lib/news-archive.mts';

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

const MAX_ATTEMPTS = 5; // 每版只要幾秒，多給幾次比當天沒有解讀好

async function ask(prompt: string, numPredict: number): Promise<string> {
  const res = await fetch(`${ollama}/api/generate`, {
    method: 'POST',
    body: JSON.stringify({ model, prompt, stream: false, think: false, options: { temperature: 0.2, num_predict: numPredict, num_ctx: 32768 } }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  return ((await res.json()) as { response?: string }).response?.trim() ?? '';
}

/** 反覆產生到通過核對；做不出來就丟錯 */
async function checked(label: string, prompt: string, numPredict: number, check: (text: string) => string[]): Promise<string> {
  let problems: string[] = [];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const retry = problems.length > 0 ? `\n\n上一版有問題，請修正：${problems.slice(0, 6).join('；')}` : '';
    const text = await ask(prompt + retry, numPredict);
    problems = check(text);
    if (problems.length === 0) return text;
    console.warn(`[risk-commentary] ${label}第 ${attempt} 版未通過：${problems.join('；')}`);
    if (dryRun) console.warn(text);
  }
  throw new Error(`${label} ${MAX_ATTEMPTS} 次都未通過核對`);
}

async function generate(board: RiskBoard): Promise<string> {
  if (board.failed.length > 3) throw new Error(`太多指標抓不到（${board.failed.join(', ')}），不產生解讀`);
  const facts = buildFacts(board);
  return checked('解讀', buildPrompt(facts), 700, t => checkCommentary(t, facts));
}

async function analyse(board: RiskBoard, headlines: Headline[]): Promise<Analysis> {
  if (board.failed.length > 3) throw new Error('指標不足，不產生綜合分析');
  if (headlines.length === 0) throw new Error('沒有新聞，不產生綜合分析');
  const facts = buildFacts(board);
  const usable = usableHeadlines(headlines);
  const sources = parseSelection(await ask(buildSelectPrompt(facts, usable), 200), usable);
  const text = await checked('綜合分析', buildAnalysisPrompt(facts, sources), 1200, t => checkAnalysis(t, facts, sources));
  return toAnalysis(text, sources, board, usable);
}

async function post(text: string, dataAsOf: string, analysis: Analysis | null): Promise<void> {
  const payload = attachMarketAnalysis({ text, model, dataAsOf }, analysis);
  const res = await fetch(`${target}/api/risk/commentary`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'stock-tracker', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`回傳失敗 HTTP ${res.status}：${(await res.text()).slice(0, 200)}`);
  console.log(payload.analysis ? '[risk-commentary] 已回傳（含市場＋新聞綜合分析）' : '[risk-commentary] 已回傳');
}

const archiveDir = process.env.RISK_ARCHIVE_DIR || (dryRun ? null : defaultArchiveDir());

function defaultArchiveDir(): string {
  return path.join(os.homedir(), 'Obsidian', 'Jarvis', '04-Knowledge', '市場風險');
}

const [board, news] = await Promise.all([new RiskService(new TwQuoteProvider()).getBoard(), fetchNews()]);
const dataAsOf = toRun(board, null, '').dataAsOf;
const errors: string[] = [];

// 解讀失敗也照樣存檔：公告與新聞過了今天就抓不回來。
// 綜合分析先做完再回傳，這樣失敗時同一筆只帶指標解讀，不會在畫面上留下失敗說明。
let text: string | null = null;
try {
  text = await generate(board);
  console.log(text);
} catch (e) {
  errors.push((e as Error).message);
}

let analysis: Analysis | null = null;
if (archiveDir) {
  try {
    analysis = await analyse(board, news.headlines);
    console.log(`\n${analysis.text}\n`);
  } catch (e) {
    errors.push(`綜合分析失敗：${(e as Error).message}`);
  }
}

if (text && !dryRun) {
  try {
    await post(text, dataAsOf, analysis);
  } catch (e) {
    errors.push((e as Error).message);
  }
}

if (archiveDir) {
  try {
    // 試跑的解讀沒有回傳，不寫進存檔
    const file = writeArchive(archiveDir, toRun(board, dryRun ? null : text, new Date().toISOString(), analysis), news);
    console.log(`[risk-commentary] 已存檔 ${file}（公告 ${news.announcements.length}、新聞 ${news.headlines.length}）`);
    if (news.failed.length > 0) errors.push(`已存檔，但有新聞來源抓不到：${news.failed.join('、')}`);
  } catch (e) {
    errors.push(`Obsidian 存檔失敗：${(e as Error).message}`);
  }
}

if (errors.length > 0) fail(errors.join('；'));
process.exit(0);
