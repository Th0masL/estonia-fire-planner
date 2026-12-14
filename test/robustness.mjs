import assert from 'node:assert/strict';
import { blankPerson, blankState, exampleState, encodeState, decodeState,
  readPlan, MAX_IMPORT_BYTES } from '../src/state.js';
import { simulate, retirementStep } from '../src/calc.js';
import { MAX_AMOUNT } from '../src/format.js';
import { withdrawInvestmentAccount } from '../src/investment-account-tax.js';

assert.throws(() => decodeState('A'.repeat(2 * MAX_IMPORT_BYTES)), /large/);
assert.throws(() => decodeState(btoa('"\xff"')));
assert.equal(readPlan({ persons: [{}], household: {} }), null);
for (const corrupt of [
  x => delete x.assumptions, x => delete x.persons[0].birthYear,
  x => x.persons[0].assets = {}, x => x.household.spending = {},
  x => x.household.property = { purchase: { price: 50000 } },
  x => x.persons[0].assets.cash = '1e308', x => x.persons[0].income.netMonthly = {},
  x => x.persons.push(blankPerson('Person2'), blankPerson('Person3')),
]) {
  const x = exampleState();
  corrupt(x);
  assert.equal(readPlan(x), null);
}
for (const age of [75, 75.01, 75.5, 76]) {
  const x = blankState();
  x.currentYear = 2026;
  Object.assign(x.persons[0], { birthYear: 1960, healthCoveredAfterFi: true, assets: { cash: 500000 } });
  x.household.spending.other = 1000;
  Object.assign(x.assumptions, { bufferYears: 0, planToAge: age, portfolioEnd: 'drawdown',
    spendingGrowth: 0, cashRealReturn: 0, pensionPolicy: 'ignore' });
  const clean = readPlan(x);
  const r = simulate(clean);
  assert.equal(clean.assumptions.planToAge, Math.ceil(age));
  assert.equal(r.schedule.length, Math.ceil(age) - 66);
  assert.equal(Math.round(r.fi.number), r.schedule.length * 12000);
}
assert.ok(readPlan(blankState()));
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-5, a + ' vs ' + b);
for (const basis of [0,.01,1,1e6,1e9]) {
  for (const delta of [-.01,0,.01]) {
    const wanted = Math.max(0, basis + delta);
    const r = withdrawInvestmentAccount({ balance: basis + 1, allowance: basis }, wanted, .22);
    near(r.net, wanted);
    near(r.tax, Math.max(0, delta) * 22 / 78);
  }
}
let seed = 593;
const random = () => (seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 2 ** 32;
for (let i=0; i<2000; i++) {
  const pair = [0,1].map(() => {
    const ia = random() * 1e6;
    return { ia, invested: ia + random() * 1e5, allowanceNominal: random() * 1e6,
      cash: random() * 1e4, taxPaid: 0, elapsed: 0, inflation: 0 };
  });
  const total = a => a.reduce((s,b) => s + b.cash + b.invested, 0);
  const available = pair.reduce((s,b) =>
    s + b.cash + b.invested - .22 * Math.max(0,b.ia - b.allowanceNominal), 0);
  const request = i % 2 ? random() * 2e6 : available;
  const r = retirementStep(pair, request, 1/12, 0, 0);
  const swapped = retirementStep([...pair].reverse(), request, 1/12, 0, 0);
  near(r.shortfall, Math.max(0, request - available));
  near(total(r.balances) + r.investmentTax + Math.min(request, available), total(pair));
  near(swapped.investmentTax, r.investmentTax);
  for (const k of ['cash','invested','ia','allowanceNominal'])
    near(swapped.balances[0][k], r.balances[1][k]);
}
const large = blankState();
large.persons[0].assets.cash = MAX_AMOUNT;
assert.ok(Number.isFinite(simulate(readPlan(decodeState(encodeState(large)))).schedule.at(-1).closing));
console.log('Plan validation, year boundaries, cent thresholds and 2,000 two-owner ledger checks passed');
