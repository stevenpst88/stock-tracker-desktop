// 券商「證券未實現」CSV 解析：支援「逐批明細」（有成交日期、委託書號）與「彙總」兩種。
// 純函式、不依賴任何環境，網頁與桌面共用（解析在前端做，只把整理好的列傳給後端）。

/** 逐批明細的一列（一筆尚未賣出的買入） */
export interface BrokerLot {
  name: string;
  shares: number;
  /** 成交價（每股，不含手續費） */
  price: number;
  /** 付出成本（含買進手續費的總額） */
  cost: number;
  /** YYYY-MM-DD */
  date: string;
  orderNo: string;
}

/** 彙總的一列（每檔一列，沒有日期） */
export interface BrokerSummaryRow {
  name: string;
  shares: number;
  cost: number;
  value: number;
}

export type BrokerCsv =
  | { kind: 'lots'; rows: BrokerLot[]; skipped: string[] }
  | { kind: 'summary'; rows: BrokerSummaryRow[]; skipped: string[] };

/** 切成列與欄；支援雙引號包住的逗號與跳脫的雙引號 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c.trim() !== '')) rows.push(row);
  return rows;
}

function num(s: string | undefined): number {
  const n = Number(String(s ?? '').replace(/[,%\s"]/g, ''));
  return Number.isFinite(n) ? n : NaN;
}

function ymd(s: string | undefined): string | null {
  const m = /(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(String(s ?? ''));
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}

/**
 * 解析券商 CSV 文字。依標題判斷格式：有「成交日期」＋「委託書號」＝逐批明細；
 * 有「股票名稱」＋「付出成本」＋「現值」但沒有成交日期＝彙總。看不懂會丟出明確錯誤。
 * 合計列（「總預估損益」等）與非現股（融資、當沖…）不會進入 rows，而是記在 skipped。
 */
export function parseBrokerCsv(text: string): BrokerCsv {
  const all = parseCsvRows(text);
  const headerIdx = all.findIndex(r => r.some(c => c.trim() === '股票名稱') && r.some(c => c.trim() === '股數'));
  if (headerIdx < 0) throw new Error('看不出這是券商的未實現損益 CSV（找不到「股票名稱」「股數」欄位）');
  const header = all[headerIdx].map(c => c.trim());
  const col = (name: string) => header.indexOf(name);
  const need = (...names: string[]) => {
    const missing = names.filter(n => col(n) < 0);
    if (missing.length) throw new Error(`CSV 缺少欄位：${missing.join('、')}`);
  };
  const body = all.slice(headerIdx + 1).filter(r => (r[0] ?? '').trim() !== '' && !(r[0] ?? '').trim().startsWith('總'));
  const skipped: string[] = [];
  const typeCol = col('交易別');
  const isSpot = (r: string[]) => typeCol < 0 || /現股|零股|整股/.test(r[typeCol] ?? '') || (r[typeCol] ?? '').trim() === '';

  if (col('成交日期') >= 0) {
    need('股票名稱', '股數', '成交價', '付出成本', '成交日期');
    const rows: BrokerLot[] = [];
    for (const r of body) {
      const name = r[col('股票名稱')].trim();
      if (!isSpot(r)) { skipped.push(`${name}：交易別「${r[typeCol]}」不是現股，已略過`); continue; }
      const lot: BrokerLot = {
        name,
        shares: num(r[col('股數')]),
        price: num(r[col('成交價')]),
        cost: num(r[col('付出成本')]),
        date: ymd(r[col('成交日期')]) ?? '',
        orderNo: col('委託書號') >= 0 ? (r[col('委託書號')] ?? '').trim() : '',
      };
      if (!lot.date || !(lot.shares > 0) || !(lot.price > 0) || !(lot.cost > 0)) {
        skipped.push(`${name}：這一列的股數、成交價、成本或日期無法解析，已略過`);
        continue;
      }
      rows.push(lot);
    }
    if (rows.length === 0) throw new Error('逐批明細裡沒有可用的資料列');
    return { kind: 'lots', rows, skipped };
  }

  need('股票名稱', '股數', '付出成本', '現值');
  const rows: BrokerSummaryRow[] = [];
  for (const r of body) {
    const name = r[col('股票名稱')].trim();
    if (!isSpot(r)) { skipped.push(`${name}：交易別「${r[typeCol]}」不是現股，已略過`); continue; }
    const row: BrokerSummaryRow = { name, shares: num(r[col('股數')]), cost: num(r[col('付出成本')]), value: num(r[col('現值')]) };
    if (!(row.shares > 0) || !(row.cost > 0)) { skipped.push(`${name}：這一列無法解析，已略過`); continue; }
    rows.push(row);
  }
  if (rows.length === 0) throw new Error('彙總裡沒有可用的資料列');
  return { kind: 'summary', rows, skipped };
}
