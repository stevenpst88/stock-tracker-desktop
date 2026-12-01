// 執行：node --experimental-strip-types scripts/test-rules.mts （Node 22）
import assert from 'node:assert/strict';
import {
  checkRules, MAX_HOLDING_COUNT, MAX_SINGLE_WEIGHT, MAX_INDUSTRY_WEIGHT, MIN_CASH_WEIGHT, UNSET_INDUSTRY_LABEL,
} from '../shared/rules.ts';
import type { RulePosition } from '../shared/rules.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

function pos(code: string, value: number, extra: Partial<RulePosition> = {}): RulePosition {
  return {
    code, name: `測試股${code}`, market: 'TWSE', category: 'holding', industry: '測試產業A',
    shares: 1000, marketValue: value, costValue: value, ...extra,
  };
}

test('thresholds', () => {
  assert.equal(MAX_HOLDING_COUNT, 6);
  assert.equal(MAX_SINGLE_WEIGHT, 0.15);
  assert.equal(MAX_INDUSTRY_WEIGHT, 0.40);
  assert.equal(MIN_CASH_WEIGHT, 0.20);
});

test('all rules pass', () => {
  // 6 檔 × 13,000 = 78,000，現金 22,000 → 分母 100,000
  const inds = ['A', 'A', 'B', 'B', 'C', 'C'];
  const ps = inds.map((ind, i) => pos(`990${i + 1}`, 13_000, { industry: `產業${ind}` }));
  const r = checkRules(ps, 22_000);
  assert.equal(r.denominator, 100_000);
  assert.equal(r.countRule.actual, 6);
  assert.ok(r.countRule.ok);
  assert.ok(r.positionRules.every(x => x.ok));
  assert.ok(r.industryRules.every(x => x.ok));
  assert.ok(r.cashRule.ok);
  assert.ok(r.allOk);
});

test('over-limit single position', () => {
  const r = checkRules([pos('9901', 30_000, { industry: 'X' }), pos('9902', 10_000, { industry: 'Y' }), pos('9903', 10_000, { industry: 'Z' })], 50_000);
  const big = r.positionRules.find(x => x.codes?.[0] === '9901')!;
  assert.equal(big.actual, 0.3);
  assert.equal(big.ok, false);
  assert.equal(r.positionRules[0].codes?.[0], '9901', 'sorted by weight desc');
  assert.equal(r.allOk, false);
});

test('exactly at limit is ok', () => {
  const r = checkRules([pos('9901', 15_000, { industry: 'X' })], 85_000);
  assert.equal(r.positionRules[0].ok, true);
});

test('over-limit industry', () => {
  const ps = [pos('9901', 15_000), pos('9902', 15_000), pos('9903', 15_000), pos('9904', 10_000, { industry: '測試產業B' })];
  const r = checkRules(ps, 45_000);
  const a = r.industryRules.find(x => x.label === '測試產業A')!;
  assert.equal(a.actual, 0.45);
  assert.equal(a.ok, false);
  assert.deepEqual(a.codes, ['9901', '9902', '9903']);
  assert.ok(r.positionRules.every(x => x.ok));
});

test('low cash', () => {
  const ps = [1, 2, 3, 4, 5, 6].map(i => pos(`990${i}`, 15_000, { industry: `產業${i}` }));
  const r = checkRules(ps, 10_000);
  assert.equal(r.cashRule.actual, 0.1);
  assert.equal(r.cashRule.ok, false);
  assert.equal(r.cashRule.limit, 0.2);
});

test('7 holdings', () => {
  const ps = [1, 2, 3, 4, 5, 6, 7].map(i => pos(`990${i}`, 10_000, { industry: `產業${i}` }));
  const r = checkRules(ps, 100_000);
  assert.equal(r.countRule.actual, 7);
  assert.equal(r.countRule.ok, false);
  assert.equal(r.allOk, false);
});

test('scope: only category=holding with shares > 0', () => {
  const ps = [
    pos('9901', 10_000),
    pos('9902', 999_999, { category: 'core_etf', market: 'ETF' }),
    pos('9903', 999_999, { category: 'experiment' }),
    pos('9904', 999_999, { category: null }),
    pos('9905', 999_999, { shares: 0 }),
  ];
  const r = checkRules(ps, 90_000);
  assert.equal(r.countRule.actual, 1);
  assert.equal(r.denominator, 100_000);
  assert.deepEqual(r.unclassifiedHeld.map(x => x.code), ['9904']);
});

test('ETF in holding category is excluded', () => {
  const ps = [pos('9901', 10_000), pos('9909', 500_000, { market: 'ETF' })];
  const r = checkRules(ps, 90_000);
  assert.equal(r.countRule.actual, 1);
  assert.equal(r.denominator, 100_000);
  assert.equal(r.excluded.length, 1);
  assert.equal(r.excluded[0].code, '9909');
  assert.equal(r.excluded[0].reason, 'ETF 不計入');
  assert.ok(!r.positionRules.some(x => x.codes?.includes('9909')));
});

test('cost fallback when marketValue is null', () => {
  const r = checkRules([pos('9901', 0, { marketValue: null, costValue: 20_000 }), pos('9902', 10_000, { industry: 'B' })], 70_000);
  const p = r.positionRules.find(x => x.codes?.[0] === '9901')!;
  assert.equal(p.value, 20_000);
  assert.equal(p.usedCostFallback, true);
  assert.equal(p.actual, 0.2);
  assert.deepEqual(r.costFallbackCodes, ['9901']);
  const other = r.positionRules.find(x => x.codes?.[0] === '9902')!;
  assert.ok(!other.usedCostFallback);
  assert.equal(r.industryRules.find(x => x.label === '測試產業A')!.usedCostFallback, true);
});

test('missing industry grouped as 未填產業 and flagged', () => {
  const r = checkRules([pos('9901', 10_000, { industry: null }), pos('9902', 10_000, { industry: '  ' })], 80_000);
  assert.equal(r.industryRules.length, 1);
  assert.equal(r.industryRules[0].label, UNSET_INDUSTRY_LABEL);
  assert.equal(r.industryRules[0].flagged, true);
  assert.equal(r.missingIndustry.length, 2);
});

test('zero denominator is handled gracefully', () => {
  const r = checkRules([], 0);
  assert.equal(r.denominator, 0);
  assert.equal(r.denominatorZero, true);
  assert.equal(r.cashRule.actual, 0);
  assert.equal(r.cashRule.na, true);
  assert.equal(r.cashRule.ok, true);
  assert.ok(r.countRule.ok);
  assert.ok(r.allOk);
  // 有持股帳個股但市值與現金都是 0
  const r2 = checkRules([pos('9901', 0)], 0);
  assert.equal(r2.denominatorZero, true);
  for (const x of [...r2.positionRules, ...r2.industryRules, r2.cashRule]) {
    assert.ok(Number.isFinite(x.actual), 'no NaN/Infinity');
    assert.equal(x.na, true);
  }
});

test('invalid cash treated as 0', () => {
  const r = checkRules([pos('9901', 10_000)], Number.NaN);
  assert.equal(r.cash, 0);
  assert.equal(r.denominator, 10_000);
  assert.equal(r.cashRule.ok, false);
});

console.log(`\n${passed} tests passed`);
