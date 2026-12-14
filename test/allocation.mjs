import assert from 'node:assert/strict';
import { blankState, blankPerson, sanitise, encodeState, decodeState } from '../src/state.js';
import { simulate } from '../src/calc.js';

const x = blankState();
x.currentYear = 2026;
x.persons.push(blankPerson('Person2'));
for (const p of x.persons) Object.assign(p, { birthYear: 1960, healthCoveredAfterFi: true, allocationShare: .5 });
x.persons[0].income.netMonthly = 5000;
x.persons[0].assets.cash = 600000;
x.persons[0].investmentDestination = 'brokerage';
x.household.spending.other = 2500;
Object.assign(x.assumptions, { realReturn: 0, cashRealReturn: 0, brokerageRealReturn: 0,
  inflation: 0, portfolioEnd: 'drawdown', planToAge: 75, bufferYears: 2 });
const near = (a, b) => assert.ok(Math.abs(a - b) < .001, `${a} vs ${b}`);
const split = (r, a, b) => {
  near(r.savings.monthlyByOwner[0], a);
  near(r.savings.monthlyByOwner[1], b);
};
const original = simulate(x);
split(original, 1250, 1250);
Object.assign(x.household, { fixedSavingFor: 1, fixedSavingMonthly: 500 });
const saved = sanitise(decodeState(encodeState(x)));
const result = simulate(saved);
split(result, 2000, 500);
near(result.income.householdNetIncome, 60000);
near(result.timeline.yearsToFi, 2);
near(result.fi.atFiDate, original.fi.atFiDate);
near(result.fi.ownershipAtFi[0].portfolio, 648000);
near(result.fi.ownershipAtFi[1].portfolio, 12000);
near(result.schedule[0].accounts[1].allowanceNominal, 12000);
near(result.schedule[0].accounts[0].ordinaryInvestments, 48000);
near(result.persons[1].grossAnnual, 0);

// The partner receives the same amount after a loan is paid off.
// Different account returns must apply to the correct owner's deposits.
const loan = structuredClone(x);
loan.household.property = { purchase: { price: 108000, deposit: 0, rate: 0,
  termYears: 9, monthsAway: 0, runningCostsMonthly: 0 } };
Object.assign(loan.assumptions, { bufferYears: 10, realReturn: .06,
  planToAge: 80, transactionCostRate: 0, emergencyFundMonths: 0 });
const paid = simulate(loan);
near(paid.timeline.yearsToFi, 10);
split(paid, 1000, 500);
near(paid.fi.ownershipAtFi[0].portfolio, 600000 + 108 * 1000 + 12 * 2000);
let account = 0;
for (let month = 0; month < 120; month++) account = account * 1.06 ** (1 / 12) + 500;
near(paid.fi.ownershipAtFi[1].portfolio, account);

// A dated cost leaves only 300 in year one. The second year restores the
// target. No missed deposits are carried forward and no cash is raided.
Object.assign(x.household.spending, { childCosts: 2200, childCostsEndYear: 2027 });
x.assumptions.bufferYears = 1.5;
const changed = simulate(x);
split(changed, 0, 300);
near(changed.fi.ownershipAtFi[0].portfolio, 612000);
near(changed.fi.ownershipAtFi[1].portfolio, 6600);
x.household.fixedSavingFor = 0;
split(simulate(x), 300, 0);
x.household.fixedSavingMonthly = 0;
split(simulate(x), 0, 300);
x.household.fixedSavingMonthly = 500;
x.household.spending.childCosts = 2700;
const deficit = simulate(x);
split(deficit, 0, 0);
near(deficit.fi.ownershipAtFi[0].portfolio, 600000 - 2400 + 3000);
near(deficit.fi.ownershipAtFi[1].portfolio, 12000);

x.household.fixedSavingMonthly = -10;
assert.equal(sanitise(structuredClone(x)).household.fixedSavingMonthly, 0);
x.household.fixedSavingFor = 2;
assert.equal(sanitise(structuredClone(x)).household.fixedSavingFor, undefined);
x.household.fixedSavingFor = 0;
x.persons.pop();
assert.equal(sanitise(x).household.fixedSavingFor, undefined);
assert.equal(x.household.fixedSavingMonthly, undefined);
console.log('Fixed monthly allocations, account ownership, budget changes and persistence passed');
