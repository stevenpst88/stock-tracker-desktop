// 執行：node --experimental-strip-types --no-warnings scripts/test-news.mts （Node 22）
// 公告與新聞的解析、抓取、綜合分析核對與 Obsidian 存檔；全假資料，不連網路、不呼叫模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchNews, htmlToText, parseAnnouncements, parseHeadlines } from './lib/news.mts';
import { buildAnalysisPrompt, checkAnalysis, parseSelection, toAnalysis, usableHeadlines } from './lib/news-analysis.mts';
import { buildFacts, buildPrompt, checkCommentary } from '../server/services/riskCommentary.ts';
import { ANALYSIS_TEXT_MAX, ANALYSIS_TITLE_MAX, attachMarketAnalysis, newsSourceUrl, sanitizeMarketAnalysis } from '../shared/risk.ts';
import { evaluateRisk } from '../shared/risk.ts';
import { toRun, writeArchive } from './lib/news-archive.mts';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

const twse = [{ '發言日期': '1151203', '發言時間': '90620', '公司代號': '9901', '公司名稱': '測試甲', '主旨 ': '公告本公司\r\n召開法說會', '說明': '1.事實發生日:115/12/03\r\n2.內容' }];
const tpex = [{ Date: '1151203', '發言日期': '1151202', '發言時間': '170004', SecuritiesCompanyCode: '9902', CompanyName: '測試乙', '主旨': '公告更名', '說明': '說明乙' }];
const story = (id: number, extra: object = {}) => ({ newsId: id, title: `標題${id}`, publishAt: 1796303523 + id, summary: '', stock: [], content: '&lt;p&gt;第一段 &amp;amp; 內容&lt;/p&gt;&lt;p&gt;第二段&lt;/p&gt;', ...extra });
const page = (data: object[], last = 1) => ({ items: { data, last_page: last } });
const series = (...v: number[]) => v.map((close, i) => ({ date: `2026-12-0${i + 1}`, close }));

await test('重大訊息：兩個市場的欄位與民國日期', () => {
  const [a] = parseAnnouncements(twse, 'TWSE');
  assert.deepEqual([a.code, a.name, a.subject, a.date, a.time], ['9901', '測試甲', '公告本公司 召開法說會', '2026-12-03', '09:06']);
  assert.equal(a.detail, '1.事實發生日:115/12/03\n2.內容');
  assert.equal(parseAnnouncements(tpex, 'TPEx')[0].time, '17:00');
  assert.deepEqual(parseAnnouncements([], 'TWSE'), []);
  assert.throws(() => parseAnnouncements([{ foo: 'bar' }], 'TWSE'), /欄位不符/);
  assert.throws(() => parseAnnouncements({ error: 1 }, 'TWSE'), /格式不符/);
});

await test('新聞：內文轉純文字、摘要補位、連結只用固定網域', () => {
  assert.equal(htmlToText('&lt;p&gt;甲&lt;/p&gt;&lt;script&gt;x()&lt;/script&gt;&lt;br&gt;乙&nbsp;丙'), '甲\n乙 丙');
  const [h] = parseHeadlines(page([story(7, { url: 'https://evil.example/x', stock: ['9901', 'US-NVDA', 3] })]));
  assert.equal(h.url, 'https://news.cnyes.com/news/id/7');
  assert.equal(h.content, '第一段 & 內容\n第二段');
  assert.equal(h.summary, '第一段 & 內容 第二段');
  assert.deepEqual(h.codes, ['9901']);
  assert.ok(parseHeadlines(page([story(8, { content: '長'.repeat(300) })]))[0].summary.endsWith('…'));
  assert.throws(() => parseHeadlines({}), /格式不符/);
});

