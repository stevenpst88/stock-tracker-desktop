// GET /api/yahoo?n=10 — repeat the same calls the desktop app makes and report success rate / latency.
import YahooFinanceClass from 'yahoo-finance2';

const yf = new YahooFinanceClass({ suppressNotices: ['yahooSurvey'] });
const QUOTE_TICKERS = ['2330.TW', '2317.TW', '0050.TW', '6488.TWO', '^TWII', 'TWD=X'];

async function timed(label, fn) {
  const t0 = Date.now();
  try {
    const v = await fn();
    return { label, ok: true, ms: Date.now() - t0, sample: v };
  } catch (e) {
    return { label, ok: false, ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 200) };
  }
}


// 只接受受 Vercel Authentication 保護的部署網址（VERCEL_URL）；公開的 production 別名一律拒絕。
function denyPublicAlias(req, res) {
  if (process.env.VERCEL_URL && req.headers.host !== process.env.VERCEL_URL) {
    res.status(403).json({ error: 'use the protected deployment URL' });
    return true;
  }
  return false;
}

export default async function handler(req, res) {
  if (denyPublicAlias(req, res)) return;
  const n = Math.min(Number(req.query.n ?? 10) || 10, 30);
  const runs = [];
  for (let i = 0; i < n; i++) {
    runs.push(await timed(`quote#${i}`, async () => {
      const r = await yf.quote(QUOTE_TICKERS);
      return r.map(q => `${q.symbol}=${q.regularMarketPrice}`).join(' ');
    }));
  }
  runs.push(await timed('chart 2330.TW 3mo', async () => {
    const r = await yf.chart('2330.TW', { period1: new Date(Date.now() - 90 * 864e5), interval: '1d' });
    return `${r.quotes.length} bars, last close ${r.quotes.at(-1)?.close}`;
  }));
  runs.push(await timed('quoteSummary 2330.TW', async () => {
    const r = await yf.quoteSummary('2330.TW', { modules: ['summaryDetail'] });
    return `dividendYield=${r.summaryDetail?.dividendYield}`;
  }));
  const quotes = runs.filter(r => r.label.startsWith('quote#'));
  const okMs = quotes.filter(r => r.ok).map(r => r.ms).sort((a, b) => a - b);
  res.status(200).json({
    region: process.env.VERCEL_REGION ?? null,
    summary: {
      quoteOk: `${okMs.length}/${quotes.length}`,
      quoteMsMedian: okMs[Math.floor(okMs.length / 2)] ?? null,
      quoteMsMax: okMs.at(-1) ?? null,
    },
    runs,
  });
}
