// Jarvis AI 解讀：提示詞、輸出核對、存取（存在 settings 的 risk_commentary）。
import type { DbExecutor } from '../db/types.ts';
import { sanitizeMarketAnalysis } from '../../shared/risk.ts';
import type { RiskBoard, RiskCommentary } from '../../shared/risk.ts';
import { getSetting, setSetting } from './settings.ts';

export const COMMENTARY_KEY = 'risk_commentary';

function storedCommentary(c: RiskCommentary): RiskCommentary {
  const analysis = sanitizeMarketAnalysis(c.analysis);
  const stored: RiskCommentary = { text: c.text, model: c.model, dataAsOf: c.dataAsOf, generatedAt: c.generatedAt };
  if (analysis) stored.analysis = analysis;
  return stored;
}

export async function readCommentary(db: DbExecutor): Promise<RiskCommentary | null> {
  const raw = await getSetting(db, COMMENTARY_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<RiskCommentary> | null;
    if (!parsed || typeof parsed.text !== 'string' || typeof parsed.model !== 'string') return null;
    if (typeof parsed.dataAsOf !== 'string' || typeof parsed.generatedAt !== 'string') return null;
    const stored = storedCommentary(parsed as RiskCommentary);
    if (!stored.text.trim() && !stored.analysis) return null;
    return stored;
  } catch { return null; }
}

/**
 * 寫入解讀。同一 dataAsOf 已存的合格內容不被空值蓋掉：
 * 新上傳的 analysis 缺少或不合格、而同一天已有合格 analysis 時保留既有 analysis；
 * 新上傳的 text 為空、而同一天已有非空 text 時保留既有 text。不同日期照常整筆換成新日期的資料。
 */
export async function saveCommentary(db: DbExecutor, c: RiskCommentary): Promise<void> {
  const next = storedCommentary(c);
  const prev = await readCommentary(db);
  if (prev && prev.dataAsOf === next.dataAsOf) {
    if (!next.analysis && prev.analysis) next.analysis = prev.analysis;
    if (!next.text.trim() && prev.text.trim()) next.text = prev.text;
  }
  await setSetting(db, COMMENTARY_KEY, JSON.stringify(next));
}

/** 容易寫反的方向由程式判定，附在數據後面讓模型照用 */
function verdicts(board: RiskBoard): string[] {
  const items = board.groups.flatMap(g => g.items);
  const lit = items.filter(i => i.level === 'red' || i.level === 'yellow')
    .map(i => `${i.label}（${i.level === 'red' ? '警示' : '留意'}）`);
  const out = [lit.length > 0 ? `亮燈的指標只有：${lit.join('、')}。` : '沒有任何指標亮燈。'];
  for (const i of items) {
    if (!i.direction) continue;
    if (i.key === 'foreign' || i.key === 'trust' || i.key === 'dealer') {
      out.push(`${i.label}當日是${i.direction === 'up' ? '買超' : '賣超'}。`);
    }
    // 匯價是「1 美元兌幾台幣」，數字上升代表台幣貶值
    if (i.key === 'usdTwd') out.push(`近幾日是台幣${i.direction === 'up' ? '貶值' : '升值'}。`);
  }
  return out;
}

const FACT_FIRST = ['taiex', 'turnover', 'foreign', 'trust', 'dealer', 'margin', 'txForeignOi'] as const;

export function buildFacts(board: RiskBoard): string {
  const items = board.groups.flatMap(g => g.items.map(i => ({ group: g.label, item: i })));
  const lead = FACT_FIRST.flatMap(key => items.filter(x => x.item.key === key));
  const rest = items.filter(x => !FACT_FIRST.includes(x.item.key as typeof FACT_FIRST[number]));
  const lines = [...lead, ...rest].map(x => `[${x.group}] ${x.item.label}：${x.item.explain.now}`);
  return [...lines, '', '程式判定（方向照這裡寫，不可寫反）：', ...verdicts(board)].join('\n');
}

