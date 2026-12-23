// 市場風險燈號：桌面與網頁共用的型別、固定門檻與解說（純函式，不連網路）。
// 解說依當下數值產生；只描述風險與「可以檢查的事」，不給買賣建議。

export type RiskLevel = 'red' | 'yellow' | 'green' | 'info' | 'unknown';
export type RiskGroupKey = 'rates' | 'us' | 'flow' | 'fx';
export type RiskItemKey =
  | 'us10y' | 'sox' | 'nasdaq' | 'tsmAdr' | 'taiex' | 'turnover'
  | 'foreign' | 'trust' | 'dealer' | 'margin' | 'txForeignOi' | 'vix' | 'usdTwd' | 'dxy';

export interface DailyClose { date: string; close: number }

/** 單日三大法人買賣超（億元） */
export interface InstitutionalDay { date: string; foreign: number; trust: number; dealer: number }

/** 證交所上市大盤一日：加權收盤與成交金額（元）。由舊到新。 */
export interface TwMarketDay { date: string; index: number; turnover: number }

/** 上市融資金額。balance、previous 為元；缺資料用 null，不要填 0。 */
export interface MarginSnap { date: string; balance: number; previous: number }

/** 臺股期貨外資未平倉。net 為口，正是淨多、負是淨空。 */
export interface TxForeignOi { date: string; net: number; long: number; short: number }

export interface RiskInputs {
  us10y: DailyClose[];
  sox: DailyClose[];
  nasdaq: DailyClose[];
  vix: DailyClose[];
  usdTwd: DailyClose[];
  dxy: DailyClose[];
  tsmAdr: DailyClose[];
  tsmTw: DailyClose[];
  /** 由舊到新 */
  institutional: InstitutionalDay[];
  /** 證交所上市大盤；缺資料時用空陣列，不要填 0 */
  twMarket: TwMarketDay[];
  /** 缺資料時省略或 null，不要填 0 */
  margin?: MarginSnap | null;
  txForeignOi?: TxForeignOi | null;
}

export interface RiskExplain {
  what: string;
  /** 依目前數值產生的說明 */
  now: string;
  rule: string;
  impact: string[];
  checks: string[];
}

export interface RiskItem {
  key: RiskItemKey;
  label: string;
  level: RiskLevel;
  value: string;
  sub: string;
  /** 數字顏色依漲跌；null = 一般文字色 */
  direction: 'up' | 'down' | null;
  asOf: string | null;
  explain: RiskExplain;
}

export interface RiskGroup { key: RiskGroupKey; label: string; level: RiskLevel; summary: string; items: RiskItem[] }

export interface RiskBoard { groups: RiskGroup[]; alertCount: number; failed: RiskItemKey[]; fetchedAt: string }

export const THRESHOLDS = {
  us10y: { level: 5, yellowBp: 15, redBp: 25 },
  indexDrop: { yellow: -2, red: -3.5 },
  vix: { yellow: 20, red: 30 },
  usdTwd: { yellow: 0.5, red: 1 },
  foreign: { yellow: -100, red: -300, streak: 3 },
  /** 今日成交金額 ÷ 前 5 個交易日平均，百分比 */
  turnover: { yellowPct: 70, redPct: 50 },
  /** 融資餘額較前日增加的百分比 */
  margin: { yellowPct: 1, redPct: 2 },
  /** 臺股期貨外資未平倉淨額（口）；愈負愈偏空 */
  txForeignOi: { yellow: -20_000, red: -60_000 },
} as const;

/** 比較「近 5 個交易日」 */
const LOOKBACK = 5;
/** 1 ADR = 5 股台積電 */
const ADR_RATIO = 5;

const signed = (n: number, d = 2) => `${n > 0 ? '+' : ''}${n.toFixed(d)}`;
const num = (n: number, d = 2) => n.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d });
const dir = (n: number): 'up' | 'down' | null => (n > 0 ? 'up' : n < 0 ? 'down' : null);

function latest(s: DailyClose[]) {
  if (s.length < 2) return null;
  const last = s[s.length - 1];
  const prev = s[s.length - 2];
  const base = s[Math.max(0, s.length - 1 - LOOKBACK)];
  const days = Math.min(LOOKBACK, s.length - 1);
  return { last, prev, base, days, dayPct: (last.close / prev.close - 1) * 100, periodPct: (last.close / base.close - 1) * 100 };
}

