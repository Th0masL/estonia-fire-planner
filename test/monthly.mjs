import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blankState } from '../src/state.js';
import { simulate, pillarProjection } from '../src/calc.js';

test('half a month adds half a pension deposit, with no interest yet', () => {
  const x = pillarProjection({ birthYear: 1956, currentYear: 2026,
    grossMonthly: 3000, workUntilAge: 70 + 1 / 24, realReturn: .06 });
  assert.ok(Math.abs(x.pot2 - 90) < .001);
});

function household() {
  const x = blankState();
  x.currentYear = 2026;
  Object.assign(x.persons[0], { birthYear: 1986, healthCoveredAfterFi: true,
    assets: { brokerage: 3000000, brokerageCostBasis: 3000000 } });
  x.household.spending.other = 2000;
  return x;
}

test('spending growth leaves real rental income unchanged', () => {
  const x = household();
  x.household.rentalIncomeNetMonthly = 1000;
  x.assumptions.spendingGrowth = .02;
  const r = simulate(x);
  assert.ok(Math.abs(r.schedule[20].need - (24000 * 1.02 ** 20 - 12000)) < .01);
  assert.ok(Math.abs(r.fi.number - (24000 / .015 - 12000 / .035)) < .01);
});

test('expenses without an end date have the same capital floor', () => {
  const x = household();
  x.household.spending.childCosts = 1000;
  const child = simulate(x);
  x.household.spending.childCosts = 0;
  x.household.spending.other = 3000;
  assert.equal(child.fi.number, simulate(x).fi.number);
});

test('a year of monthly saving equals twelve separately compounded deposits', () => {
  const x = household();
  x.persons[0].income.netMonthly = 3000;
  Object.assign(x.assumptions, { realReturn: .06, bufferYears: 1 });
  x.persons[0].assets = { investmentAccount: 3000000, investmentAccountContributions: 3000000 };
  const r = simulate(x);
  let balance = 3000000;
  for (let m = 0; m < 12; m++) balance = balance * 1.06 ** (1 / 12) + 1000;
  assert.ok(Math.abs(r.fi.atFiDate - balance) < .01);
});

function samePlan(a, b) {
  const close = (x, y) => assert.ok(Math.abs(x - y) < .0001, `${x} vs ${y}`);
  close(a.fi.number, b.fi.number);
  close(a.timeline.yearsToFi, b.timeline.yearsToFi);
  assert.equal(a.schedule.length, b.schedule.length);
  for (const [i, row] of a.schedule.entries())
    for (const key of ['need', 'fromPortfolio', 'investmentTax', 'closing'])
      close(row[key], b.schedule[i][key]);
}

test('two equal accounts with proportional allowances match one pooled account', () => {
  const x = household();
  Object.assign(x.assumptions, { realReturn: .03, portfolioEnd: 'drawdown', planToAge: 80 });
  const p = x.persons[0];
  p.assets = { investmentAccount: 1200000, investmentAccountContributions: 120000 };
  const single = simulate(x);
  assert.ok(single.schedule.some(row => row.investmentTax > 0));
  p.allocationShare = .5;
  p.assets = { investmentAccount: 600000, investmentAccountContributions: 60000 };
  x.persons.push({ ...structuredClone(p), name: 'Person2' });
  samePlan(single, simulate(x));
});

test('flat rent offsets equal spending when lifestyle growth is zero', () => {
  const x = household();
  x.assumptions.spendingGrowth = 0;
  const baseline = simulate(x);
  x.household.rentalIncomeNetMonthly = 500;
  x.household.spending.other += 500;
  samePlan(baseline, simulate(x));
});

test('an immediate cash lump sum matches the same starting cash after tax', () => {
  const x = household();
  Object.assign(x.assumptions, { portfolioEnd: 'drawdown', planToAge: 80,
    pensionPolicy: 'ownPots', pillarPayout: 'lumpSum', pensionLumpSumInvestedShare: 0 });
  Object.assign(x.persons[0], { birthYear: 1956, assets: { cash: 300000, pillar2: 100000 } });
  const lump = simulate(x);
  x.persons[0].assets = { cash: 390000 };
  samePlan({ ...lump, fi: { number: lump.fi.number + 90000 } }, simulate(x));
});

test('monthly pension units grow until redemption and stop after the term', () => {
  const x = household();
  Object.assign(x.persons[0], { birthYear: 1956, assets: { cash: 400000, pillar2: 120000 },
    fundPensionYears: 5 });
  Object.assign(x.assumptions, { realReturn: .06, pensionPolicy: 'ownPots',
    potsCountedShare: .5, portfolioEnd: 'drawdown', planToAge: 80 });
  const result = simulate(x);
  for (const [year, row] of result.schedule.entries()) {
    let payment = 0;
    for (let m = 0; m < 12 && year < 5; m++)
      payment += 1000 * 1.06 ** (year + m / 12);
    assert.ok(Math.abs(row.fromPots - payment) < .01);
  }
  assert.equal(result.schedule.length, 10);
});

test('full-trust replay keeps the savings from the uncounted half of the pension', () => {
  const x = household();
  Object.assign(x.persons[0], { birthYear: 1956, assets: { cash: 300000, pillar2: 120000 },
    fundPensionYears: 10 });
  Object.assign(x.assumptions, { cashRealReturn: 0, realReturn: 0, pensionPolicy: 'ownPots',
    potsCountedShare: .5, portfolioEnd: 'drawdown', planToAge: 80 });
  const result = simulate(x);
  assert.ok(Math.abs(result.schedule.at(-1).closing - 120000) < .01);
  assert.ok(Math.abs(result.fi.haircutBuffer - 180000) < .01);
  assert.ok(Math.abs(result.fi.pensionBalanceDifference - 60000) < .01);
});

test('only selected pension sources trigger a full-payment comparison', () => {
  const x = household();
  Object.assign(x.persons[0], { birthYear: 1956, assets: { cash: 300000 },
    yearsWorkedEstonia: 20, pillar1Units: 15 });
  Object.assign(x.assumptions, { cashRealReturn: 0, realReturn: 0, pensionPolicy: 'ownPots',
    potsCountedShare: 1, stateCountedShare: .5, portfolioEnd: 'drawdown', planToAge: 80 });
  const fundsOnly = simulate(x);
  assert.equal(fundsOnly.fi.haircutBuffer, null);
  assert.equal(fundsOnly.fi.pensionBalanceDifference, null);
  x.assumptions.pensionPolicy = 'all';
  const all = simulate(x);
  assert.ok(all.fi.pensionBalanceDifference > 0);
  assert.ok(Math.abs(all.fi.pensionBalanceDifference - all.schedule.reduce((sum, r) => sum + r.fromState, 0)) < .01);
});

test('April pension cannot cover January through March', () => {
  const x = household();
  Object.assign(x.persons[0], { birthYear: 1963, assets: { cash: 24000, pillar2: 500000 }, fundPensionYears: 25 });
  x.household.spending.other = 1000;
  Object.assign(x.assumptions, { pillarDrawAge: 'statePension', pensionPolicy: 'ownPots',
    portfolioEnd: 'drawdown', planToAge: 80, realReturn: 0 });
  assert.equal(simulate(x).timeline.yearsToFi, Infinity);
  x.persons[0].assets.cash = 27000;
  const r = simulate(x);
  assert.ok(Math.abs(r.fi.number - 27000) < .01);
  assert.ok(Math.abs(r.schedule[2].fromPortfolio - 3000) < .01);
});