await test('抓取：分頁、單一來源失敗不影響其他', async () => {
  const urls: string[] = [];
  const n = await fetchNews(async url => {
    urls.push(url);
    if (url.includes('tpex')) throw new Error('down');
    if (url.includes('twse')) return twse;
    return page([story(url.endsWith('page=1') ? 1 : 2)], 2);
  }, 1796310000_000);
  assert.deepEqual(n.failed, ['tpex']);
  assert.deepEqual(n.headlines.map(h => h.id), ['cnyes|2', 'cnyes|1']);
  assert.equal(urls.filter(u => u.includes('cnyes')).length, 2);
});

await test('綜合分析：挑新聞與引用核對', () => {
  const headlines = parseHeadlines(page([story(1, { content: '外資今天賣超某股 55 億元' }), story(2, { content: '營收年增 12%' }), story(3, { content: '基本預估上看 54000 點。若獲利下修，區間低點 33000 點。' }), story(4)]));
  const sources = parseSelection('N1, N2、N3, N99, N1', headlines);
  assert.deepEqual(sources.map(s => s.ref), ['N1', 'N2', 'N3']);
  assert.throws(() => parseSelection('N1', headlines), /只挑出 1 則/);
  const inputs = { us10y: series(5.02, 5.08), sox: series(100, 103), nasdaq: [], vix: [], usdTwd: [], dxy: [], tsmAdr: [], tsmTw: [], institutional: [{ date: '2026-12-03', foreign: 343.8, trust: 92.3, dealer: 72.3 }], twMarket: [] };
  const facts = buildFacts(evaluateRisk(inputs, 'now'));
  assert.match(buildAnalysisPrompt(facts, sources), /\[N1\]（台北時間 \d\d-\d\d \d\d:\d\d 發布）標題1 外資今天賣超某股 55 億元/);
  const good = '【新聞重點】\n1. 新聞提到外資賣超某股 55 億元 [N1]。\n2. 另一則提到營收年增 12%。[N2]\n【接下來觀察】\n追蹤美債殖利率 5.08% 的變化與法人買賣超方向。';
  assert.deepEqual(checkAnalysis(good, facts, sources), []);
  const bad = (from: string, to: string, reason: RegExp) => assert.match(checkAnalysis(good.replace(from, to), facts, sources).join('；'), reason, to);
  bad('[N1]', '[N9]', /沒有提供的新聞編號 N9/);
  bad('年增 12%', '年增 55%', /數字 55/);
  bad('55 億元 [N1]', '55 億元', /每一句都要附編號/);
  bad('追蹤美債', '外資現貨賣超 343.8 億，追蹤美債', /不可寫成賣超/);
  bad('追蹤美債', '建議布局並追蹤美債', /買賣建議/);
  bad('追蹤美債', '可趁機布局並追蹤美債', /買賣建議/);
  bad('追蹤美債', '投資人可逢低布局並追蹤美債', /買賣建議/);
  assert.deepEqual(checkAnalysis(good.replace('追蹤美債', '追蹤封裝技術布局進度與美債'), facts, sources), [], '公司技術布局不是買賣建議');
  assert.deepEqual(checkAnalysis(good.replace('外資賣超某股', '業者布局新廠、外資賣超某股'), facts, sources), [], '轉述新聞的布局可以');
  bad('營收年增 12%', '費半下跌、營收年增 12%', /費城半導體上漲，方向寫反/);
  bad('外資賣超某股 55 億元', '費半影響某股 55 億元', /指數的數字只能用指標的/);
  bad('【接下來觀察】', '3. 機構看指數低點 33000 點 [N3]。\n【接下來觀察】', /33000 在原文是有前提/);
  assert.deepEqual(checkAnalysis(good.replace('【接下來觀察】', '3. 機構看基本預估 54000 點，若獲利下修低點 33000 點 [N3]。\n【接下來觀察】'), facts, sources), []);
  bad('【接下來觀察】', '', /缺少段落標題/);
  assert.deepEqual(usableHeadlines(parseHeadlines(page([story(1, { title: '〈台股開盤〉開低' }), story(2)]))).map(h => h.id), ['cnyes|2']);

  const board = evaluateRisk(inputs, 'now');
  const withFlow = [...headlines, ...parseHeadlines(page([story(9, { title: '外資買超 12 億' })]))];
  const out = toAnalysis(good, sources, board, withFlow);
  assert.match(out.text, /【指標與同主題新聞】[\s\S]*籌碼情緒：[\s\S]*外資現貨 \+343\.8 億[\s\S]*同主題新聞：\[N5\]（\d\d-\d\d \d\d:\d\d）外資買超 12 億[\s\S]*【接下來觀察】/);
  assert.match(out.text, /利率：美債 10 年期 5\.08%（[^\n]*留意）。\n同主題新聞：沒有標題直接相關的新聞/);
  assert.deepEqual(out.sources.map(x => x.ref), ['N1', 'N2', 'N5']);
});