type Text = Pick<RiskExplain, 'what' | 'rule' | 'impact' | 'checks'>;

const TEXT: Record<RiskItemKey, Text> = {
  us10y: {
    what: '美國 10 年期公債殖利率是全球資產定價的無風險利率基準。',
    rule: `≥${THRESHOLDS.us10y.level}% 或近 5 日上升 ≥${THRESHOLDS.us10y.yellowBp}bp 為留意；上升 ≥${THRESHOLDS.us10y.redBp}bp 為警示。`,
    impact: [
      '折現率上升，壓縮高本益比科技股與 AI 股的估值',
      '美元資產吸引力提高，外資可能調節新興市場、台幣偏貶',
      '資金可能轉往低波動、高現金流族群，電子相對傳產偏弱',
      '企業發債與借款成本墊高，資本支出大的產業壓力較大',
    ],
    checks: [
      '分辨原因：經濟強勁帶動的緩升，和通膨或升息疑慮造成的急升，影響差很多',
      '看看半導體與電子占你持股的比重，是否在能承受的範圍',
      '確認高估值持股原本設定的停損與規則是否仍適用',
    ],
  },
  sox: {
    what: '費城半導體指數反映美股半導體族群強弱，和台股電子權值股連動高。',
    rule: `單日 ≤${THRESHOLDS.indexDrop.yellow}% 為留意，≤${THRESHOLDS.indexDrop.red}% 為警示。`,
    impact: ['台股半導體與 AI 供應鏈隔日開盤容易承壓', '台積電等權值股拖累加權指數'],
    checks: ['留意開盤後是否開低走低或開低走高，不要只看開盤價', '檢查半導體持股是否接近你設定的停損價'],
  },
  nasdaq: {
    what: '那斯達克指數代表美股科技股整體風險偏好。',
    rule: `單日 ≤${THRESHOLDS.indexDrop.yellow}% 為留意，≤${THRESHOLDS.indexDrop.red}% 為警示。`,
    impact: ['科技股情緒轉弱時，台股電子族群本益比容易受壓'],
    checks: ['對照費半，判斷是半導體個別問題還是科技股全面回檔'],
  },
  tsmAdr: {
    what: '台積電 ADR（1 單位 = 5 股）是台股大盤常見的領先指標。溢價是 ADR 換算台幣後高出台北股價的幅度。',
    rule: '僅顯示，不亮燈。',
    impact: ['ADR 大跌時，台積電開盤與加權指數容易跟著走弱', '溢價長期存在，看變化比看絕對值有意義'],
    checks: ['注意兩地收盤時間不同，溢價只是估算'],
  },
  taiex: {
    what: '台灣證券交易所發行量加權股價指數的單日漲跌幅。',
    rule: `單日 ≤${THRESHOLDS.indexDrop.yellow}% 為留意，≤${THRESHOLDS.indexDrop.red}% 為警示。上漲不亮燈。`,
    impact: ['大盤跌幅擴大時，權值股與整體持股的市值波動通常跟著放大'],
    checks: ['對照成交值是高於還是低於近期均量', '對照三大法人是買超還是賣超'],
  },
  turnover: {
    what: '上市股票成交金額，和前 5 個交易日的平均相比，用來看出量能偏高還是偏弱。',
    rule: `低於或等於近 5 日均量的 ${THRESHOLDS.turnover.yellowPct}% 為留意，低於或等於 ${THRESHOLDS.turnover.redPct}% 為警示。高於均量只顯示比例，不另外亮燈。`,
    impact: ['量能明顯低於近期時，當天價格波動的代表性較弱'],
    checks: ['對照加權指數是上漲還是下跌', '這是全體市場的成交金額，不是單一持股的成交量'],
  },
  foreign: {
    what: '外資現貨買賣超（含外資自營商），收盤後公布。',
    rule: `單日賣超 ≥${-THRESHOLDS.foreign.yellow} 億為留意；≥${-THRESHOLDS.foreign.red} 億或連續 ${THRESHOLDS.foreign.streak} 日賣超為警示。`,
    impact: ['外資持股比重高，連續賣超常伴隨台幣走貶與權值股壓力'],
    checks: ['看是單日調節還是連續賣超', '到雷達頁看個股的法人買賣超是否同方向'],
  },
  trust: {
    what: '投信買賣超，含 ETF 申贖與成分股調整的影響。',
    rule: '僅顯示，不亮燈。',
    impact: ['投信是重要的內資力量，買超可部分抵銷外資賣壓'],
    checks: ['季底作帳與 ETF 換股期間，數字容易失真'],
  },
  dealer: {
    what: '自營商買賣超（自行買賣加避險）。',
    rule: '僅顯示，不亮燈。',
    impact: ['避險部位進出多為短線，參考性低於外資與投信'],
    checks: ['搭配外資與投信一起看'],
  },
  margin: {
    what: '全體上市股票的融資金額餘額，和前一個交易日相比。',
    rule: `較前日增加 ≥${THRESHOLDS.margin.yellowPct}% 為留意，≥${THRESHOLDS.margin.redPct}% 為警示。餘額下降不亮燈。`,
    impact: ['融資餘額上升代表市場槓桿變高，指數回檔時賣壓可能比較集中'],
    checks: ['對照加權指數是上漲還是下跌', '這是全體上市的金額，不是單一持股的融資'],
  },
  txForeignOi: {
    what: '期交所臺股期貨外資及陸資的未平倉口數淨額。負值是淨空，正值是淨多。',
    rule: `淨空 ≥${-THRESHOLDS.txForeignOi.yellow} 口為留意，≥${-THRESHOLDS.txForeignOi.red} 口為警示。淨多或不達上述口數不亮燈。`,
    impact: ['外資在台指期的淨空變大時，和現貨買賣超不一定同一天同方向'],
    checks: ['對照外資現貨是買超還是賣超', '這只含臺股期貨，不含小型臺指、微型臺指或選擇權'],
  },
  vix: {
    what: 'VIX 是美股 S&P 500 的預期波動度，常稱恐慌指數。',
    rule: `≥${THRESHOLDS.vix.yellow} 為留意，≥${THRESHOLDS.vix.red} 為警示。`,
    impact: ['全球避險情緒升高時，新興市場股匯容易同步承壓', '波動放大，融資部位風險提高'],
    checks: ['波動大時留意槓桿與融資部位', '確認手上現金足以應付你預期的波動'],
  },
  usdTwd: {
    what: '美元兌新台幣。數字上升代表台幣貶值，常和外資匯出同時發生。',
    rule: `近 5 日台幣貶值 ≥${THRESHOLDS.usdTwd.yellow}% 為留意，≥${THRESHOLDS.usdTwd.red}% 為警示。`,
    impact: ['急貶常伴隨外資賣超', '出口產業有匯兌利益，進口原料成本較高的產業受壓'],
    checks: ['對照外資買賣超是否同方向'],
  },
  dxy: {
    what: '美元指數反映美元相對主要貨幣的強弱。',
    rule: '僅顯示，不亮燈。',
    impact: ['美元走強時，資金傾向流回美元資產'],
    checks: ['對照新台幣是否同步走貶'],
  },
};

