// Jarvis 用：抓市場風險數據 → 本機 Ollama 解讀 → 核對 → 有存檔目錄時再產生「市場＋新聞綜合分析」。
// 指標解讀通過就回傳網頁版；指標解讀未通過但綜合分析通過時，仍會回傳綜合分析，不讓 app 卡在前一天。
// 解讀提示詞在 server/services/riskCommentary.ts 的 buildPrompt：先講台股（加權、成交值、三大法人、融資餘額、台指期外資未平倉），美股、美債、美元當背景。仍不給買賣建議。
//   node --experimental-strip-types --no-warnings scripts/jarvis-risk-commentary.mts [--dry-run] [--retry-if-missing]
// 設定（環境變數，或 ~/.stock-tracker-jarvis.env）：STOCK_TRACKER_URL、JARVIS_INGEST_TOKEN；
// 選用 OLLAMA_URL、RISK_MODEL、RISK_ARCHIVE_DIR（預設 ~/Obsidian/Jarvis/04-Knowledge/市場風險；
// --dry-run 只有明確設了它才存檔）。--retry-if-missing 會先檢查今日存檔是否已有通過核對的指標解讀，有就直接 exit 0。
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
import { latestVerifiedAnalysis, toRun, writeArchive } from './lib/news-archive.mts';
import type { RejectedAttempt } from './lib/news-archive.mts';
import { runChecked, shouldSkipRetry } from './lib/risk-run.mts';

const envFile = path.join(os.homedir(), '.stock-tracker-jarvis.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const dryRun = process.argv.includes('--dry-run');
const retryIfMissing = process.argv.includes('--retry-if-missing');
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

function defaultArchiveDir(): string {
  return path.join(os.homedir(), 'Obsidian', 'Jarvis', '04-Knowledge', '市場風險');
}

const archiveDir = process.env.RISK_ARCHIVE_DIR || (dryRun ? null : defaultArchiveDir());

let existingAnalysis: Analysis | null = null;
if (retryIfMissing) {
  const checkDir = archiveDir ?? defaultArchiveDir();
  const status = shouldSkipRetry(checkDir, Date.now());
  if (status.skip) {
    console.log(`[risk-commentary] ${status.date} 已有通過核對的指標解讀，略過重試（skipped: true）`);
    process.exit(0);
  }
  existingAnalysis = latestVerifiedAnalysis(status.existing);
  console.log(`[risk-commentary] ${status.date} 尚無通過核對的指標解讀，開始重試`);
}

async function ask(prompt: string, numPredict: number): Promise<string> {
  const res = await fetch(`${ollama}/api/generate`, {
    method: 'POST',
    body: JSON.stringify({ model, prompt, stream: false, think: false, options: { temperature: 0.2, num_predict: numPredict, num_ctx: 32768 } }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  return ((await res.json()) as { response?: string }).response?.trim() ?? '';
}

async function generate(board: RiskBoard): Promise<{ text: string | null; rejections: RejectedAttempt[]; error: string | null }> {
  if (board.failed.length > 3) {
    return { text: null, rejections: [], error: `太多指標抓不到（${board.failed.join(', ')}），不產生解讀` };
  }
  const facts = buildFacts(board);
  return runChecked({
    label: '解讀',
    prompt: buildPrompt(facts),
    maxAttempts: MAX_ATTEMPTS,
    ask: p => ask(p, 700),
    check: t => checkCommentary(t, facts),
    onReject: r => {
      console.warn(`[risk-commentary] 解讀第 ${r.attempt} 版未通過：${r.reasons.join('；')}`);
      if (dryRun) console.warn(r.draft);
    },
  });
}

async function analyse(board: RiskBoard, headlines: Headline[]): Promise<{ analysis: Analysis | null; rejections: RejectedAttempt[]; error: string | null }> {
  if (board.failed.length > 3) return { analysis: null, rejections: [], error: '指標不足，不產生綜合分析' };
  if (headlines.length === 0) return { analysis: null, rejections: [], error: '沒有新聞，不產生綜合分析' };
  const facts = buildFacts(board);
  const usable = usableHeadlines(headlines);
  const sources = parseSelection(await ask(buildSelectPrompt(facts, usable), 200), usable);
  const res = await runChecked({
    label: '綜合分析',
    prompt: buildAnalysisPrompt(facts, sources),
    maxAttempts: MAX_ATTEMPTS,
    ask: p => ask(p, 1200),
    check: t => checkAnalysis(t, facts, sources),
    onReject: r => {
      console.warn(`[risk-commentary] 綜合分析第 ${r.attempt} 版未通過：${r.reasons.join('；')}`);
      if (dryRun) console.warn(r.draft);
    },
  });
  if (!res.text) return { analysis: null, rejections: res.rejections, error: res.error };
  return { analysis: toAnalysis(res.text, sources, board, usable), rejections: res.rejections, error: null };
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
  if (text && payload.analysis) console.log('[risk-commentary] 已回傳（含市場＋新聞綜合分析）');
  else if (text) console.log('[risk-commentary] 已回傳');
  else console.log('[risk-commentary] 指標解讀未通過核對，已先回傳市場＋新聞綜合分析');
}

const [board, news] = await Promise.all([new RiskService(new TwQuoteProvider()).getBoard(), fetchNews()]);
const dataAsOf = toRun(board, null, '').dataAsOf;
const errors: string[] = [];

// 解讀失敗也照樣存檔：公告與新聞過了今天就抓不回來。
// 綜合分析先做完再回傳；就算指標解讀未通過核對，只要綜合分析通過也會回傳網頁版，不讓畫面卡在前一天。
let text: string | null = null;
let commentaryRejections: RejectedAttempt[] = [];
try {
  const gen = await generate(board);
  text = gen.text;
  commentaryRejections = gen.rejections;
  if (text) console.log(text);
  if (gen.error) errors.push(gen.error);
} catch (e) {
  errors.push((e as Error).message);
}

let analysis: Analysis | null = null;
let analysisRejections: RejectedAttempt[] = [];
if (archiveDir) {
  if (retryIfMissing && existingAnalysis) {
    analysis = existingAnalysis;
    console.log('[risk-commentary] 沿用今日已通過核對的市場＋新聞綜合分析');
  } else {
    try {
      const res = await analyse(board, news.headlines);
      analysis = res.analysis;
      analysisRejections = res.rejections;
      if (analysis) console.log(`\n${analysis.text}\n`);
      if (res.error) errors.push(`綜合分析失敗：${res.error}`);
    } catch (e) {
      errors.push(`綜合分析失敗：${(e as Error).message}`);
    }
  }
}

if ((text || analysis) && !dryRun) {
  try {
    await post(text ?? '', dataAsOf, analysis);
  } catch (e) {
    errors.push((e as Error).message);
  }
}

if (archiveDir) {
  try {
    // 試跑的解讀沒有回傳，不寫進存檔
    const run = toRun(
      board,
      dryRun ? null : text,
      new Date().toISOString(),
      analysis,
      { commentary: commentaryRejections, analysis: analysisRejections },
    );
    const file = writeArchive(archiveDir, run, news);
    console.log(`[risk-commentary] 已存檔 ${file}（公告 ${news.announcements.length}、新聞 ${news.headlines.length}）`);
    if (news.failed.length > 0) errors.push(`已存檔，但有新聞來源抓不到：${news.failed.join('、')}`);
  } catch (e) {
    errors.push(`Obsidian 存檔失敗：${(e as Error).message}`);
  }
}

if (errors.length > 0) fail(errors.join('；'));
process.exit(0);
