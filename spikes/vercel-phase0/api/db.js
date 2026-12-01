// GET /api/db — Turso latency + interactive write transaction (the FIFO sell pattern: read lots, then write in a loop).
// Uses only a throwaway table `spike_phase0`, dropped at the end.
import { createClient } from '@libsql/client';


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
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;
  if (!url || !authToken) {
    return res.status(200).json({ configured: false, note: 'Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel env vars.' });
  }
  const db = createClient({ url, authToken });
  // 只回報 token 的「形狀」（長度、段數、是否有空白/引號），絕不回傳內容。
  const tokenShape = {
    length: authToken.length,
    jwtParts: authToken.split('.').length,
    startsWithEy: authToken.startsWith('ey'),
    hasWhitespace: /\s/.test(authToken),
    hasQuote: /["']/.test(authToken),
    hasBearerPrefix: /^bearer\s/i.test(authToken),
    urlHost: (() => { try { return new URL(url).host; } catch { return 'invalid url'; } })(),
  };
  const out = { region: process.env.VERCEL_REGION ?? null, configured: true, tokenShape, steps: [] };
  const step = async (label, fn) => {
    const t0 = Date.now();
    try { const v = await fn(); out.steps.push({ label, ok: true, ms: Date.now() - t0, v }); }
    catch (e) { out.steps.push({ label, ok: false, ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 200) }); }
  };
  try {
    for (let i = 0; i < 5; i++) await step(`select 1 #${i}`, async () => (await db.execute('SELECT 1 AS x')).rows[0].x);
    await step('create table', () => db.execute('CREATE TABLE IF NOT EXISTS spike_phase0 (id INTEGER PRIMARY KEY AUTOINCREMENT, remaining INTEGER NOT NULL, created_at TEXT DEFAULT (datetime(\'now\')))'));
    await step('seed 3 lots (batch)', () => db.batch([
      'DELETE FROM spike_phase0',
      "INSERT INTO spike_phase0 (remaining) VALUES (1000)",
      "INSERT INTO spike_phase0 (remaining) VALUES (1000)",
      "INSERT OR REPLACE INTO spike_phase0 (id, remaining) VALUES (3, 1000)",
    ], 'write'));
    await step('interactive txn: consume 1500 shares FIFO', async () => {
      const tx = await db.transaction('write');
      try {
        let need = 1500;
        const lots = (await tx.execute('SELECT id, remaining FROM spike_phase0 WHERE remaining > 0 ORDER BY id')).rows;
        for (const lot of lots) {
          if (need <= 0) break;
          const take = Math.min(need, Number(lot.remaining));
          await tx.execute({ sql: 'UPDATE spike_phase0 SET remaining = remaining - ? WHERE id = ?', args: [take, lot.id] });
          need -= take;
        }
        await tx.commit();
        return (await db.execute('SELECT id, remaining FROM spike_phase0 ORDER BY id')).rows.map(r => `${r.id}:${r.remaining}`).join(' ');
      } catch (e) { await tx.rollback(); throw e; }
    });
    await step('drop table', () => db.execute('DROP TABLE spike_phase0'));
  } finally {
    db.close();
  }
  res.status(200).json(out);
}