const LABEL: Record<RiskItemKey, string> = {
  us10y: '美債 10 年期', sox: '費城半導體', nasdaq: '那斯達克', tsmAdr: '台積電 ADR',
  taiex: '加權指數', turnover: '成交值',
  foreign: '外資現貨', trust: '投信', dealer: '自營商',
  margin: '融資餘額', txForeignOi: '台指期外資未平倉',
  vix: 'VIX 恐慌指數', usdTwd: '美元／台幣', dxy: '美元指數',
};

const LEVEL_WORD: Record<RiskLevel, string> = { red: '警示', yellow: '留意', green: '未達門檻', info: '僅供參考', unknown: '無資料' };

function make(key: RiskItemKey, level: RiskLevel, value: string, sub: string, direction: RiskItem['direction'], asOf: string, now: string): RiskItem {
  return { key, label: LABEL[key], level, value, sub, direction, asOf, explain: { ...TEXT[key], now: `${now}目前狀態：${LEVEL_WORD[level]}。` } };
}

function missing(key: RiskItemKey): RiskItem {
  return {
    key, label: LABEL[key], level: 'unknown', value: '—', sub: '暫時抓不到', direction: null, asOf: null,
    explain: { ...TEXT[key], now: '這次沒有抓到資料，無法判斷。沒有亮燈不代表沒有風險。' },
  };
}

