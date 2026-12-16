// 執行：node --experimental-strip-types --no-warnings scripts/test-risk.mts （Node 22）
// 市場風險燈號的門檻、解說、法人解析與服務；不連網路。
import assert from 'node:assert/strict';
import { evaluateRisk, sectorExposure, sectorFromCode, sectorFromText } from '../shared/risk.ts';
import type { DailyClose, RiskInputs, RiskItemKey, TwMarketDay } from '../shared/risk.ts';
import { buildFacts, buildPrompt, checkCommentary } from '../server/services/riskCommentary.ts';
import { parseInstitutional, parseMarketDays, RiskService, taipeiMonthStart } from '../server/services/risk.ts';
import type { IMarketDataProvider } from '../server/providers/IPriceProvider.ts';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

const series = (...v: number[]): DailyClose[] => v.map((close, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, close }));
const empty: RiskInputs = { us10y: [], sox: [], nasdaq: [], vix: [], usdTwd: [], dxy: [], tsmAdr: [], tsmTw: [], institutional: [], twMarket: [] };
const market = (rows: [number, number][]): TwMarketDay[] => rows.map(([index, turnover], i) => ({
  date: `2026-12-${String(i + 1).padStart(2, '0')}`, index, turnover: turnover * 1e8,
}));
const item = (input: Partial<RiskInputs>, key: RiskItemKey) =>
  evaluateRisk({ ...empty, ...input }, 'now').groups.flatMap(g => g.items).find(i => i.key === key)!;
const inst = (...foreign: number[]) => foreign.map((f, i) => ({ date: `2026-11-0${i + 1}`, foreign: f, trust: 1, dealer: -1 }));

await test('美債：看水位也看速度', () => {
  assert.equal(item({ us10y: series(4.5, 4.52) }, 'us10y').level, 'green');
  assert.equal(item({ us10y: series(5.02, 5.01) }, 'us10y').level, 'yellow');
  assert.equal(item({ us10y: series(4.5, 4.65) }, 'us10y').level, 'yellow');
  const red = item({ us10y: series(4.83, 4.85, 4.94, 4.92, 5.05, 5.11) }, 'us10y');
  assert.equal(red.level, 'red');
  assert.match(red.explain.now, /\+28bp.*急升/);
});

await test('指數單日跌幅、VIX、台幣貶幅門檻', () => {
  assert.equal(item({ sox: series(100, 98.1) }, 'sox').level, 'green');
  assert.equal(item({ sox: series(100, 97.4) }, 'sox').level, 'yellow');
  assert.equal(item({ sox: series(100, 96) }, 'sox').level, 'red');
  assert.equal(item({ vix: series(15, 18) }, 'vix').level, 'green');
  assert.equal(item({ vix: series(15, 31) }, 'vix').level, 'red');
  assert.equal(item({ usdTwd: series(32, 32.2) }, 'usdTwd').level, 'yellow');
  assert.equal(item({ usdTwd: series(32, 31.5) }, 'usdTwd').level, 'green');
});

await test('外資：金額與連賣', () => {
  assert.equal(item({ institutional: inst(5, -3) }, 'foreign').level, 'green');
  assert.equal(item({ institutional: inst(5, -150) }, 'foreign').level, 'yellow');
  assert.equal(item({ institutional: inst(5, -350) }, 'foreign').level, 'red');
  assert.equal(item({ institutional: inst(-1, -2, -3) }, 'foreign').level, 'red');
});

await test('ADR 溢價換算', () => {
  const x = item({ tsmAdr: series(360, 370), tsmTw: series(2300, 2300), usdTwd: series(33, 33) }, 'tsmAdr');
  assert.match(x.sub, /溢價約 \+6\.2%/);
});

await test('抓不到資料時不亮綠燈', () => {
  const b = evaluateRisk({ ...empty, vix: series(15, 15) }, 'now');
  assert.equal(b.groups.find(g => g.key === 'flow')!.level, 'unknown');
  assert.equal(b.alertCount, 0);
  assert.ok(b.failed.includes('us10y'));
});

