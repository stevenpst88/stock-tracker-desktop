// 市場風險每日存檔 → Obsidian（只在 Jarvis 主機上跑）。
//   {根目錄}/{日期}.md                指標、解讀、公告主旨、新聞標題與連結
//   {根目錄}/原文/{日期}_原文.md       公告說明全文與新聞內文
//   {根目錄}/原文/data/{日期}.json     同一份資料的機器可讀版
// 「原文」資料夾放 .noindex，量大且未經整理，不讓 Jarvis 當成筆記檢索。
import fs from 'node:fs';
import path from 'node:path';
import type { Announcement, Headline, News } from './news.mts';
import { NEWS_SOURCE_LABEL } from './news.mts';
import type { Analysis } from './news-analysis.mts';
import type { RiskBoard, RiskLevel } from '../../shared/risk.ts';

export interface RejectedAttempt {
  attempt: number;
  reasons: string[];
  draft: string;
}

export interface ArchiveRun {
  at: string;
  dataAsOf: string;
  indicators: { group: string; label: string; value: string; sub: string; level: RiskLevel; asOf: string | null }[];
  commentary: string | null;
  analysis?: Analysis | null;
  /** 指標解讀未通過核對時的各版退回規則與草稿（只寫本機存檔，不回傳網頁版） */
  commentaryRejections?: RejectedAttempt[];
  /** 綜合分析未通過核對時的各版退回規則與草稿（只寫本機存檔，不回傳網頁版） */
  analysisRejections?: RejectedAttempt[];
}

export interface ArchiveData {
  date: string;
  runs: ArchiveRun[];
  announcements: Announcement[];
  headlines: Headline[];
  /** 最後一次執行時抓不到的來源 */
  failed: string[];
}

const LEVEL: Record<RiskLevel, string> = { red: '警示', yellow: '留意', green: '未達門檻', info: '僅供參考', unknown: '無資料' };
const NOTES_HEADING = '## 事後觀察';

export const taipeiDate = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const taipeiTime = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace('T', ' ');

export function toRun(
  board: RiskBoard,
  commentary: string | null,
  at: string,
  analysis: Analysis | null = null,
  rejections?: { commentary?: RejectedAttempt[]; analysis?: RejectedAttempt[] },
): ArchiveRun {
  const indicators = board.groups.flatMap(g => g.items.map(i => ({ group: g.label, label: i.label, value: i.value, sub: i.sub, level: i.level, asOf: i.asOf })));
  const run: ArchiveRun = { at, dataAsOf: indicators.map(i => i.asOf ?? '').sort().at(-1) ?? '', indicators, commentary, analysis };
  if (rejections?.commentary && rejections.commentary.length > 0) run.commentaryRejections = rejections.commentary;
  if (rejections?.analysis && rejections.analysis.length > 0) run.analysisRejections = rejections.analysis;
  return run;
}

/** 讀取指定日期的原始 JSON 存檔；檔案不存在回 null，內容損毀照常丟錯。 */
export function readArchive(root: string, date: string): ArchiveData | null {
  const dataFile = path.join(root, '原文', 'data', `${date}.json`);
  if (!fs.existsSync(dataFile)) return null;
  return JSON.parse(fs.readFileSync(dataFile, 'utf8')) as ArchiveData;
}

/** 今日存檔裡是否已有通過核對的指標解讀 */
export function hasVerifiedCommentary(d: ArchiveData | null): boolean {
  return Boolean(d?.runs.some(r => typeof r.commentary === 'string' && r.commentary.trim().length > 0));
}

/** 取今日存檔裡最新一筆通過核對的市場＋新聞綜合分析 */
export function latestVerifiedAnalysis(d: ArchiveData | null): Analysis | null {
  if (!d) return null;
  return [...d.runs].reverse().find(r => r.analysis)?.analysis ?? null;
}

/** 同一天重跑：公告與新聞取聯集，執行紀錄往後加 */
export function mergeArchive(prev: ArchiveData | null, date: string, run: ArchiveRun, news: News): ArchiveData {
  const union = <T extends { id: string }>(a: T[], b: T[]) => [...new Map([...a, ...b].map(x => [x.id, x])).values()];
  return {
    date,
    runs: [...(prev?.runs ?? []), run],
    announcements: union(prev?.announcements ?? [], news.announcements),
    headlines: union(prev?.headlines ?? [], news.headlines).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)),
    failed: news.failed.map(k => NEWS_SOURCE_LABEL[k]),
  };
}

