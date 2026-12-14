import assert from 'node:assert/strict';
import { pensionServicePerYear, pillar1Monthly, simulate } from '../src/calc.js';
import { exampleState } from '../src/state.js';
import { RATES } from '../src/rates.js';
import { actionPlan } from '../src/rules.js';

const minimum = RATES.minimumAnnualWageForPension;
for (const [gross, expected] of [[0, 0], [minimum / 2, 0.5], [minimum, 1], [minimum * 3, 1]]) {
  assert.equal(pensionServicePerYear(gross), expected);
}
assert.equal(pillar1Monthly({ grossAnnual: 0, futureYears: 40 }), 0);
assert.equal(pillar1Monthly({ grossAnnual: minimum / 2, futureYears: 29 }), 0);
assert.ok(pillar1Monthly({ grossAnnual: minimum / 2, futureYears: 30 }) > 0);

for (const gross of [0, minimum / 2, minimum, minimum * 3]) {
  const plan = exampleState();
  plan.assumptions.pensionPolicy = 'all';
  plan.assumptions.statePensionEarlyYears = 5;
  const p = plan.persons[0];
  p.income.grossMonthly = gross / 12;
  p.income.netMonthly = 4000; // A net override is cash flow, not contribution evidence.
  p.yearsWorkedEstonia = 0;
  p.pillar1Units = 0;
  p.nationalPensionEligible = false;
  p.healthCoveredAfterFi = true;
  const result = simulate(plan);
  const person = result.persons[0];
  const warnings = actionPlan(result, plan).filter((f) => f.id.startsWith('pension-contributions-unverified-'));
  assert.equal(warnings.length, gross < minimum ? 1 : 0);
  if (warnings.length) assert.ok(warnings[0].detail.includes('not inferred'));
  const elapsed = result.timeline.yearsToFi;
  assert.ok(Number.isFinite(elapsed) && elapsed > 0, 'scenario needs future working years');
  assert.ok(Math.abs(person.yearsWorkedAtFi - elapsed * Math.min(1, gross / minimum)) < 1e-8);
  assert.ok(Number.isFinite(person.yearsWorkedAtFi));
  assert.equal(person.estimatedServicePerYear, pensionServicePerYear(gross));
  if (gross === 0) {
    assert.equal(person.yearsWorkedAtFi, 0);
    assert.equal(person.statePensionGross, 0);
    assert.equal(person.statePensionEarlyYears, 0);
  }
  p.yearsWorkedEstonia = 10;
  const accrued = simulate(plan);
  assert.ok(Math.abs(accrued.persons[0].yearsWorkedAtFi -
    (10 + accrued.timeline.yearsToFi * Math.min(1, gross / minimum))) < 1e-8);
  p.yearsWorkedEstonia = null;
  const unknown = simulate(plan).persons[0];
  assert.equal(unknown.yearsWorkedAtFi, null);
  assert.equal(unknown.statePensionGross, 0);
}
// Previously the provisional date granted four early years, then the final
// date left only 34.85 years of service (less than the required 35).
const boundary = exampleState();
Object.assign(boundary.assumptions, {
  pensionPolicy: 'all', portfolioEnd: 'drawdown', statePensionEarlyYears: 5,
});
Object.assign(boundary.persons[0], {
  yearsWorkedEstonia: 12.5, pillar1Units: 20, healthCoveredAfterFi: false,
});
// Unconfirmed healthcare now delays FI, so the formerly invalid four-year
// choice may become valid. Assert the entitlement, not the old exact date.
const boundaryPerson = simulate(boundary).persons[0];
assert.ok(boundaryPerson.yearsWorkedAtFi >= 15 + 5 * boundaryPerson.statePensionEarlyYears);