await test('證交所法人表解析（億元）', () => {
  const raw = { stat: 'OK', title: '115年12月02日 三大法人買賣金額統計表', data: [
    ['自營商(自行買賣)', '', '', '-3,213,262,887'], ['自營商(避險)', '', '', '-2,481,298,050'], ['投信', '', '', '4,914,085,686'],
    ['外資及陸資(不含外資自營商)', '', '', '-267,118,057'], ['外資自營商', '', '', '0'], ['合計', '', '', '-1,047,593,308'],
  ] };
  assert.deepEqual(parseInstitutional(raw), { date: '2026-12-02', foreign: -2.7, trust: 49.1, dealer: -56.9 });
  assert.equal(parseInstitutional({ stat: '很抱歉，沒有符合條件的資料!' }), null);
});

await test('產業分類與曝險', () => {
  assert.equal(sectorFromCode('24'), 'semi');
  assert.equal(sectorFromCode('28'), 'electronics');
  assert.equal(sectorFromCode(''), 'unknown');
  assert.equal(sectorFromText('IC 設計'), 'semi');
  assert.equal(sectorFromText(''), null);
  const e = sectorExposure([
    { stockCode: '2330', market: 'TWSE', currentValue: 60 }, { stockCode: '0050', market: 'ETF', currentValue: 40 },
  ], { '2330': 'semi' });
  assert.deepEqual(e.map(x => [x.key, x.pct]), [['semi', 60], ['etf', 40]]);
});

await test('RiskService：快取、單一來源失敗不影響其他', async () => {
  let calls = 0;
  const provider: IMarketDataProvider = {
    fetchTickerQuote: async () => null,
    fetchTickerBars: async t => {
      calls++;
      if (t === '^VIX') throw new Error('down');
      return series(100, 101).map(p => ({ ...p, open: p.close, high: p.close, low: p.close, volume: 0 }));
    },
  };
  let t = 0;
  const s = new RiskService(provider, async () => { throw new Error('offline'); }, () => t);
  const a = await s.getBoard();
  assert.ok(a.failed.includes('vix') && a.failed.includes('foreign') && a.failed.includes('taiex') && a.failed.includes('turnover') && !a.failed.includes('sox'));
  await s.getBoard();
  assert.equal(calls, 8);
  t = 61_000;
  await s.getBoard();
  assert.equal(calls, 16);
});

await test('加權漲跌幅與成交值對均量；不夠算就不編造', () => {
  const prior: [number, number][] = [[100, 100], [100, 100], [100, 100], [100, 100], [100, 100]];
  assert.equal(item({ twMarket: market([...prior, [101, 80]]) }, 'taiex').level, 'green');
  assert.match(item({ twMarket: market([...prior, [101, 80]]) }, 'taiex').value, /^\+1\.00%$/);
  assert.equal(item({ twMarket: market([...prior, [97.5, 80]]) }, 'taiex').level, 'yellow');
  assert.equal(item({ twMarket: market([...prior, [96, 80]]) }, 'taiex').level, 'red');
  const normal = item({ twMarket: market([...prior, [101, 80]]) }, 'turnover');
  assert.equal(normal.level, 'green');
  assert.equal(normal.value, '80 億');
  assert.equal(normal.sub, '5 日均量 80%');
  assert.equal(item({ twMarket: market([...prior, [101, 60]]) }, 'turnover').level, 'yellow');
  assert.equal(item({ twMarket: market([...prior, [101, 40]]) }, 'turnover').level, 'red');
  assert.equal(item({ twMarket: market([[100, 100], [101, 50]]) }, 'turnover').value, '—');
  assert.equal(item({ twMarket: [] }, 'taiex').value, '—');
  const board = evaluateRisk({ ...empty, us10y: series(5, 5.1) }, 'now');
  assert.ok(board.failed.includes('taiex') && board.failed.includes('turnover'));
  assert.notEqual(board.groups.find(g => g.key === 'rates')!.items[0].level, 'unknown');
  assert.equal(board.groups.find(g => g.key === 'flow')!.items.map(i => i.key).slice(0, 2).join(), 'taiex,turnover');
});

