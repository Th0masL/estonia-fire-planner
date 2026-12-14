import assert from 'node:assert/strict';
import { blankState, blankPerson, readPlan, sanitise } from '../src/state.js';
import { simulate } from '../src/calc.js';
import { actionPlan } from '../src/rules.js';

const x = blankState();
x.currentYear = 2026;
x.persons.push(blankPerson('Person2'));
for (const p of x.persons) Object.assign(p, { birthYear: 1960, healthCoveredAfterFi: true });
const first = x.persons[0];
Object.assign(first, { name: 'Person1', assets: { cash: 400000, pillar3: 120000 },
  pillar3FirstContributionYear: 2005, pillar3PayoutYears: '20' });
x.household.spending.other = 1000;
Object.assign(x.assumptions, { realReturn: 0, cashRealReturn: 0, spendingGrowth: 0,
  potsCountedShare: 1, bufferYears: 0, planToAge: 75, portfolioEnd: 'drawdown', pensionPolicy: 'ownPots' });

function check(annual, target, warnings) {
  const plan = readPlan(structuredClone(x));
  const r = simulate(plan);
  assert.equal(r.schedule[0].fromPots, annual);
  assert.equal(Math.round(r.fi.number), target);
  assert.deepEqual(actionPlan(r, plan).map(f => f.id).filter(k => k.startsWith('pension-terms-')), warnings);
}
check(6000, 54000, []);
x.assumptions.planToAge = 95;
check(6000, 228000, []); // Nine more years of spending once the pot runs out.
x.assumptions.planToAge = 75;
x.persons[1].fundPensionYears = 60; // No balance, so this cannot delay the handover.
const summary = simulate(readPlan(structuredClone(x))).fi;
assert.equal(summary.pillarIncomeEndsYear, 2046);
assert.equal(summary.pillarIncomeEndsAge, 86);
first.assets.pillar2 = 120000;
check(6000, 54000, ['pension-terms-Person1']);
first.pillar3PayoutYears = null;
check(0, 108000, ['pension-terms-Person1']);
assert.equal(simulate(readPlan(structuredClone(x))).fi.pillarIncomeEndsYear, null);
first.fundPensionYears = 40;
check(6000, 54000, []);
for (const key of ['fundPensionYears', 'pillar3PayoutYears']) {
  for (const bad of [0, -1, 61, 20.5, 'invalid', false, true, {}, [20], NaN]) {
    const copy = structuredClone(x);
    copy.persons[0][key] = bad;
    assert.equal(readPlan(copy), null);
    assert.equal(sanitise(copy), null);
  }
}
// Unknown records must never be converted into evidence of eligibility.
for (const key of ['pillar1Units', 'yearsWorkedEstonia', 'yearsWorkedEuEea', 'pillar3FirstContributionYear']) {
  const year = key === 'pillar3FirstContributionYear';
  for (const bad of ['unknown', '', false, true, {}, [20], -1, 9999, ...(year ? [199, 2020.5] : [])]) {
    const copy = structuredClone(x);
    copy.persons[1][key] = bad;
    assert.equal(readPlan(copy), null, key);
    assert.equal(sanitise(copy), null, key);
  }
  for (const value of year ? [null, '2020'] : [null, 0, '12.5']) {
    const copy = structuredClone(x);
    copy.persons[1][key] = value;
    assert.equal(readPlan(copy).persons[1][key],
      value == null && key !== 'yearsWorkedEuEea' ? null : Number(value));
  }
}
console.log('Independent pension payments, duration validation and portfolio handover passed');
