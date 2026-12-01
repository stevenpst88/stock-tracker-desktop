// GET /api/twse — hit the same TWSE / TPEx endpoints the radar uses (second-version feature) and report reachability.
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; StockTracker/1.0)' };

function ymd(d) { return d.toISOString().slice(0, 10).replace(/-/g, ''); }
function roc(d) { const s = d.toISOString().slice(0, 10).split('-'); return `${Number(s[0]) - 1911}/${s[1]}/${s[2]}`; }
function lastWeekday() {
  const d = new Date(Date.now() + 8 * 3600e3 - 864e5); // Taiwan "yesterday"
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}

async function probe(label, url) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
    const text = await r.text();
    let rows = null, stat = null;
    try {
      const j = JSON.parse(text);
      stat = j.stat ?? j.stat_code ?? null;
      rows = j.data?.length ?? j.tables?.[0]?.data?.length ?? j.aaData?.length ?? null;
    } catch { /* not JSON (blocked / html) */ }
    return { label, http: r.status, ms: Date.now() - t0, stat, rows, head: rows == null ? text.slice(0, 120) : undefined };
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
  const d = lastWeekday();
  const results = [];
  results.push(await probe('TWSE T86', `https://www.twse.com.tw/rwd/zh/fund/T86?response=json&date=${ymd(d)}&selectType=ALL`));
  results.push(await probe('TWSE MI_MARGN', `https://www.twse.com.tw/exchangeReport/MI_MARGN?response=json&date=${ymd(d)}&selectType=ALL`));
  results.push(await probe('TPEx dailyTrade', `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&id=&response=json&date=${roc(d)}`));
  results.push(await probe('TPEx margin', `https://www.tpex.org.tw/www/zh-tw/margin/balance?response=json&date=${roc(d)}`));
  res.status(200).json({ region: process.env.VERCEL_REGION ?? null, date: ymd(d), results });
}
