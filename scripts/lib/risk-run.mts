// 市場風險解讀腳本的可測試核心：多輪核對紀錄、退回原因摘要、冪等重試判斷。
import { hasVerifiedCommentary, readArchive, taipeiDate } from './news-archive.mts';
import type { ArchiveData, RejectedAttempt } from './news-archive.mts';

export interface CheckRunResult {
  text: string | null;
  rejections: RejectedAttempt[];
  error: string | null;
}

/** 濃縮各版被退回的規則，讓只看最後一行錯誤的呼叫端（例如 n8n / backtest-agent）也看得到原因。 */
export function formatRejectionSummary(rejections: RejectedAttempt[]): string {
  return rejections
    .map(r => `第 ${r.attempt} 版：${r.reasons.join('、')}`)
    .join('；');
}

/** 反覆產生到通過核對；全部失敗時回傳各版退回紀錄與含具體規則的錯誤訊息。 */
export async function runChecked(opts: {
  label: string;
  prompt: string;
  maxAttempts: number;
  ask: (prompt: string) => Promise<string>;
  check: (text: string) => string[];
  onReject?: (r: RejectedAttempt) => void;
}): Promise<CheckRunResult> {
  const rejections: RejectedAttempt[] = [];
  let problems: string[] = [];
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    const retry = problems.length > 0 ? `\n\n上一版有問題，請修正：${problems.slice(0, 6).join('；')}` : '';
    const text = await opts.ask(opts.prompt + retry);
    problems = opts.check(text);
    if (problems.length === 0) return { text, rejections, error: null };
    const item: RejectedAttempt = { attempt, reasons: problems, draft: text };
    rejections.push(item);
    opts.onReject?.(item);
  }
  const summary = formatRejectionSummary(rejections);
  return {
    text: null,
    rejections,
    error: `${opts.label} ${opts.maxAttempts} 次都未通過核對（${summary}）`,
  };
}

/** --retry-if-missing 判斷：今日存檔已有通過核對的指標解讀就略過，避免重跑 Ollama 或覆寫。 */
export function shouldSkipRetry(
  archiveDir: string,
  nowMs: number,
): { skip: boolean; date: string; existing: ArchiveData | null } {
  const date = taipeiDate(nowMs);
  const existing = readArchive(archiveDir, date);
  return { skip: hasVerifiedCommentary(existing), date, existing };
}
