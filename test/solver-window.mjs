import assert from 'node:assert/strict';
import { blankState } from '../src/state.js';
import { simulate, firstFundedDate } from '../src/calc.js';

// A globally bisected passing endpoint would land at year 8, missing year 1.
const islands = (y) => (y >= 1 && y <= 2) || y >= 8;
assert.equal(firstFundedDate(islands, 10), 1);
assert.equal(firstFundedDate(islands, 7), 1);
assert.equal(firstFundedDate(() => true, 10), 0);
assert.equal(firstFundedDate(() => false, 10), Infinity);
assert.equal(firstFundedDate(() => true, 0), Infinity);
assert.equal(firstFundedDate((y) => y >= .1, .1), .1);
// Exact events recover windows too narrow for the quarterly grid. Sort/filter
// invalid, duplicate, and out-of-horizon dates without testing outside bounds.
const narrow = (y) => { assert.ok(y >= 0 && y <= 10); return y >= 1.1 && y <= 1.11; };
assert.equal(firstFundedDate(narrow, 10, [Infinity, 11, NaN, -1, 1.1, 1.1]), 1.1);
// Explicit limitation: an unmarked window between samples is not guaranteed.
assert.equal(firstFundedDate(narrow, 10), Infinity);

const plan = blankState();
plan.currentYear = 2026;
Object.assign(plan.persons[0], { name: 'Person1', birthYear: 1971,
  healthCoveredAfterFi: true, assets: { cash: 50000, pillar2: 400000 },
  income: { grossMonthly: 0, netMonthly: 500 }, fundPensionYears: 30 });
plan.household.spending.other = 1000;
Object.assign(plan.assumptions, { realReturn: 0, cashRealReturn: 0,
  pensionPolicy: 'ownPots', portfolioEnd: 'drawdown', planToAge: 80,
  bufferYears: 0, spendingGrowth: 0, potsCountedShare: 1 });
// The working path exhausts 50k cash after 50/6 years, before the 25-year
// horizon. The 2029 age of 65y4m plus seven 1.5-month increments
// gives access in 2032 + 2.5/12. Each working year saves 6k of
// retirement spending. Cover every month until the first payment.
const firstPayment = 400000 / 30 * 9.5 / 12;
const stop = ((6 + 2.5 / 12) * 12000 - 50000) / 6000;
let result = simulate(plan);
assert.ok(Math.abs(result.timeline.yearsToFi - stop) < 1e-6);
assert.ok(result.schedule.every((row) => row.shortfall <= 1e-6));
assert.ok(Math.abs(result.schedule.find(row => row.year === 2032).fromPots - firstPayment) < 1e-6);
// A fractional boundary: an extra 1,500 cash advances retirement by 0.25
// years because each working year costs 6k instead of retirement's 12k.
plan.persons[0].assets.cash = 51500;
assert.ok(Math.abs(simulate(plan).timeline.yearsToFi - (stop - .25)) < 1e-6);
plan.assumptions.bufferYears = 1;
assert.ok(Math.abs(simulate(plan).timeline.yearsToFi - (stop + .75)) < 1e-6);
plan.assumptions.bufferYears = 10;
assert.equal(simulate(plan).timeline.yearsToFi, Infinity); // Later is not always safer.
plan.assumptions.bufferYears = 0;
plan.assumptions.pensionPolicy = 'ignore';
assert.equal(simulate(plan).timeline.yearsToFi, Infinity);
console.log('Solver fallback: funded pension window, fractional date, buffer and zero benefits passed');