function us10yItem(s: DailyClose[]): RiskItem {
  const x = latest(s);
  if (!x) return missing('us10y');
  const t = THRESHOLDS.us10y;
  const v = x.last.close;
  const bp = Math.round((v - x.base.close) * 100);
  const level: RiskLevel = bp >= t.redBp ? 'red' : v >= t.level || bp >= t.yellowBp ? 'yellow' : 'green';
  const speed = bp >= t.redBp ? '屬於急升。' : bp >= t.yellowBp ? '上升速度偏快。' : bp > 0 ? '屬於緩步走高。' : '沒有上升壓力。';
  const height = v >= t.level ? `水位在 ${t.level}% 以上的高檔。` : `距 ${t.level}% 高檔線還有 ${Math.round((t.level - v) * 100)}bp。`;
  return make('us10y', level, `${v.toFixed(2)}%`, `${x.days} 日 ${signed(bp, 0)}bp`, dir(bp), x.last.date,
    `殖利率 ${v.toFixed(2)}%，近 ${x.days} 個交易日從 ${x.base.close.toFixed(2)}% 變動 ${signed(bp, 0)}bp，${speed}${height}`);
}

function indexItem(key: 'sox' | 'nasdaq' | 'taiex', s: DailyClose[], digits = 0): RiskItem {
  const x = latest(s);
  if (!x) return missing(key);
  const t = THRESHOLDS.indexDrop;
  const level: RiskLevel = x.dayPct <= t.red ? 'red' : x.dayPct <= t.yellow ? 'yellow' : 'green';
  return make(key, level, `${signed(x.dayPct)}%`, num(x.last.close, digits), dir(x.dayPct), x.last.date,
    `最近一個交易日 ${signed(x.dayPct)}%，收在 ${num(x.last.close, digits)}；近 ${x.days} 日累計 ${signed(x.periodPct)}%。`);
}

function turnoverItem(days: TwMarketDay[]): RiskItem {
  const rows = days.filter(d => d.index > 0 && d.turnover > 0);
  if (rows.length < LOOKBACK + 1) return missing('turnover');
  const last = rows[rows.length - 1];
  const prior = rows.slice(-1 - LOOKBACK, -1);
  const avg = prior.reduce((s, d) => s + d.turnover, 0) / prior.length;
  if (!(avg > 0)) return missing('turnover');
  const pct = Math.round(last.turnover / avg * 1000) / 10;
  const t = THRESHOLDS.turnover;
  const level: RiskLevel = pct <= t.redPct ? 'red' : pct <= t.yellowPct ? 'yellow' : 'green';
  const yi = (n: number) => num(n / 1e8, 0);
  return make('turnover', level, `${yi(last.turnover)} 億`, `5 日均量 ${pct}%`, dir(pct - 100), last.date,
    `成交金額 ${yi(last.turnover)} 億元，前 ${LOOKBACK} 個交易日平均 ${yi(avg)} 億元，為均量的 ${pct}%。`);
}

function vixItem(s: DailyClose[]): RiskItem {
  const x = latest(s);
  if (!x) return missing('vix');
  const t = THRESHOLDS.vix;
  const v = x.last.close;
  const level: RiskLevel = v >= t.red ? 'red' : v >= t.yellow ? 'yellow' : 'green';
  const trend = v > x.base.close ? '升高' : v < x.base.close ? '回落' : '持平';
  return make('vix', level, v.toFixed(1), `${x.days} 日前 ${x.base.close.toFixed(1)}`, null, x.last.date,
    `VIX 目前 ${v.toFixed(1)}，比 ${x.days} 個交易日前的 ${x.base.close.toFixed(1)} ${trend}。`);
}

function usdTwdItem(s: DailyClose[]): RiskItem {
  const x = latest(s);
  if (!x) return missing('usdTwd');
  const t = THRESHOLDS.usdTwd;
  const p = x.periodPct;
  const level: RiskLevel = p >= t.red ? 'red' : p >= t.yellow ? 'yellow' : 'green';
  const move = p > 0 ? `貶值 ${p.toFixed(2)}%` : p < 0 ? `升值 ${(-p).toFixed(2)}%` : '持平';
  return make('usdTwd', level, x.last.close.toFixed(2), `${x.days} 日台幣${move}`, dir(p), x.last.date,
    `1 美元兌 ${x.last.close.toFixed(3)} 台幣，近 ${x.days} 個交易日台幣${move}。`);
}

function dxyItem(s: DailyClose[]): RiskItem {
  const x = latest(s);
  if (!x) return missing('dxy');
  return make('dxy', 'info', x.last.close.toFixed(1), `${x.days} 日 ${signed(x.periodPct)}%`, null, x.last.date,
    `美元指數 ${x.last.close.toFixed(1)}，近 ${x.days} 個交易日 ${signed(x.periodPct)}%。`);
}

