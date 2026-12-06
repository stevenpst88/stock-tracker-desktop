// 執行：node --experimental-strip-types --no-warnings scripts/test-chart-markers.mts （Node 22）
// 資產走勢圖 B/S/H 標記的純函式測試，全為假資料。
import assert from 'node:assert/strict';
import { buildMarks, loadMarkerPrefs, saveMarkerPrefs } from '../src/screens/Analysis/chartMarkers.ts';

let passed = 0;
const t = (name: string, fn: () => void) => { fn(); passed++; console.log(`  ok  ${name}`); };

const pts = [
  { fullDate: '2026-03-02', value: 100 },
  { fullDate: '2026-03-03', value: 130 },
  { fullDate: '2026-03-04', value: 120 },
  { fullDate: '2026-03-09', value: 110 }, // 3/5~3/8 無資料點
];

t('同日多筆買合併成一個標記，並記次數', () => {
  const m = buildMarks(pts, [
    { date: '2026-03-02', type: 'BUY' }, { date: '2026-03-02', type: 'BUY' },
  ]);
  assert.equal(m[0]?.buy, true);
  assert.equal(m[0]?.buyCount, 2);
  assert.equal(m[0]?.sell, false);
});

t('買賣同日兩者並存', () => {
  const m = buildMarks(pts, [{ date: '2026-03-04', type: 'BUY' }, { date: '2026-03-04', type: 'SELL' }]);
  assert.equal(m[2]?.buy, true);
  assert.equal(m[2]?.sell, true);
});

t('交易日不在圖上 → 對到之後第一個點', () => {
  const m = buildMarks(pts, [{ date: '2026-03-06', type: 'SELL' }]);
  assert.equal(m[3]?.sell, true);
});

t('圖外的交易與配息不標', () => {
  const m = buildMarks(pts, [
    { date: '2026-02-01', type: 'BUY' }, { date: '2026-04-01', type: 'SELL' }, { date: '2026-03-03', type: 'DIVIDEND' },
  ]);
  assert.ok(m.every(x => !x || (!x.buy && !x.sell)));
});

t('高點為市值最高的點，同值取最早', () => {
  const m = buildMarks([...pts, { fullDate: '2026-03-10', value: 130 }], []);
  assert.equal(m[1]?.high, true);
  assert.equal(m[4], null);
});

t('高點可與買進同點', () => {
  const m = buildMarks(pts, [{ date: '2026-03-03', type: 'BUY' }]);
  assert.equal(m[1]?.high, true);
  assert.equal(m[1]?.buy, true);
});

t('空資料、單點、全 0 不標高點', () => {
  assert.deepEqual(buildMarks([], []), []);
  assert.equal(buildMarks([pts[0]], [])[0], null);
  assert.ok(buildMarks([{ fullDate: '2026-03-02', value: 0 }, { fullDate: '2026-03-03', value: 0 }], []).every(x => x === null));
});

t('偏好：預設全開、壞資料回預設、可存取、storage 丟錯不炸', () => {
  const mem = new Map<string, string>();
  const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
  assert.deepEqual(loadMarkerPrefs(st), { B: true, S: true, H: true });
  saveMarkerPrefs({ B: true, S: false, H: true }, st);
  assert.deepEqual(loadMarkerPrefs(st), { B: true, S: false, H: true });
  mem.set('asset-chart-markers', '{oops');
  assert.deepEqual(loadMarkerPrefs(st), { B: true, S: true, H: true });
  const bad = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
  assert.deepEqual(loadMarkerPrefs(bad), { B: true, S: true, H: true });
  saveMarkerPrefs({ B: false, S: false, H: false }, bad);
});

console.log(`\n${passed} passed`);