/** 外部文字放進筆記前，拿掉會被 Obsidian 或外掛當成語法的字元（HTML、程式區塊、內嵌查詢、嵌入） */
export function plain(s: string): string {
  return s.replace(/</g, '＜').replace(/`/g, "'").replace(/~~~/g, '～～～').replace(/\[\[/g, '［［').replace(/!\[/g, '！[').replace(/%%/g, '％％').replace(/\$\$/g, '＄＄');
}
const line = (s: string) => plain(s).replace(/\s+/g, ' ').trim();
const cell = (s: string) => line(s).replace(/\|/g, '｜');
const linkText = (s: string) => line(s).replace(/\[/g, '［').replace(/\]/g, '］');
const front = (date: string, type: string) => `---\ntype: ${type}\ndate: ${date}\ntags: [市場風險]\n---\n`;

function renderRejections(rejections: RejectedAttempt[] | undefined): string[] {
  if (!rejections || rejections.length === 0) return [];
  return [
    '',
    '### 核對未通過紀錄（僅本機存檔）',
    ...rejections.flatMap(r => {
      const reasons = r.reasons.map(line).join('；') || '未註明原因';
      const draftLines = plain(r.draft.trim() || '（空白草稿）').split('\n').map(l => `  > ${l}`);
      return [`- 第 ${r.attempt} 版：${reasons}`, ...draftLines];
    }),
  ];
}

export function renderSummary(d: ArchiveData, notes = ''): string {
  const run = d.runs[d.runs.length - 1];
  const withText = [...d.runs].reverse().find(r => r.commentary);
  const analysis = [...d.runs].reverse().find(r => r.analysis)?.analysis;
  const commentaryRejections = [...d.runs].reverse().find(r => r.commentaryRejections?.length)?.commentaryRejections;
  const analysisRejections = [...d.runs].reverse().find(r => r.analysisRejections?.length)?.analysisRejections;
  return [
    front(d.date, 'market-risk'),
    `# 市場風險 ${d.date}`,
    '',
    `資料日期 ${run.dataAsOf || '不明'}・${taipeiTime(run.at)} 存檔・完整內文：[[${d.date}_原文]]`,
    ...(d.failed.length > 0 ? ['', `> 這次抓不到：${d.failed.join('、')}`] : []),
    '',
    '## 市場＋新聞綜合分析（AI 產生，可能有錯）',
    ...(analysis ? [
      plain(analysis.text),
      '',
      '引用的新聞：',
      ...analysis.sources.map(s => `- ${s.ref}　[${linkText(s.title)}](${s.url})`),
    ] : ['今天沒有通過核對的綜合分析。', ...renderRejections(analysisRejections)]),
    '',
    '## 指標',
    '| 面向 | 指標 | 數值 | 補充 | 燈號 | 資料日 |',
    '|---|---|---|---|---|---|',
    ...run.indicators.map(i => `| ${cell(i.group)} | ${cell(i.label)} | ${cell(i.value)} | ${cell(i.sub)} | ${LEVEL[i.level]} | ${i.asOf ?? '—'} |`),
    '',
    '## 指標解讀（同步顯示在 app）',
    ...(withText?.commentary
      ? [plain(withText.commentary)]
      : ['今天沒有通過核對的解讀。', ...renderRejections(commentaryRejections)]),
    '',
    `## 重大訊息（${d.announcements.length} 則）`,
    ...d.announcements.map(a => `- ${a.code} ${line(a.name)}｜${line(a.subject)}（${a.date.slice(5)} ${a.time}）`),
    '',
    `## 新聞（${d.headlines.length} 則）`,
    ...d.headlines.map(h => `- [${linkText(h.title)}](${h.url})（${taipeiTime(h.publishedAt)}${h.codes.length > 0 ? `・${h.codes.join(' ')}` : ''}）`),
    '',
    NOTES_HEADING,
    notes.trim(),
    '',
  ].join('\n');
}

export function renderFullText(d: ArchiveData): string {
  const body = (s: string) => plain(s).split('\n').map(l => `> ${l}`).join('\n');
  return [
    front(d.date, 'market-risk-source'),
    `# ${d.date} 公告與新聞原文`,
    '',
    '外部來源的原始內容，未經查證。僅供個人參考。',
    '',
    '## 重大訊息',
    ...d.announcements.flatMap(a => [`### ${a.code} ${line(a.name)}｜${line(a.subject)}`, `${a.market}・${a.date} ${a.time}`, '', body(a.detail), '']),
    '## 新聞',
    ...d.headlines.flatMap(h => [`### ${line(h.title)}`, `鉅亨・${taipeiTime(h.publishedAt)}・${h.url}`, '', body(h.content || h.summary), '']),
  ].join('\n');
}

function write(file: string, content: string) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

/** 回傳摘要筆記的路徑 */
export function writeArchive(root: string, run: ArchiveRun, news: News): string {
  const date = taipeiDate(Date.parse(run.at));
  const source = path.join(root, '原文');
  const dataDir = path.join(source, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(source, '.noindex'), '');

  const dataFile = path.join(dataDir, `${date}.json`);
  // 舊檔壞掉就讓它丟錯，不要默默蓋掉已存的資料
  const prev = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) as ArchiveData : null;
  const data = mergeArchive(prev, date, run, news);

  const summary = path.join(root, `${date}.md`);
  const old = fs.existsSync(summary) ? fs.readFileSync(summary, 'utf8') : '';
  const at = old.indexOf(`\n${NOTES_HEADING}\n`);
  const notes = at >= 0 ? old.slice(at + NOTES_HEADING.length + 2) : ''; // 使用者手寫的觀察要留著

  write(dataFile, JSON.stringify(data));
  write(path.join(source, `${date}_原文.md`), renderFullText(data));
  write(summary, renderSummary(data, notes));
  return summary;
}