function adrItem(adr: DailyClose[], tw: DailyClose[], fx: DailyClose[]): RiskItem {
  const a = latest(adr);
  if (!a) return missing('tsmAdr');
  const share = tw[tw.length - 1]?.close;
  const rate = fx[fx.length - 1]?.close;
  const premium = share && rate ? (a.last.close * rate / ADR_RATIO / share - 1) * 100 : null;
  const prem = premium === null ? '溢價無法計算' : `溢價約 ${signed(premium, 1)}%`;
  return make('tsmAdr', 'info', num(a.last.close), `${signed(a.dayPct)}%・${prem}`, dir(a.dayPct), a.last.date,
    `ADR 收在 ${num(a.last.close)} 美元，單日 ${signed(a.dayPct)}%，${prem}。`);
}

/** 從最新一天往回數連續賣超天數 */
export function sellStreak(days: InstitutionalDay[]): number {
  let n = 0;
  for (let i = days.length - 1; i >= 0 && days[i].foreign < 0; i--) n++;
  return n;
}

function marginItem(snap: MarginSnap | null | undefined): RiskItem {
  if (!snap || !(snap.balance > 0) || !(snap.previous > 0)) return missing('margin');
  const pct = Math.round((snap.balance / snap.previous - 1) * 1000) / 10;
  const t = THRESHOLDS.margin;
  const level: RiskLevel = pct >= t.redPct ? 'red' : pct >= t.yellowPct ? 'yellow' : 'green';
  const yi = (n: number) => num(n / 1e8, 0);
  const delta = num((snap.balance - snap.previous) / 1e8, 1);
  return make('margin', level, `${yi(snap.balance)} 億`, `較前日 ${pct > 0 ? '+' : ''}${delta} 億`, dir(pct), snap.date,
    `融資餘額 ${yi(snap.balance)} 億元，較前日 ${pct > 0 ? '增加' : pct < 0 ? '減少' : '持平'} ${delta.replace(/^-/, '')} 億元（${pct > 0 ? '+' : ''}${pct}%）。`);
}

function txOiItem(snap: TxForeignOi | null | undefined): RiskItem {
  if (!snap || snap.long < 0 || snap.short < 0 || (snap.long === 0 && snap.short === 0)) return missing('txForeignOi');
  const t = THRESHOLDS.txForeignOi;
  const level: RiskLevel = snap.net <= t.red ? 'red' : snap.net <= t.yellow ? 'yellow' : 'green';
  const side = snap.net > 0 ? '淨多' : snap.net < 0 ? '淨空' : '零';
  const abs = num(Math.abs(snap.net), 0);
  return make('txForeignOi', level, `${num(snap.net, 0)} 口`, `多 ${num(snap.long, 0)}／空 ${num(snap.short, 0)}`, dir(snap.net), snap.date,
    `台指期貨外資未平倉淨額為${side}${side === '零' ? '' : ` ${abs} 口`}（多方 ${num(snap.long, 0)} 口、空方 ${num(snap.short, 0)} 口）。`);
}

function instItems(days: InstitutionalDay[]): RiskItem[] {
  const d = days[days.length - 1];
  if (!d) return [missing('foreign'), missing('trust'), missing('dealer')];
  const t = THRESHOLDS.foreign;
  const streak = sellStreak(days);
  const level: RiskLevel = d.foreign <= t.red || streak >= t.streak ? 'red' : d.foreign <= t.yellow ? 'yellow' : 'green';
  const word = (n: number) => `${n >= 0 ? '買超' : '賣超'} ${Math.abs(n).toFixed(1)} 億`;
  const value = (n: number) => `${signed(n, 1)} 億`;
  return [
    make('foreign', level, value(d.foreign), streak >= 2 ? `連 ${streak} 日賣超` : d.date, dir(d.foreign), d.date,
      `${d.date} 外資${word(d.foreign)}${streak >= 2 ? `，已連續 ${streak} 個交易日賣超` : ''}。`),
    make('trust', 'info', value(d.trust), d.date, dir(d.trust), d.date, `${d.date} 投信${word(d.trust)}。`),
    make('dealer', 'info', value(d.dealer), d.date, dir(d.dealer), d.date, `${d.date} 自營商${word(d.dealer)}。`),
  ];
}