for (const mode of ['perpetual', 'drawdown']) {
  for (const count of [1, 2]) {
    for (const service of [0, 12.5, 19.99, 20, 24.99, 25, 29.99, 30, 34.99, 35, 39.99, 40]) {
      const plan = structuredClone(boundary);
      plan.assumptions.portfolioEnd = mode;
      plan.persons[0].yearsWorkedEstonia = service;
      if (count === 2) {
        const second = structuredClone(plan.persons[0]);
        second.name = 'Person2';
        second.birthYear -= 5;
        second.income.grossMonthly = minimum / 24;
        plan.persons.push(second);
      }
      const result = simulate(plan);
      for (const p of result.persons) {
        if (!p.statePensionEarlyYears) continue;
        const years = Math.max(0, Math.min(result.timeline.yearsToFi,
          p.statePensionYear - (plan.currentYear || RATES.year)));
        const available = p.yearsWorkedSoFar + years * p.estimatedServicePerYear;
        assert.ok(available >= 15 + 5 * p.statePensionEarlyYears,
          `${mode}, ${count} people, ${service} accrued: final early pension must be eligible`);
        assert.equal(p.statePensionYear, p.statePensionStandardYear - p.statePensionEarlyYears);
      }
    }
  }
}

// A hidden early claim must not advance deferred fund payments.
{
  const x = exampleState();
  x.currentYear = 2026;
  x.household.spending = { other: 1000 };
  const p = x.persons[0];
  Object.assign(p, { name: 'Person1', birthYear: 1966, yearsWorkedEstonia: 40, pillar1Units: 30,
    fundPensionYears: 20, healthCoveredAfterFi: true, assets: { cash: 400000, pillar2: 120000 } });
  p.income.grossMonthly = 0;
  Object.assign(x.assumptions, { realReturn: 0, cashRealReturn: 0, spendingGrowth: 0,
    potsCountedShare: 1, stateCountedShare: 1, bufferYears: 0, planToAge: 75,
    portfolioEnd: 'drawdown', pillarDrawAge: 'statePension' });
  for (const policy of ['ownPots', 'ignore']) {
    x.assumptions.pensionPolicy = policy;
    x.assumptions.statePensionEarlyYears = 0;
    const standard = simulate(x);
    x.assumptions.statePensionEarlyYears = 5;
    const hidden = simulate(x);
    assert.equal(hidden.fi.statePensionEarlyRequested, 0);
    assert.equal(hidden.fi.number, standard.fi.number);
    assert.deepEqual(hidden.schedule, standard.schedule);
    assert.equal(hidden.persons[0].pillar2DrawYear, hidden.persons[0].statePensionStandardYear);
    if (policy === 'ownPots') assert.equal(Math.round(hidden.fi.number), 123500);
  }

  x.assumptions.pensionPolicy = 'all';
  p.birthYear = 1968;
  p.income.grossMonthly = 3500;
  const early = simulate(x).persons[0];
  x.assumptions.statePensionEarlyYears = 0;
  const standard = simulate(x).persons[0];
  assert.equal(early.statePensionEarlyYears, 5);
  assert.ok(early.statePensionIncome < standard.statePensionIncome);
  assert.equal(early.statePensionIfWorkedOn, standard.statePensionIfWorkedOn);
  assert.equal(Math.round(early.statePensionIfWorkedOn / 12), 796);

  x.assumptions.statePensionEarlyYears = 5;
  x.persons.push({ ...structuredClone(p), name: 'Person2', yearsWorkedEstonia: 15 });
  for (const [service, allowed] of [[15, 0], [25, 2], [null, 0], [40, 5]]) {
    x.persons[1].yearsWorkedEstonia = service;
    const r = simulate(x);
    assert.deepEqual(r.persons.map(person => person.statePensionEarlyYears), [5, allowed]);
    assert.equal(r.fi.statePensionEarlyAllowed, allowed);
    const warnings = actionPlan(r, x).filter(f => f.id.startsWith('early-pension-service'));
    assert.deepEqual(warnings.map(f => f.id), allowed === 5 ? [] : ['early-pension-service-1']);
    if (warnings.length) assert.match(warnings[0].title, /^Person2:/);
  }
  for (const person of x.persons) person.yearsWorkedEstonia = 15;
  assert.equal(actionPlan(simulate(x), x).filter(f => f.id.startsWith('early-pension-service')).length, 2);
}
console.log('Pension service, policy switching, standard-age comparison and individual eligibility checks passed');
