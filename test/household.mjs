import assert from 'node:assert/strict';
import { blankState, blankPerson, sanitise, encodeState, decodeState } from '../src/state.js';
import { simulate, mortgage, historicalReturns } from '../src/calc.js';

const near = (a,b) => assert.ok(Math.abs(a-b) < .001, `${a} vs ${b}`);
function plan() {
  const x = blankState();
  x.currentYear = 2026;
  Object.assign(x.assumptions, { realReturn: 0, brokerageRealReturn: 0, cashRealReturn: 0,
    inflation: 0, transactionCostRate: 0, emergencyFundMonths: 6, portfolioEnd: 'drawdown',
    planToAge: 80, pensionPolicy: 'ignore' });
  x.persons[0].income.netMonthly = 3000;
  x.persons[0].assets.cash = 112000;
  Object.assign(x.household.spending, { other: 2500, childCosts: 600, childCostsEndYear: 2026 });
  return x;
}
{
  const x = plan();
  const r = simulate(x);
  near(r.savings.surplusNow, 6000);
  near(r.savings.surplusAfterMove, 6000);
  near(r.savings.monthlyByOwner[0], 500);
  x.household.spending.childCostsEndYear = 2027;
  x.household.property = { purchase: { monthsAway: 24, price: 100000, deposit: 100000,
    termYears: 10, rate: 0, runningCostsMonthly: 0 } };
  const moved = simulate(x);
  near(moved.savings.surplusNow, -1200);
  near(moved.savings.surplusAfterMove, 6000);
  near(moved.house.fundsAtCompletion, 116800);
  near(moved.house.emergencyFund, 15000);
  assert.ok(moved.house.feasible);
  x.household.property.purchase.monthsAway = 12;
  near(simulate(x).house.emergencyFund, 15000);
  x.household.property.purchase.monthsAway = 11;
  near(simulate(x).house.emergencyFund, 18600);
}
function funded() {
  const x = plan();
  const p = x.persons[0];
  Object.assign(p, { birthYear: 1960, healthCoveredAfterFi: true, yearsWorkedEstonia: 20,
    pillar1Units: 20, pillar3FirstContributionYear: 2020 });
  p.assets.cash = 1000000;
  Object.assign(x.assumptions, { bufferYears: 2, planToAge: 80 });
  return x;
}
{
  const x = funded();
  const p = x.persons[0];
  Object.assign(p, { pauseAfterMonths: 6, pauseMonths: 12, pillar3Annual: 1200 });
  p.income.grossMonthly = 4000;
  const r = simulate(x);
  near(r.timeline.yearsToFi, 2);
  near(r.persons[0].yearsWorkedAtFi, 21);
  near(r.persons[0].pillar2AtDraw, 2880);
  near(r.persons[0].pillar3AtDraw, 1200);
  near(r.fi.atFiDate, 1000000 + 36000 - 60000 - r.savings.pillar3NetCost);
  p.pauseAfterMonths = 0;
  near(simulate(x).income.householdNetIncome, 0);
  x.assumptions.bufferYears = .5;
  near(simulate(x).persons[0].pillar2AtDraw, 0);
}
{
  const x = funded();
  x.persons.push(blankPerson('Person2'));
  const p = x.persons[1];
  Object.assign(p, { birthYear: 1960, healthCoveredAfterFi: true, accountReturn: .06,
    managementFee: .01, monthlyFee: 5 });
  x.household.fixedSavingFor = 1;
  x.household.fixedSavingMonthly = 400;
  const r = simulate(sanitise(decodeState(encodeState(x))));
  near(r.savings.monthlyByOwner[1], 400);
  let balance = 0;
  for (let i = 0; i < 24; i++) balance = balance * (1.06 * .99) ** (1/12) + 400;
  near(r.persons[1].portfolioAtFi, balance);
  near(r.schedule[0].accounts[1].investmentAccount, balance * 1.06 * .99);
  near(r.schedule[0].accounts[1].allowanceNominal, 400 * 24);
  near(r.timeline.wealth.at(-1).perPerson[1], balance);
  const before = r.fi.atFiDate;
  x.household.property = { purchase: { price: 100000, deposit: 100000, monthsAway: 0,
    equityShare: .35, termYears: 10, rate: 0, runningCostsMonthly: 0 } };
  const bought = simulate(x);
  near(bought.fi.atFiDate, before - 100000);
  near(bought.timeline.wealth[0].perPerson[1], 65000);
  near(bought.timeline.wealth[0].perPerson[0], 935000);
  x.household.property = null;
  p.monthlyFee = 600;
  near(simulate(x).persons[1].portfolioAtFi, 0);
  assert.equal(simulate(x).savings.firstSavingGap.month, 0);
  p.monthlyFee = 5;
  x.persons[0].pauseAfterMonths = 5;
  x.persons[0].pauseMonths = 2;
  assert.equal(simulate(x).savings.firstSavingGap.month, 5);
}
{
  const buy = { price: 120000, deposit: 0, rate: 0, termYears: 10,
    resetMonths: 18, resetRate: .06, monthsAway: 0, runningCostsMonthly: 0 };
  const m = mortgage(buy);
  const next = 102000 / Array.from({ length: 102 }, (_,i) => 1.005 ** -(i+1)).reduce((a,b) => a+b);
  near(m.resetMonthly, next);
  let balance = 120000;
  for (let k = 1; k <= 120; k++) {
    balance = k <= 18 ? balance - 1000 : balance * 1.005 - next;
    near(m.balanceAfter(k/12), balance);
  }
  near(m.totalInterest, 18000 + 102 * next - 120000);
  const x = funded();
  x.household.property = { purchase: buy };
  x.assumptions.bufferYears = 1;
  near(simulate(x).schedule[0].need, 36000 + 6 * next);
  x.assumptions.bufferYears = 2;
  near(simulate(x).fi.atFiDate, 1000000 + 2 * 6000 - 18000 - 6 * next);
  buy.resetRate = 0;
  near(mortgage(buy).resetMonthly, 1000);
  buy.resetMonths = 120;
  assert.equal(mortgage(buy).resetMonthly, null);
}
{
  const x = funded();
  x.persons[0].assets = { brokerage: 350000, brokerageCostBasis: 350000 };
  x.assumptions.bufferYears = 0;
  const r = simulate(x);
  const rates = [-4.11,30.02,6.33,31.07,-12.78,19.60].map((v,i) =>
    (100 + v) / (100 + [3.3,1.8,-.9,12,17.5,4.3][i]) - 1);
  rates.forEach((v,i) => near(historicalReturns[i],v));
  assert.equal(r.fi.resilience.historicalWindows.length, 5);
  for (const w of r.fi.resilience.historicalWindows) {
    let money = r.fi.atFiDate;
    for (const row of r.schedule) {
      const index = w.start + row.year - r.schedule[0].year;
      const rate = index <= w.end ? rates[index - 2018] : 0;
      for (let m = 0; m < 12; m++) money = (money - 2500) * (1 + rate) ** (1/12);
    }
    assert.equal(w.holds, money >= -.001);
  }
}