const RANK: Record<RiskLevel, number> = { red: 4, yellow: 3, green: 2, info: 1, unknown: 0 };

function group(key: RiskGroupKey, label: string, items: RiskItem[]): RiskGroup {
  const judged = items.filter(i => i.level !== 'info');
  const alerts = judged.filter(i => i.level === 'red' || i.level === 'yellow');
  let level = judged.reduce<RiskLevel>((m, i) => (RANK[i.level] > RANK[m] ? i.level : m), 'unknown');
  // 有項目抓不到時，不能因為其他項目沒事就顯示綠燈
  if (level === 'green' && judged.some(i => i.level === 'unknown')) level = 'unknown';
  const summary = alerts.length > 0 ? `${alerts.map(i => i.label).join('、')} 亮燈`
    : level === 'green' ? '未達門檻' : '部分資料抓不到';
  return { key, label, level, summary, items };
}

export function evaluateRisk(input: RiskInputs, fetchedAt: string): RiskBoard {
  const market = input.twMarket ?? [];
  const taiex = market.filter(d => d.index > 0).map(d => ({ date: d.date, close: d.index }));
  const groups = [
    group('rates', '利率', [us10yItem(input.us10y)]),
    group('us', '美股半導體', [indexItem('sox', input.sox), indexItem('nasdaq', input.nasdaq), adrItem(input.tsmAdr, input.tsmTw, input.usdTwd)]),
    group('flow', '籌碼情緒', [
      indexItem('taiex', taiex, 2), turnoverItem(market), ...instItems(input.institutional),
      marginItem(input.margin), txOiItem(input.txForeignOi), vixItem(input.vix),
    ]),
    group('fx', '匯率資金', [usdTwdItem(input.usdTwd), dxyItem(input.dxy)]),
  ];
  return {
    groups,
    alertCount: groups.filter(g => g.level === 'red' || g.level === 'yellow').length,
    failed: groups.flatMap(g => g.items).filter(i => i.level === 'unknown').map(i => i.key),
    fetchedAt,
  };
}

// ── 持股曝險 ─────────────────────────────────────────────

export type SectorKey = 'semi' | 'electronics' | 'finance' | 'other' | 'etf' | 'unknown';

export const SECTORS: readonly { key: SectorKey; label: string; color: string }[] = [
  { key: 'semi', label: '半導體', color: '#0a84ff' },
  { key: 'electronics', label: '電子', color: '#bf5af2' },
  { key: 'finance', label: '金融', color: '#ff9f0a' },
  { key: 'other', label: '傳產其他', color: '#10b981' },
  { key: 'etf', label: 'ETF', color: '#ec4899' },
  { key: 'unknown', label: '未分類', color: '#8e8e9c' },
];

const ELECTRONICS_CODES = new Set(['25', '26', '27', '28', '29', '30', '31', '36']);

/** 證交所／櫃買中心的產業別代碼 → 類別 */
export function sectorFromCode(code: string): SectorKey {
  if (code === '24') return 'semi';
  if (ELECTRONICS_CODES.has(code)) return 'electronics';
  if (code === '17') return 'finance';
  return /^\d+$/.test(code) ? 'other' : 'unknown';
}

/** 使用者手動填寫的產業文字 → 類別 */
export function sectorFromText(text: string): SectorKey | null {
  const s = text.trim();
  if (!s) return null;
  if (/半導體|晶圓|IC/i.test(s)) return 'semi';
  if (/電子|電腦|光電|通信|網通|資訊|伺服器|AI/i.test(s)) return 'electronics';
  if (/金融|銀行|保險|金控|證券/.test(s)) return 'finance';
  return 'other';
}

export type SectorMap = Record<string, SectorKey>;

export function sectorExposure(holdings: { stockCode: string; market: string; currentValue: number }[], sectors: SectorMap) {
  const total = holdings.reduce((s, h) => s + h.currentValue, 0);
  if (total <= 0) return [];
  const sums = new Map<SectorKey, number>();
  for (const h of holdings) {
    const key = h.market === 'ETF' ? 'etf' : sectors[h.stockCode] ?? 'unknown';
    sums.set(key, (sums.get(key) ?? 0) + h.currentValue);
  }
  return SECTORS.filter(s => (sums.get(s.key) ?? 0) > 0).map(s => ({ ...s, pct: sums.get(s.key)! / total * 100 }));
}