await test('FMTQIK：兩種格式、壞列略過、這個月失敗就不拿上個月冒充', async () => {
  assert.deepEqual(parseMarketDays([
    { Date: '1151201', TradeValue: '100000000000', TAIEX: '100.5', Change: '1' },
    { Date: '1151202', TradeValue: '0', TAIEX: '101', Change: '1' },
  ]), [{ date: '2026-12-01', index: 100.5, turnover: 100000000000 }]);
  const rwd = parseMarketDays({ stat: 'OK', data: [['115/12/16', '1', '80,000,000,000', '1', '36,866.52', '764.46'], ['壞']] });
  assert.deepEqual(rwd, [{ date: '2026-12-16', index: 36866.52, turnover: 80000000000 }]);
  assert.deepEqual(parseMarketDays({ stat: '很抱歉，沒有符合條件的資料!' }), []);
  assert.deepEqual(parseMarketDays(null), []);
  assert.equal(taipeiMonthStart(Date.parse('2026-12-16T01:00:00Z'), 1), '20261101');

  const urls: string[] = [];
  const provider: IMarketDataProvider = {
    fetchTickerQuote: async () => null,
    fetchTickerBars: async () => series(100, 103).map(p => ({ ...p, open: p.close, high: p.close, low: p.close, volume: 0 })),
  };
  const row = (date: string, index: string, value: string) => [date, '1', value, '1', index, '1'];
  const dec = { stat: 'OK', data: ['11', '12', '13', '14', '15', '16'].map((d, i) => row(`115/12/${d}`, i < 5 ? '100' : '103', i < 5 ? '10000000000' : '6000000000')) };
  const s = new RiskService(provider, async url => {
    urls.push(url);
    if (url.includes('FMTQIK') && url.includes('date=20261201')) return dec;
    if (url.includes('FMTQIK')) return { stat: 'OK', data: [] };
    throw new Error('offline');
  }, () => Date.parse('2026-12-16T01:00:00Z'));
  const b = await s.getBoard();
  const taiex = b.groups.flatMap(g => g.items).find(i => i.key === 'taiex')!;
  const turnover = b.groups.flatMap(g => g.items).find(i => i.key === 'turnover')!;
  assert.equal(taiex.level, 'green');
  assert.equal(taiex.value, '+3.00%');
  assert.equal(turnover.level, 'yellow');
  assert.equal(turnover.value, '60 億');
  assert.equal(turnover.sub, '5 日均量 60%');
  assert.ok(b.failed.includes('foreign') && !b.failed.includes('sox') && !b.failed.includes('taiex'));
  assert.ok(urls.some(u => u.includes('date=20261201')) && urls.some(u => u.includes('date=20261101')));

  const stale = new RiskService(provider, async url => {
    if (url.includes('date=20261201')) throw new Error('down');
    if (url.includes('FMTQIK')) return dec;
    throw new Error('offline');
  }, () => Date.parse('2026-12-16T01:00:00Z'));
  const missed = await stale.getBoard();
  assert.ok(missed.failed.includes('taiex') && missed.failed.includes('turnover') && !missed.failed.includes('sox'));
});

await test('解讀先講台股；大盤與成交量可寫，融資與期貨仍不可', () => {
  const prompt = buildPrompt('數據');
  assert.match(prompt, /先寫台股：加權指數漲跌、成交值/);
  assert.match(prompt, /美股、美債、美元只當背景/);
  assert.match(prompt, /可以寫大盤、成交量/);
  assert.match(prompt, /融資、期貨/);
  assert.doesNotMatch(prompt, /數據裡沒有台股大盤指數/);
  const facts = buildFacts(evaluateRisk({
    ...empty,
    us10y: series(5.02, 5.08),
    twMarket: market([[100, 100], [100, 100], [100, 100], [100, 100], [100, 100], [101, 100]]),
    institutional: [{ date: '2026-12-06', foreign: 10, trust: 1, dealer: -1 }],
  }, 'now'));
  assert.ok(facts.indexOf('加權指數') < facts.indexOf('美債 10 年期'));
  assert.ok(facts.indexOf('三大法人') === -1 || facts.indexOf('外資現貨') < facts.indexOf('費城半導體'));
  assert.match(facts, /加權指數：最近一個交易日 \+1\.00%/);
  const wording = checkCommentary('大盤成交量與量能都偏低，這句只在確認這些用詞沒有被擋下來。', facts);
  assert.deepEqual(wording.filter(p => /成交量|量能|大盤/.test(p)), []);
  assert.match(checkCommentary('若把融資餘額寫進來，這句應該被退回，因為這次還沒有這個指標。', facts).join(''), /融資/);
  assert.match(checkCommentary('加權指數今天明顯下跌，權值股波動可能放大，需要對照成交值。', facts).join(''), /方向寫反/);
  assert.deepEqual(checkCommentary('加權指數上漲，成交值約為近期均量，開盤後可觀察法人是否轉向。', facts), []);
});