// Twelve monthly deposits of €1,500 can accumulate to 17999.999999999996.
{
  const x = plan();
  Object.assign(x.assumptions, { emergencyFundMonths: 0, planToAge: 75, bufferYears: 0 });
  Object.assign(x.persons[0], { birthYear: 1990, healthCoveredAfterFi: true });
  x.persons[0].assets.cash = 0;
  x.persons[0].income.netMonthly = 2500;
  x.household.spending = { other: 1000 };
  x.household.property = { purchase: { price: 100000, deposit: 18000, monthsAway: 12, termYears: 30, rate: .04 } };
  for (const gap of [0, .01, -.01]) {
    x.household.property.purchase.deposit = 18000 + gap;
    const r = simulate(x);
    near(r.house.fundsAtCompletion, 18000);
    assert.equal(r.house.feasible, gap <= 0);
    assert.equal(Number.isFinite(r.timeline.yearsToFi), gap <= 0);
    if (gap > 0) near(r.house.fundingShortfall, gap);
    else assert.equal(r.house.fundingShortfall, 0);
  }
  const buy = x.household.property.purchase;
  Object.assign(buy, { deposit: 15000, monthsAway: 0 });
  x.persons[0].assets.cash = 50000;
  x.persons[0].income.netMonthly = 2 * mortgage(buy).stressedMonthly;
  const exact = simulate(x);
  assert.ok(exact.house.withinLtvLimit && exact.house.withinDstiLimit);
  x.persons[0].income.netMonthly -= .01;
  assert.equal(simulate(x).house.withinDstiLimit, false);
  buy.deposit -= .01;
  assert.equal(simulate(x).house.withinLtvLimit, false);
}
console.log('Dated spending, reserves and exact purchase and mortgage boundaries passed');
