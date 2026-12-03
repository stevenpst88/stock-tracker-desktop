// Jarvis AI 解讀：提示詞、輸出核對、存取（存在 settings 的 risk_commentary）。
import type { DbExecutor } from '../db/types.ts';
import type { RiskBoard, RiskCommentary } from '../../shared/risk.ts';
import { getSetting, setSetting } from './settings.ts';

export const COMMENTARY_KEY = 'risk_commentary';

export async function readCommentary(db: DbExecutor): Promise<RiskCommentary | null> {
  const raw = await getSetting(db, COMMENTARY_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw) as RiskCommentary; } catch { return null; }
}

export async function saveCommentary(db: DbExecutor, c: RiskCommentary): Promise<void> {
  await setSetting(db, COMMENTARY_KEY, JSON.stringify(c));
}

export function buildFacts(board: RiskBoard): string {
  return board.groups.flatMap(g => g.items.map(i => `[${g.label}] ${i.label}：${i.explain.now}`)).join('\n');
}

export function buildPrompt(facts: string): string {
  return `你是台股風險解讀助手。只能根據下列數據，用繁體中文寫 250 字內，分三段：今天最需要注意什麼、指標之間互相支持或矛盾之處、開盤後可觀察什麼。
規則：
- 不得杜撰數字、新聞或原因；引用數字必須和數據完全一致。
- 數字一律用阿拉伯數字（例如 5.08%、17bp、49.1 億），不可寫成中文數字，不可四捨五入。
- 「僅供參考」「未達門檻」的項目不可描述成警訊，小幅變動不可誇大。
- 已經高於門檻的水位不可寫「逼近」。
- 不得給任何買賣、加減碼、進出場建議；全文不要出現「加碼」「減碼」「進場」「出場」「停利」這些詞，描述法人動向用「買超」「賣超」。
- 純文字，不用 Markdown。

數據：
${facts}`;
}

const numbers = (s: string) => (s.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
const ADVICE = /建議[^。，]{0,6}(買|賣|布局|持有)|加碼|減碼|進場|出場|停利/;

// 中文數字寫成的量值會繞過比對，直接退回
const CJK_AMOUNT = /百分之|[零〇一二兩三四五六七八九十百千]+(點[零〇一二三四五六七八九]+|\s*[%％億]|個?基點)/;

/** 可機器檢查的問題；空陣列 = 通過。語意是否誇大無法在這裡判斷。 */
export function checkCommentary(text: string, facts: string): string[] {
  const problems: string[] = [];
  const t = text.trim();
  if (t.length < 20 || t.length > 2000) problems.push('長度不合理');
  const allowed = new Set(numbers(facts));
  const unknown = numbers(t.replace(/^\s*\d[.、)）]\s*/gm, '')).filter(n => !allowed.has(n));
  if (unknown.length > 0) problems.push(`出現數據裡沒有的數字：${[...new Set(unknown)].join('、')}`);
  if (CJK_AMOUNT.test(t)) problems.push('數字要用阿拉伯數字');
  const advice = ADVICE.exec(t);
  if (advice) problems.push(`出現買賣建議用語「${advice[0]}」`);
  return problems;
}