await test('AI 解讀核對：杜撰數字與買賣建議會被擋', () => {
  const facts = '美債 10 年期：殖利率 5.08%，近 5 個交易日 +17bp；加權 41,252';
  assert.deepEqual(checkCommentary('1. 美債殖利率 5.08%，近 5 日上升 17bp，加權指數 41252，需留意估值壓力。', facts), []);
  assert.match(checkCommentary('美債殖利率來到 5.3%，短線壓力偏大，請持續觀察盤勢變化。', facts)[0], /5\.3/);
  assert.match(checkCommentary('美債殖利率來到五點三%，短線壓力偏大，請持續觀察盤勢變化。', facts)[0], /阿拉伯/);
  assert.match(checkCommentary('殖利率 5.08% 偏高，電子族群壓力大，宜先減碼觀望。', facts)[0], /買賣建議/);
});

await test('AI 解讀核對：方向寫反、主詞不清、數據外的指標會被擋', () => {
  const facts = buildFacts(evaluateRisk({ ...empty, usdTwd: series(33.19, 32.917), institutional: [{ date: '2026-12-03', foreign: 343.8, trust: 92.3, dealer: 72.3 }] }, 'now'));
  assert.match(facts, /外資現貨當日是買超/);
  assert.match(facts, /近幾日是台幣升值/);
  const bad = (text: string, reason: RegExp) => assert.match(checkCommentary(text, facts).join('；'), reason, text);
  bad('開盤後應觀察外資賣壓是否因美債殖利率高檔而轉弱，以及台幣匯率變化。', /賣壓/);
  bad('今天需要留意外資大幅賣超，對權值股的影響值得追蹤。', /外資是買超/);
  bad('三大法人同步賣超，市場氣氛偏弱，需要留意後續變化。', /法人是買超/);
  bad('美元兌台幣收在 32.917，近 5 日升值 0.82%，需留意匯率波動。', /主詞/);
  bad('美元兌台幣升值，需留意匯率波動對出口股的影響。', /主詞/);
  bad('開盤後可以觀察外資賣超是否收斂，以及台幣走勢。', /外資是買超/);
  bad('尾盤外資轉為賣超，需要留意權值股的後續變化。', /外資是買超/);
  bad('台幣走貶，需留意匯率波動對出口股的影響與後續變化。', /方向寫反/);
  bad('法人買超力道能否延續，將決定指數能否突破前波高點，並留意支撐位。', /突破.*前波.*高點.*支撐位/);
  bad('外資買超 343.8 億，顯示資金持續流入台股市場。', /持續或連續/);
  assert.deepEqual(checkCommentary(
    '外資買超 343.8 億，投信買超 92.3 億。台幣近期升值，匯價 32.917。\n開盤後可觀察外資是否轉為賣超、台幣是否轉為貶值，以及資金是否持續流入。', facts), []);
  assert.deepEqual(checkCommentary('開盤後可觀察法人買賣超是否轉向，並追蹤外資買賣超方向與台幣走勢。', facts), []);
});

await test('AI 解讀核對：燈號等級寫高與安撫語氣會被擋', () => {
  const facts = buildFacts(evaluateRisk({ ...empty, us10y: series(5.02, 5.08) }, 'now'));
  assert.match(facts, /美債 10 年期（留意）/);
  const bad = (text: string, reason: RegExp) => assert.match(checkCommentary(text, facts).join('；'), reason, text);
  bad('美債殖利率已高於門檻，此項指標亮起警示燈號，需要持續追蹤。', /不可寫「警示」/);
  bad('美債殖利率目前是紅燈，水位處於高檔，需要持續追蹤。', /不可寫「紅燈」/);
  bad('其他指標未達門檻，無需過度擔憂短期波動帶來的風險。', /安撫/);
  bad('籌碼面有支撐，整體市場情緒尚屬穩定，美債殖利率仍在高檔。', /安撫/);
  bad('目前風險可控，投資人可以放心觀察美債殖利率變化。', /安撫/);
  assert.deepEqual(checkCommentary('美債殖利率 5.08% 亮黃燈，狀態為留意；其他指標未達警示門檻，不代表沒有風險。', facts), []);
  const red = buildFacts(evaluateRisk({ ...empty, vix: series(15, 31) }, 'now'));
  assert.deepEqual(checkCommentary('VIX 恐慌指數 31.0，目前為警示狀態，需要留意市場波動放大。', red), []);
});

console.log(`\n${passed} passed`);
