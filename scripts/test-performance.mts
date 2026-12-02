// 執行：node --experimental-strip-types --no-warnings scripts/test-performance.mts （Node 22）
// 績效指標的純計算：XIRR、總報酬、改買基準的對照；不連網路。
import assert from 'node:assert/strict';
import {
  xirr, summarizeFlows, simulateBenchmark, closeOnOrBefore, mergeFlowsByDate, daysBetween,
} from '../shared/performance.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}
const near = (a: number | null, b: number, eps = 1e-6) => {
  assert.ok(a != null && Math.abs(a - b) < eps, `expected ≈${b}, got ${a}`);
};

test('daysBetween 與 mergeFlowsByDate', () => {
  assert.equal(daysBetween('2025-01-01', '2026-01-01'), 365);
  assert.deepEqual(
    mergeFlowsByDate([{ date: '2026-02-01', amount: 5 }, { date: '2026-01-01', amount: -10 }, { date: '2026-02-01', amount: 1 }]),
    [{ date: '2026-01-01', amount: -10 }, { date: '2026-02-01', amount: 6 }],
  );
});

test('xirr：單筆 365 天 +10% = 10%', () => {
  near(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1100 }]), 0.1);
});

test('xirr：虧損為負、兩年 -19% ≈ 年化 -10%', () => {
  near(xirr([{ date: '2024-01-01', amount: -1000 }, { date: '2025-12-31', amount: 810 }]), -0.1, 1e-3);
});

test('xirr：多筆現金流（Excel XIRR 對照值）', () => {
  // Excel: =XIRR({-10000,2750,4250,3250,2750}, {2008-01-01,2008-03-01,2008-10-30,2009-02-15,2009-04-01}) = 0.373362535
  const r = xirr([
    { date: '2008-01-01', amount: -10000 },
    { date: '2008-03-01', amount: 2750 },
    { date: '2008-10-30', amount: 4250 },
    { date: '2009-02-15', amount: 3250 },
    { date: '2009-04-01', amount: 2750 },
  ]);
  near(r, 0.373362535, 1e-6);
});

test('xirr：配息讓年化變高', () => {
  const base = [{ date: '2025-01-01', amount: -1000 }];
  const without = xirr([...base, { date: '2026-01-01', amount: 1000 }]);
  const withDiv = xirr([...base, { date: '2025-07-01', amount: 30 }, { date: '2026-01-01', amount: 1000 }]);
  near(without, 0, 1e-6);
  assert.ok(withDiv! > 0.03);
});

test('xirr：算不出來回 null（全正、全負、少於 2 筆、期間 < 30 天）', () => {
  assert.equal(xirr([]), null);
  assert.equal(xirr([{ date: '2025-01-01', amount: -1000 }]), null);
  assert.equal(xirr([{ date: '2025-01-01', amount: 100 }, { date: '2026-01-01', amount: 100 }]), null);
  assert.equal(xirr([{ date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: -100 }]), null);
  assert.equal(xirr([{ date: '2026-01-01', amount: -1000 }, { date: '2026-01-20', amount: 1100 }]), null);
});

test('summarizeFlows：總報酬 = 淨現金流 + 期末市值；無買進回 null', () => {
  const s = summarizeFlows(
    [{ date: '2025-01-01', amount: -1000 }, { date: '2025-06-01', amount: 40 }, { date: '2025-09-01', amount: 500 }],
    700,
  );
  assert.equal(s.invested, 1000);
  assert.equal(s.totalReturn, 240);
  assert.equal(s.totalReturnPct, 0.24);
  assert.deepEqual(summarizeFlows([{ date: '2025-01-01', amount: 50 }], 100), { invested: 0, totalReturn: null, totalReturnPct: null });
});

test('closeOnOrBefore：往前補值；更早的日期用第一筆；空陣列 null', () => {
  const cs = [{ date: '2025-01-02', close: 10 }, { date: '2025-01-10', close: 12 }];
  assert.equal(closeOnOrBefore(cs, '2025-01-05'), 10);
  assert.equal(closeOnOrBefore(cs, '2025-01-10'), 12);
  assert.equal(closeOnOrBefore(cs, '2024-12-01'), 10);
  assert.equal(closeOnOrBefore(cs, '2026-01-01'), 12);
  assert.equal(closeOnOrBefore([], '2025-01-01'), null);
});

test('simulateBenchmark：一次買進持有到期末 = 基準本身漲幅', () => {
  const closes = [{ date: '2025-01-01', close: 100 }, { date: '2026-01-01', close: 120 }];
  const r = simulateBenchmark([{ date: '2025-01-01', amount: -1000 }], closes, '2026-01-01');
  near(r.returnPct, 0.2);
  near(r.xirr, 0.2, 1e-6);
});

test('simulateBenchmark：基準配息再投入會多出報酬', () => {
  const closes = [{ date: '2025-01-01', close: 100 }, { date: '2026-01-01', close: 100 }];
  const flat = simulateBenchmark([{ date: '2025-01-01', amount: -1000 }], closes, '2026-01-01');
  const withDiv = simulateBenchmark([{ date: '2025-01-01', amount: -1000 }], closes, '2026-01-01', [{ date: '2025-07-01', perShare: 5 }]);
  near(flat.returnPct, 0);
  assert.ok(withDiv.returnPct! > 0.04);
});

test('simulateBenchmark：賣出份數扣到 0 為止、現金照領', () => {
  const closes = [{ date: '2025-01-01', close: 100 }, { date: '2025-07-01', close: 100 }, { date: '2026-01-01', close: 100 }];
  // 買 1000（10 份），賣回 1500（只有 10 份可扣，多出的 500 當現金領回）
  const r = simulateBenchmark(
    [{ date: '2025-01-01', amount: -1000 }, { date: '2025-07-01', amount: 1500 }],
    closes, '2026-01-01',
  );
  near(r.returnPct, 0.5);
});

test('simulateBenchmark：沒有收盤資料回 null', () => {
  assert.deepEqual(simulateBenchmark([{ date: '2025-01-01', amount: -1000 }], [], '2026-01-01'), { xirr: null, returnPct: null });
});

console.log(`\n${passed} passed`);
