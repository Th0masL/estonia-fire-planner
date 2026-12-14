// Two independent nominal accounts with separate tax bases. Construct the
// expected pension by redeeming units and repricing those left each month.
import assert from 'node:assert/strict';
import { blankState, blankPerson } from '../src/state.js';
import { simulate } from '../src/calc.js';

for (let i = 0; i < 36; i++) {
  const x = blankState();
  x.currentYear = 2026;
  x.persons.push(blankPerson('Person2'));
  x.household.spending.other = 3000;
  Object.assign(x.assumptions, { realReturn: (i % 5) / 100, inflation: (i % 4) / 100,
    portfolioEnd: 'drawdown', planToAge: 75, bufferYears: 1, pensionPolicy: 'ownPots',
    potsCountedShare: [0, .5, 1][i % 3], spendingGrowth: 0 });
  if (i % 3) Object.assign(x.household, { fixedSavingFor: i % 2, fixedSavingMonthly: 700 });
  const accounts = x.persons.map((p, j) => {
    const value = j ? 130000 : 240000, basis = j ? 12000 : 160000;
    const pot = j ? 24000 : 60000, term = j ? 3 : 5;
    Object.assign(p, { birthYear: 1956, healthCoveredAfterFi: true, allocationShare: j ? .25 : .75,
      fundPensionYears: term, assets: { investmentAccount: value, investmentAccountContributions: basis,
        pillar2: pot } });
    p.income.netMonthly = j ? 0 : 5000;
    const deposit = i % 3 ? (j === i % 2 ? 700 : 1300) : (j ? 500 : 1500);
    return { value, basis, pot, left: term * 12, deposit };
  });
  const actual = simulate(x);
  assert.equal(actual.schedule.length, 4);
  const a = x.assumptions;
  let prices = 1, tax = 0, pension = 0;
  const near = (v, w) => assert.ok(Math.abs(v-w) < .001, `case ${i} — ${v} vs ${w}`);
  for (let m = 0; m < 60; m++) {
    if (m >= 12) {
      let gap = 3000 * prices;
      for (const b of accounts) if (b.left) {
        const redeemed = b.pot / b.left--;
        b.pot -= redeemed;
        gap -= redeemed * a.potsCountedShare;
        pension += redeemed * a.potsCountedShare / prices;
      }
      const net = accounts.map(b => b.value - .22 * Math.max(0, b.value - b.basis));
      accounts.forEach((b,j) => {
        const request = gap * net[j] / (net[0] + net[1]);
        const free = Math.min(request, b.basis);
        const gross = free + (request - free) / .78;
        tax += (gross - request) / prices;
        b.basis -= free;
        b.value -= gross;
      });
    }
    const factor = ((1 + a.inflation) * (1 + a.realReturn)) ** (1/12);
    prices *= (1 + a.inflation) ** (1/12);
    for (const b of accounts) {
      b.pot *= factor;
      b.value *= factor;
      if (m < 12) {
        b.value += b.deposit * prices;
        b.basis += b.deposit * prices;
      }
    }
    if (m >= 12 && m % 12 === 11) {
      const row = actual.schedule[Math.floor(m/12) - 1];
      near(row.investmentTax, tax);
      near(row.fromPots, pension);
      accounts.forEach((b,j) => {
        near(row.accounts[j].investmentAccount, b.value / prices);
        near(row.accounts[j].allowanceNominal, b.basis);
      });
      tax = pension = 0;
    }
  }
}
console.log('36 independent two-owner savings, tax and pension schedules passed');
