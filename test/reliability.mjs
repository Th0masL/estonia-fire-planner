import assert from 'node:assert/strict';
import { blankState, blankPerson, sanitise } from '../src/state.js';
import { simulate, pensionStressFactor } from '../src/calc.js';
import { actionPlan } from '../src/rules.js';

function plan() {
  const x = blankState();
  x.currentYear = 2026;
  Object.assign(x.persons[0], { birthYear: 1954, healthCoveredAfterFi: true });
  Object.assign(x.assumptions, { realReturn: 0, cashRealReturn: 0, inflation: 0,
    spendingGrowth: 0, portfolioEnd: 'drawdown', planToAge: 75, bufferYears: .75,
    pensionPolicy: 'ignore', emergencyFundMonths: 0, transactionCostRate: 0 });
  x.household.spending.other = 1000;
  x.persons[0].income.netMonthly = 1000;
  return x;
}
const findings = x => actionPlan(simulate(x), x).map(f => f.id);
{
  const x = plan();
  x.persons.push(blankPerson('Person2'));
  x.persons[1].income.netMonthly = 1200;
  for (const id of ['health-insurance-gap', 'partner-could-work'])
    assert.ok(!findings(x).includes(id));
  assert.equal(simulate(x).persons[1].estimatedServicePerYear, 0);
  x.persons[1].income.netMonthly = 0;
  assert.ok(findings(x).includes('partner-could-work'));
}
{
  const x = plan();
  x.household.property = { purchase: { price: 100000, deposit: 100000,
    monthsAway: 12, rate: .04, termYears: 20 } };
  x.persons[0].assets.cash = 2500;
  x.persons[0].pauseAfterMonths = 2;
  x.persons[0].pauseMonths = 4;
  assert.equal(simulate(x).house.firstGapMonth, 5);
  assert.ok(!findings(x).includes('no-life-cover'));
  assert.ok(findings(x).includes('house-funding-shortfall'));
  x.persons[0].assets.cash = 10000;
  assert.equal(simulate(x).house.firstGapMonth, null);
  assert.equal(simulate(x).house.fundingShortfall, 94000);
  x.household.property.purchase.deposit = 30000;
  assert.ok(findings(x).includes('no-life-cover'));
}
{
  const x = plan();
  x.persons[0].assets.cash = 50000;
  x.assumptions.bufferYears = 3;
  const r = simulate(sanitise(x));
  assert.equal(r.fi.yearsSolved, 0);
  assert.equal(r.timeline.yearsToFi, Infinity);
}
// Independent month-by-month ledger. Nine months working with no surplus,
// then exactly 27 withdrawals. No taxes, fees, pensions or inflation.
for (const capital of [27001, 28000, 29000, 30000, 32000, 35000, 40000]) {
  const x = plan();
  x.assumptions.bufferYears = 0;
  x.household.property = { purchase: { price: 10000, deposit: 10000, monthsAway: 9,
    termYears: 20, rate: 0 } };
  x.persons[0].assets.cash = 10000;
  x.persons[0].assets.investmentAccount = capital;
  x.persons[0].assets.investmentAccountContributions = 100000;
  const s = simulate(x).fi.resilience;
  const survives = path => {
    let money = capital;
    for (let month = 0; month < 27; month++)
      money = (money - 1000) * (path[Math.floor(month / 12)] ?? 1) ** (1 / 12);
    return money >= 0;
  };
  assert.equal(s.horizonYears, 2);
  assert.deepEqual(s.historicalWindows, []);
  const path = [.8722 / 1.175, 1.196 / 1.043];
  assert.equal(s.historicalOpening, survives(path));
  assert.equal(s.reversedOpening, survives(path.reverse()));
  assert.equal(s.bearYears, [1,2].filter(n => survives(Array(n).fill(.9))).length);
  assert.equal(s.bearAll, survives([.9,.9,.9]));
}
// Retirement and both return changes fall halfway through a calendar month.
// Price each half month independently, with a single withdrawal at its start.
for (const capital of [36000, 38000, 40000, 42000, 44000]) {
  const x = plan();
  x.assumptions.bufferYears = 4.5 / 12;
  Object.assign(x.persons[0].assets, { brokerage: capital / 2, brokerageCostBasis: capital / 2,
    investmentAccount: capital / 2, investmentAccountContributions: capital });
  x.persons[0].brokerageReturn = 0;
  let money = capital;
  for (let half = 0; half < 63; half++) {
    if (half === 0) money -= 500;
    if (half % 2) money -= 1000;
    money *= (half < 24 ? .8722 / 1.175 : half < 48 ? 1.196 / 1.043 : 1) ** (1 / 24);
  }
  const r = simulate(x);
  assert.equal(r.timeline.yearsToFi, .375);
  assert.equal(r.fi.resilience.historicalOpening, money >= 0);
}
assert.ok(Math.abs(pensionStressFactor(2026.75, 2028.25, 0,
  { path: [-.2,.21], crash: 0 }) - .8 * 1.1) < 1e-9);
console.log('Employment, purchase funding, buffered dates and anniversary stress checks passed');