export function buildPrompt(facts: string): string {
  return `你是台股風險解讀助手。只能根據下列數據，用繁體中文寫 250 字內，分三段：今天最需要注意什麼、指標之間互相支持或矛盾之處、開盤後可觀察什麼。
先寫台股：加權指數漲跌、成交值相對近 5 日均量、三大法人買賣超、融資餘額、台指期外資未平倉。美股、美債、美元只當背景，放在台股之後，不要把它們寫成主角。
規則：
- 不得杜撰數字、新聞或原因；引用數字必須和數據完全一致。
- 數字一律用阿拉伯數字（例如 5.08%、17bp、49.1 億），不可寫成中文數字，不可寫「百分之」（一律用 %），不可四捨五入。
- 「僅供參考」「未達門檻」的項目不可描述成警訊，小幅變動不可誇大。
- 已經高於門檻的水位不可寫「逼近」。
- 燈號等級照數據寫：「留意」就寫留意，不可升級寫成「警示」或「紅燈」。
- 不做安撫或樂觀判斷，不寫「無需擔憂」「可以放心」「風險可控」「整體穩定」之類；「未達門檻」只代表沒超過固定門檻，不代表沒有風險。
- 不得給任何買賣、加減碼、進出場建議；全文不要出現「加碼」「減碼」「進場」「出場」「停利」，也不要寫「建議買進／賣出／布局／持有」。
- 法人動向只用「買超」「賣超」描述，方向照程式判定；不要寫「賣壓」「買壓」。
- 寫「升值」「貶值」時，同一句裡的主詞一定是「台幣」，例如「台幣升值 0.5%」；不可寫「美元兌台幣升值」。
- 數據裡有加權指數、成交值、融資餘額或台指期外資未平倉就要寫到；標成無資料的項目不要提，也不要編造數字。可以寫大盤、成交量、成交值、量能、融資餘額、台指期外資未平倉。
- 不要寫個股價位、技術線型、選擇權、融資維持率、營收、財報或新聞，也不要寫「高點」「低點」「前日低點」「支撐」「壓力」「突破」「跌破」「站上」「均線」這類數據沒提供的價位或技術指標；只引用數據裡實際提供的數值。
- 方向必須和數據的正負號與「程式判定」一致：漲／跌、升值／貶值、買超／賣超、淨多／淨空都不可寫反；加權指數的漲跌尤其要先核對正負號。
- 法人只有單日資料時，不可寫「持續流入」「連續買超」之類的趨勢。
- 第三段優先追蹤加權指數、成交值、法人買賣超、融資餘額與台指期外資未平倉，其次才是美債、美股或台幣。
- 純文字，不用 Markdown。

數據：
${facts}`;
}

