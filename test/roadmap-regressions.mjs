import assert from 'node:assert/strict';
import { blankState, sanitise } from '../src/state.js';
import { simulate, pensionAges, pillarProjection, openingReturns, pensionStressFactor } from '../src/calc.js';

const plan = blankState();
plan.currentYear = 2026;
const person = plan.persons[0];
Object.assign(person, { birthYear: 1991, healthCoveredAfterFi: true, fundPensionYears: 25,
  assets: { brokerage: 270000, brokerageCostBasis: 270000 },
  income: { grossMonthly: 0, netMonthly: 2000 } });
plan.household.spending.other = 1000;
const run = () => simulate(sanitise(structuredClone(plan)));
const base = run();
assert.ok(base.timeline.yearsToFi > 2.7 && base.timeline.yearsToFi < 2.8);
for (const policy of ['ownPots', 'all']) {
  plan.assumptions.pensionPolicy = policy;
  const r = run();
  assert.equal(r.fi.number, base.fi.number);
  assert.equal(r.timeline.yearsToFi, base.timeline.yearsToFi);
  assert.ok(r.schedule.every(row => !row.fromState && !row.fromPots));
}
person.assets = { cash: 1000000, pillar2: 100000, pillar3: 100000 };
Object.assign(person, { birthYear: 1980, pillar3FirstContributionYear: 2019,
  fundPensionYears: 20, pillar3PayoutYears: 25 });
plan.assumptions.realReturn = 0;
const funds = run();
assert.equal(funds.persons[0].pensionIncome, 4000);
assert.equal(funds.schedule.find(row => row.year === 2035).fromPots, 4000);
assert.equal(funds.schedule.find(row => row.year === 2050).fromPots, 9000);
assert.equal(funds.schedule.find(row => row.year === 2060).fromPots, 5000);
assert.equal(funds.schedule.find(row => row.year === 2065).fromPots, 0);
person.birthYear = 1957;
assert.equal(run().schedule[0].fromPots, 9000);
assert.equal(run().persons[0].tax.unemploymentInsurance, 0);
assert.equal(pensionAges(1964).statePensionAge, 65 + 4/12);
assert.equal(pillarProjection({ birthYear: 1976, currentYear: 2026, workUntilAge: 67,
  grossMonthly: 2000, realReturn: 0 }).pot2, 17 * 1440);

plan.household.property = { purchase: { price: 200000, deposit: 20000,
  termYears: 25, rate: .04, monthsAway: 0 } };
const noDebt = run();
assert.equal(noDebt.house.ltv, .9);
Object.assign(plan.household.property.purchase, { otherDebtMonthly: 500, otherDebtMonths: 18 });
const debt = run();
assert.equal(noDebt.savings.surplusAfterMove - debt.savings.surplusAfterMove, 6000);
for (const [i, amount] of [6000, 3000, 0].entries())
  assert.ok(Math.abs(debt.schedule[i].need - noDebt.schedule[i].need - amount) < .01);

const path = { path: openingReturns, crash: 0 };
assert.ok(Math.abs(pensionStressFactor(2026, 2028, .05, path) -
  .8722 * 1.196 / (1.175 * 1.043 * 1.05 ** 2)) < 1e-10);
// With three beginning-of-year withdrawals, the second withdrawal
// sells more units after a loss. Check the two paths by hand.
const stress = blankState();
stress.currentYear = 2026;
stress.household.spending.other = 1000;
Object.assign(stress.persons[0], { birthYear: 1953, healthCoveredAfterFi: true,
  assets: { brokerage: 39000, brokerageCostBasis: 39000 } });
Object.assign(stress.assumptions, { planToAge: 76, portfolioEnd: 'drawdown', brokerageRealReturn: 0 });
const result = simulate(stress).fi.resilience;
const remaining = (a, b) => ((39000 - 12000) * a - 12000) * b - 12000;
assert.ok(remaining(.8722 / 1.175, 1.196 / 1.043) < 0);
assert.ok(remaining(1.196 / 1.043, .8722 / 1.175) > 0);
assert.equal(result.historicalOpening, false);
assert.equal(result.reversedOpening, true);
console.log('Pension eligibility, staggered payments, debt and historical returns passed');