// ── Jarvis AI 解讀 ───────────────────────────────────────

export interface MarketAnalysisSource {
  ref: string;
  title: string;
  url: string;
}

/** 通過核對的「市場＋新聞綜合分析」。沒有這段時，畫面只留指標解讀。 */
export interface MarketAnalysis {
  text: string;
  sources: MarketAnalysisSource[];
}

export interface RiskCommentary {
  /** 指標解讀；當日指標解讀未通過核對但綜合分析通過時為空字串 '' */
  text: string;
  model: string;
  /** 解讀依據的最新資料日期 YYYY-MM-DD */
  dataAsOf: string;
  /** 伺服器收到的時間（ISO） */
  generatedAt: string;
  /**
   * 當日綜合分析。省略表示沒產生、沒通過核對，或連結不合格。
   * 不影響 text：指標解讀的內容與核對規則維持原樣。
   */
  analysis?: MarketAnalysis;
}

/** 綜合分析內文上限。模型原文最多約 2000 字，程式插入的指標對照再加一段。 */
export const ANALYSIS_TEXT_MAX = 4000;
export const ANALYSIS_TEXT_MIN = 20;
/** 新聞標題上限。外部標題可能夾帶指示，送出與顯示前先截斷。 */
export const ANALYSIS_TITLE_MAX = 120;
export const ANALYSIS_SOURCES_MAX = 24;
export const ANALYSIS_URL_MAX = 300;

/**
 * 新聞連結允許的網域，對應 scripts/lib/news.mts 的三個來源。
 * 鉅亨文章頁是 news.cnyes.com（不是抓取用的 api.cnyes.com）。
 */
export const NEWS_LINK_HOSTS = ['news.cnyes.com', 'www.tpex.org.tw', 'openapi.twse.com.tw'] as const;

const ANALYSIS_FAILURE = /^(?:今天沒有通過核對的綜合分析[。.]?|綜合分析失敗[：:][\s\S]*)$/;

function stripHidden(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
}

function limitChars(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

/** 只留 https、沒有帳號密碼、網域在允許清單裡的連結；其他一律丟掉。 */
export function newsSourceUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s.length === 0 || s.length > ANALYSIS_URL_MAX) return null;
  if (!s.startsWith('https://') || /[\s@\\]/.test(s)) return null;
  let url: URL;
  try { url = new URL(s); } catch { return null; }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null;
  if (!(NEWS_LINK_HOSTS as readonly string[]).includes(url.hostname)) return null;
  url.hash = '';
  const out = url.toString();
  return out.length <= ANALYSIS_URL_MAX ? out : null;
}

/**
 * 綜合分析送出與讀出前的限制。不合格回傳 null，呼叫端就不要附這段，
 * 也不要改成失敗說明或空白物件。
 */
export function sanitizeMarketAnalysis(input: unknown): MarketAnalysis | null {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.text !== 'string') return null;
  const text = limitChars(
    stripHidden(raw.text).replace(/[ \t\r ]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim(),
    ANALYSIS_TEXT_MAX,
  );
  if (text.length < ANALYSIS_TEXT_MIN || ANALYSIS_FAILURE.test(text)) return null;

  const sources: MarketAnalysisSource[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.sources)) {
    for (const item of raw.sources) {
      if (sources.length >= ANALYSIS_SOURCES_MAX) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const source = item as Record<string, unknown>;
      if (typeof source.ref !== 'string' || !/^N[1-9]\d{0,2}$/.test(source.ref) || seen.has(source.ref)) continue;
      if (typeof source.title !== 'string' || typeof source.url !== 'string') continue;
      const url = newsSourceUrl(source.url);
      const title = limitChars(stripHidden(source.title).replace(/\s+/g, ' ').trim(), ANALYSIS_TITLE_MAX);
      if (!url || !title) continue;
      seen.add(source.ref);
      sources.push({ ref: source.ref, title, url });
    }
  }
  return { text, sources };
}

/** 指標解讀三個欄位原樣保留；綜合分析沒通過限制就不放進 body。 */
export function attachMarketAnalysis(
  body: { text: string; model: string; dataAsOf: string },
  analysis: unknown,
): { text: string; model: string; dataAsOf: string; analysis?: MarketAnalysis } {
  const clean = sanitizeMarketAnalysis(analysis);
  return clean ? { ...body, analysis: clean } : { ...body };
}