export const numbers = (s: string) => (s.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
export const ADVICE = /建議[^。，]{0,6}(買|賣|布局|持有)|加碼|減碼|進場|出場|停利/;

// 中文數字寫成的量值會繞過比對，直接退回
export const CJK_AMOUNT = /百分之|[零〇一二兩三四五六七八九十百千]+(點[零〇一二三四五六七八九]+|\s*[%％億]|個?基點)/;

// 沒有紅燈時提到「警示」「紅燈」就是把等級寫高了；「未達警示門檻」這類否定句不算
const RED_WORD = /(?<!(?:未|沒有|並無|尚無)[^，。；]{0,6})(警示|紅燈)/;
// 門檻沒到不代表安全，不讓模型替讀者下「可以放心」的結論
export const REASSURE = /(無需|不必|無須|毋須|不用|不需)[^，。；]{0,4}擔|放心|樂觀|風險(可控|不大|有限|很低|較低|偏低)|無虞|不足為(慮|懼)|整體[^，。；]{0,10}(穩定|穩健|安全)/;

// 數據裡沒有的價位或尚未納入的指標；facts 本身出現過的詞不算。大盤、成交量、加權已開放。
const BEYOND = /前波|高點|低點|支撐(位|點|區|關卡)|壓力(位|區|關卡)|突破|跌破|站上|均線|季線|月線|年線|價位|點位|K ?線|選擇權|維持率|營收|財報/g;
// 假設語氣要出現在相反方向的詞「之前」：「是否轉為賣超」可以，「賣超是否收斂」不行
const HYPOTHETICAL = /是否|能否|若|如果|會不會|可能/;
const CLAUSE_BREAK = /[。，；！？\n]/;

/** 方向寫反、主詞不清、把單日當趨勢 */
export function checkDirections(t: string, facts: string): string[] {
  const problems: string[] = [];
  const clauses = t.split(CLAUSE_BREAK);
  const sides = ['外資', '投信', '自營商'].flatMap(who => {
    const m = new RegExp(`${who}(買超|賣超) [\\d.]+ 億`).exec(facts);
    return m ? [{ who, side: m[1] }] : [];
  });
  // 三方同向時，「法人」整體也不能寫反
  if (sides.length === 3 && sides.every(x => x.side === sides[0].side)) sides.push({ who: '法人', side: sides[0].side });
  const twd = /台幣(升值|貶值) [\d.]+%/.exec(facts)?.[1];

  for (const c of clauses) {
    if (/賣壓|買壓/.test(c)) problems.push('不要寫「賣壓」「買壓」，法人動向用「買超」「賣超」');
    for (const { who, side } of sides) {
      const opposite = side === '買超' ? '賣超' : '買超';
      const own = c.replaceAll('買賣超', ''); // 「法人買賣超」不指方向
      const m = new RegExp(`${who}[^、]{0,8}?${opposite}`).exec(own);
      if (m && !HYPOTHETICAL.test(own.slice(0, m.index + m[0].length - opposite.length))) {
        problems.push(`${who}是${side}，不可寫成${opposite}`);
      }
    }
    for (const m of c.matchAll(/升值|貶值/g)) {
      // 「美元兌台幣升值」的主詞是美元匯價，不算以台幣為主詞
      if (!c.slice(0, m.index).replace(/兌\s*新?台幣/g, '').includes('台幣')) {
        problems.push(`「${c.trim()}」沒有講清楚是台幣${m[0]}，同一句要以台幣為主詞`);
      }
    }
    if (twd) {
      const opposite = twd === '升值' ? '貶' : '升';
      const own = c.replace(/兌\s*新?台幣/g, '');
      const m = new RegExp(`台幣[^、]{0,6}?${opposite}`).exec(own);
      if (m && !HYPOTHETICAL.test(own.slice(0, m.index + m[0].length - 1))) problems.push(`數據是台幣${twd}，方向寫反了`);
    }
    if (!facts.includes('連續') && /(持續|連續)(買超|賣超|流入|流出|匯入|匯出)/.test(c) && !/是否|能否|若|如果|觀察/.test(c)) {
      problems.push('只有單日資料，不可寫成持續或連續的趨勢');
    }
    const taiex = /加權指數：最近一個交易日 ([+-])/.exec(facts)?.[1];
    if (taiex && /加權/.test(c)) {
      const opposite = taiex === '+' ? /下跌|重挫|大跌|走跌|下挫|收黑/ : /上漲|大漲|走高|收紅|反彈/;
      if (opposite.test(c) && !HYPOTHETICAL.test(c)) problems.push(`加權指數是${taiex === '+' ? '上漲' : '下跌'}，方向寫反了`);
    }
    const oi = /台指期貨外資未平倉淨額為(淨多|淨空)/.exec(facts)?.[1];
    if (oi && /台指期/.test(c)) {
      const opposite = oi === '淨多' ? '淨空' : '淨多';
      if (c.includes(opposite) && !HYPOTHETICAL.test(c)) problems.push(`台指期外資未平倉是${oi}，不可寫成${opposite}`);
    }
  }
  return problems;
}

/** 可機器檢查的問題；空陣列 = 通過。這裡只擋得住固定樣式，其他語意是否誇大無法判斷。 */
export function checkCommentary(text: string, facts: string): string[] {
  const problems: string[] = [];
  const t = text.trim();
  if (t.length < 20 || t.length > 2000) problems.push('長度不合理');
  const allowed = new Set(numbers(facts));
  const unknown = numbers(t.replace(/^\s*\d[.、)）]\s*/gm, '')).filter(n => !allowed.has(n));
  if (unknown.length > 0) problems.push(`出現數據裡沒有的數字：${[...new Set(unknown)].join('、')}`);
  const cjk = CJK_AMOUNT.exec(t);
  if (cjk) problems.push(`數字要用阿拉伯數字（「${cjk[0]}」）`);
  const advice = ADVICE.exec(t);
  if (advice) problems.push(`出現買賣建議用語「${advice[0]}」`);
  const beyond = [...new Set(t.match(BEYOND) ?? [])].filter(w => !facts.includes(w));
  if (beyond.length > 0) problems.push(`提到數據裡沒有的指標或價位：${beyond.join('、')}`);
  if (!facts.includes('目前狀態：警示')) {
    const red = RED_WORD.exec(t);
    if (red) problems.push(`沒有任何指標是紅燈，不可寫「${red[1]}」；黃燈的用語是「留意」`);
  }
  const calm = REASSURE.exec(t);
  if (calm) problems.push(`不要寫安撫或樂觀判斷「${calm[0]}」`);
  problems.push(...checkDirections(t, facts));
  return [...new Set(problems)];
}
