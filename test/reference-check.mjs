import assert from 'node:assert/strict';
import { accumulationStep, retirementStep, simulate } from '../src/calc.js';
import { blankState } from '../src/state.js';
import { reference } from './reference.mjs';

let seed = 17031, failedPlans = 0;
const random = max => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(seed / 2 ** 32 * max);
};
for (let i = 0; i < 10000; i++) {
  const full = i < 60;
  const x = { account: full ? 350000 : random(180000), basis: random(110000),
    cash: random(30000), reserve: random(15000), work: full ? 0 : random(37),
    months: full ? 36 : 1 + random(96), rate: (random(17) - 6) / 100,
    inflation: random(9) / 100, cashRate: (random(6) - 3) / 100,
    saving: random(3000) - 500, expense: 400 + random(2600) };
  const expected = reference(x);
  const check = (v, target, key, m) => {
    if (Math.abs(v - target) < .00001) return;
    assert.fail(`case ${i} month ${m} ${key}: ${v} vs ${target} ${JSON.stringify(x)}`);
  };
  if (full) {
    const plan = blankState();
    plan.currentYear = 2026;
    Object.assign(plan.persons[0], { birthYear: 1954, healthCoveredAfterFi: true,
      assets: { cash: x.cash, investmentAccount: x.account, investmentAccountContributions: x.basis } });
    plan.household.spending.other = x.expense;
    Object.assign(plan.assumptions, { realReturn: x.rate, inflation: x.inflation,
      cashRealReturn: x.cashRate, retirementCashReserve: x.reserve,
      portfolioEnd: 'drawdown', planToAge: 75, pensionPolicy: 'ignore' });
    const result = simulate(plan);
    assert.equal(result.timeline.yearsToFi, 0);
    assert.equal(result.schedule.length, 3);
    let taxes = 0;
    for (const [j, row] of result.schedule.entries()) {
      const m = 12 * j + 11, e = expected[m];
      taxes += row.investmentTax;
      check(row.cash, e.cash, 'cash', m);
      check(row.investmentAccount, e.account, 'account', m);
      check(row.contributionAllowanceNominal, e.basis, 'basis', m);
      check(taxes, e.tax, 'tax', m);
    }
    continue;
  }
  let balances = [{ cash: x.cash, invested: x.account, ia: x.account,
    allowanceNominal: x.basis, elapsed: 0, inflation: x.inflation, taxPaid: 0 }];
  for (const [m, e] of expected.entries()) {
    let gap;
    if (m < x.work) {
      balances = accumulationStep(balances, x.saving * 12, 1 / 12, x.cashRate, x.rate, [1]);
      gap = balances.shortfall;
    } else {
      const step = retirementStep(balances, x.expense, 1 / 12, x.cashRate, x.rate, x.reserve);
      balances = step.balances;
      gap = step.shortfall;
    }
    const b = balances[0];
    check(gap, e.missing, 'unfunded', m);
    check(b.cash, e.cash, 'cash', m);
    check(b.invested, e.account, 'investments', m);
    check(b.ia, e.account, 'account', m);
    check(b.allowanceNominal, e.basis, 'basis', m);
    check(b.taxPaid, e.tax, 'tax', m);
    if (gap > .000001) failedPlans++;
  }
}
assert.ok(failedPlans > 0 && failedPlans < 9940);
console.log(`10,000 independent comparisons including 60 full schedules and ${failedPlans} funding gaps passed`);