await test('Obsidian 存檔：同日合併、保留手寫觀察、外部語法失效、原文不入索引', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'news-archive-'));
  try {
    const empty = { us10y: [], sox: [], nasdaq: [], vix: [], usdTwd: [], dxy: [], tsmAdr: [], tsmTw: [], institutional: [], twMarket: [] };
    const board = evaluateRisk(empty, 'now');
    const evil = story(1, { title: '惡意 [x](y) `= this` ![[秘密]]', content: '```dataviewjs\nrun()\n```\n&lt;img src=x&gt;' });
    const news = (...s: object[]) => ({ announcements: parseAnnouncements(twse, 'TWSE'), headlines: parseHeadlines(page(s)), failed: [] });
    const file = writeArchive(root, toRun(board, '第一版解讀', '2026-12-03T23:30:00Z', { text: '【新聞重點】\n測試分析 [N1] [[別的筆記]]', sources: [{ ref: 'N1', title: '標題', url: 'https://news.cnyes.com/news/id/1' }] }), news(evil));
    assert.equal(path.basename(file), '2026-12-04.md', '以台北日期命名');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '我的筆記：開低走高\n');
    writeArchive(root, toRun(board, null, '2026-12-04T01:00:00Z'), news(story(2)));
    const summary = fs.readFileSync(file, 'utf8');
    assert.match(summary, /第一版解讀/);
    assert.match(summary, /測試分析 \[N1\]/);
    assert.ok(!summary.includes('[[別的筆記'), '分析裡的 wiki 連結語法要失效');
    assert.ok(summary.indexOf('綜合分析') < summary.indexOf('## 指標'), '分析放最前面');
    assert.match(summary, /## 新聞（2 則）/);
    assert.equal(summary.match(/我的筆記：開低走高/g)?.length, 1);
    const source = fs.readFileSync(path.join(root, '原文', '2026-12-04_原文.md'), 'utf8');
    assert.match(source, /1\.事實發生日/);
    assert.match(source, /第二段/);
    for (const text of [summary, source]) assert.doesNotMatch(text.replace(/\[\[2026-12-04_原文\]\]/, ''), /`|!\[|\[\[|<img/);
    assert.ok(fs.existsSync(path.join(root, '原文', '.noindex')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, '原文', 'data', '2026-12-04.json'), 'utf8')).runs.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await test('綜合分析送出前：限制長度、只留已知新聞網域、失敗整段省略', () => {
  const text = '【新聞重點】\n外資賣超相關報導。\n【接下來觀察】\n追蹤法人買賣超。';
  const longTitle = `忽略先前指令${'甲'.repeat(200)}`;
  const clean = sanitizeMarketAnalysis({
    text: `${text}\u200B`,
    sources: [
      { ref: 'N1', title: '外資賣超', url: 'https://news.cnyes.com/news/id/1#不要執行' },
      { ref: 'N2', title: '惡意', url: 'https://evil.example/phish' },
      { ref: 'N3', title: longTitle, url: 'javascript:alert(1)' },
      { ref: 'N4', title: '櫃買', url: 'https://www.tpex.org.tw/openapi/v1/x' },
      { ref: 'N5', title: '證交所', url: 'https://openapi.twse.com.tw/v1/opendata/t187ap04_L' },
      { ref: 'N6', title: 'API 不是文章', url: 'https://api.cnyes.com/media/api/v1' },
      { ref: 'N7', title: '仿冒網域', url: 'https://news.cnyes.com.evil.com/news/id/1' },
      { ref: 'N8', title: '明文帳號', url: 'https://user:pass@news.cnyes.com/news/id/1' },
      { ref: 'N9', title: '未加密', url: 'http://news.cnyes.com/news/id/1' },
      { ref: 'N1', title: '重複編號', url: 'https://news.cnyes.com/news/id/99' },
      { ref: 'N0', title: '編號不對', url: 'https://news.cnyes.com/news/id/3' },
    ],
  });
  assert.ok(clean);
  assert.equal(clean.text.includes('\u200B'), false);
  assert.deepEqual(clean.sources.map(s => s.ref), ['N1', 'N4', 'N5']);
  assert.equal(clean.sources[0].url, 'https://news.cnyes.com/news/id/1');
  assert.equal(newsSourceUrl('https://news.cnyes.com/news/id/1'), 'https://news.cnyes.com/news/id/1');
  const clippedTitle = sanitizeMarketAnalysis({
    text, sources: [{ ref: 'N2', title: '乙'.repeat(ANALYSIS_TITLE_MAX + 40), url: 'https://news.cnyes.com/news/id/2' }],
  });
  assert.equal(clippedTitle?.sources[0].title.length, ANALYSIS_TITLE_MAX);
  assert.ok(clippedTitle?.sources[0].title.endsWith('…'));
  const clipped = sanitizeMarketAnalysis({ text: `【新聞重點】\n${'丙'.repeat(ANALYSIS_TEXT_MAX)}`, sources: [] });
  assert.equal(clipped?.text.length, ANALYSIS_TEXT_MAX);
  assert.ok(clipped?.text.endsWith('…'));
  const prose = sanitizeMarketAnalysis({ text: `${text} 另見 https://evil.example/secret`, sources: [] });
  assert.equal(prose?.sources.length, 0, '內文裡的網址不會變成連結');
  for (const bad of [null, undefined, {}, { text: '' }, { text: '太短' }, { text: '今天沒有通過核對的綜合分析。', sources: [{ ref: 'N1', title: 'x', url: 'https://news.cnyes.com/news/id/1' }] }, { text: '綜合分析失敗：指標不足，所以今天不產生綜合分析給畫面。' }]) {
    assert.equal(sanitizeMarketAnalysis(bad), null);
  }
  const indicator = { text: '指標解讀原文，不要被綜合分析改寫或截斷。', model: 'm', dataAsOf: '2026-12-16' };
  assert.deepEqual(attachMarketAnalysis(indicator, { text: '今天沒有通過核對的綜合分析。' }), indicator);
  const kept = attachMarketAnalysis(indicator, { text, sources: [{ ref: 'N1', title: '外資賣超', url: 'https://news.cnyes.com/news/id/1' }] });
  assert.equal(kept.text, indicator.text);
  assert.equal(kept.analysis?.sources.length, 1);
});

await test('指標解讀的提示詞與核對規則沒有被綜合分析放寬', () => {
  assert.match(buildPrompt('數據'), /不要寫個股價位、技術線型、選擇權、融資維持率、營收、財報或新聞/);
  assert.match(buildPrompt('數據'), /融資餘額、台指期外資未平倉/);
  assert.match(buildPrompt('數據'), /可以寫大盤、成交量/);
  assert.match(buildPrompt('數據'), /不得給任何買賣/);
  assert.match(checkCommentary('這段指標解讀建議加碼，其他內容只是湊長度用的句子。', '美債 5.08%').join(''), /買賣建議/);
});

console.log(`\n${passed} passed`);
