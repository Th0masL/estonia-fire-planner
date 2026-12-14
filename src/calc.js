// Estonian FIRE Simulator - calculation engine.
//
// Pure functions only: no DOM, no storage, no side effects. Everything the site
// displays is derived here, so the numbers in the guide and the numbers in the
// calculator can never drift apart.
//
// Model: a household of one or two people. All income is pooled and all spending
// is shared, so there is one household FI target and one timeline. Income and
// wrappers are still tracked per person because almost every Estonian allowance
// is per person, and the household surplus is split between people by a
// configurable share - that share decides who *owns* the resulting portfolio,
// not who needs what. What would happen on separation is out of scope.

import { RATES, DEFAULTS, validFundYears } from './rates.js';
import { withdrawRealInvestmentAccount, investmentAccountPriceLevel } from './investment-account-tax.js';

// Ignore arithmetic noise in euro comparisons, well below a one-cent gap.
export const MONEY_EPSILON = 1e-6;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// Monthly deposits at period end, with any final fractional month paid at stop.
const annuityFactor = (r, n) => {
  if (!r) return n;
  const months = Math.floor(n * 12);
  const fraction = n - months / 12;
  const monthly = Math.expm1(Math.log1p(r) / 12);
  return Math.expm1(Math.log1p(r) * months / 12) / (12 * monthly) *
    (1 + r) ** fraction + fraction;
};
const overlapYears = (from, to, activeFrom = -Infinity, activeTo = Infinity) =>
  Math.max(0, Math.min(to, activeTo) - Math.max(from, activeFrom));

// Chronological quarterly/event search: late feasibility need not imply global
// monotonicity. Narrow unsampled windows can still be missed. Local bisection
// retains a tested feasible upper bound, but does not prove a unique crossing.
export function firstFundedDate(ok, horizon, events = []) {
  if (!Number.isFinite(horizon) || horizon <= 0) return Infinity;
  if (ok(0)) return 0;
  const checkpoints = new Set([horizon, ...events]);
  for (let y = .25; y < horizon; y += .25) checkpoints.add(y);
  let lo = 0;
  for (const y of [...checkpoints].filter((y) => Number.isFinite(y) && y > 0 && y <= horizon)
    .sort((a, b) => a - b)) {
    if (!ok(y)) { lo = y; continue; }
    let hi = y;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) hi = mid; else lo = mid;
    }
    return hi;
  }
  return Infinity;
}

// Relative to the base projection, apply the retirement-opening crash and the
// same stressed return periods to pension units still exposed at valuationDate.
// MSCI World net EUR divided by Estonia's December-to-December HICP.
 // Sources and limitations in the risks guide.
export const openingReturns = [0.8722 / 1.175 - 1, 1.196 / 1.043 - 1];

// Calendar-year MSCI World net EUR divided by Estonia's December HICP
// growth factor. See docs/guide/risks.md for the source tables.
export const historicalReturns = [0.9589 / 1.033 - 1, 1.3002 / 1.018 - 1,
  1.0633 / .991 - 1, 1.3107 / 1.12 - 1, ...openingReturns];

export function pensionStressFactor(fiYear, valuationDate, normalReturn, stress = null) {
  if (!stress || valuationDate < fiYear) return 1;
  if (stress.path) {
    return stress.path.reduce((factor, rate, i) => {
      const start = fiYear + i;
      const years = overlapYears(fiYear, valuationDate, start, start + 1);
      return factor * ((1 + rate) / (1 + normalReturn)) ** years;
    }, 1 - stress.crash);
  }
  const duration = overlapYears(fiYear, valuationDate, fiYear,
    fiYear + stress.badYears);
  return (1 - stress.crash) * ((1 + stress.badReturn) / (1 + normalReturn)) ** duration;
}

export const portfolioTotal = (balances) => balances.reduce((s, b) => s + b.cash + b.invested, 0);
const bucketTotal = (balances, key) => balances.reduce((s, b) => s + b[key], 0);
const takeBucket = (balances, key, amount) => {
  const total = bucketTotal(balances, key);
  const taken = Math.min(Math.max(0, amount), Math.max(0, total));
  if (total > 0) for (const b of balances) b[key] -= taken * b[key] / total;
  return taken;
};
const priceAt = (b) => investmentAccountPriceLevel(b.inflation || 0, b.elapsed || 0);
const netInvestments = (b) => b.invested - Math.max(0,
  (b.ia || 0) - (b.allowanceNominal || 0) / priceAt(b)) * RATES.incomeTax;
const spendableTotal = (balances) => balances.reduce((s, b) => s + b.cash + netInvestments(b), 0);
const withdrawInvestments = (balances, amount, toCash = false) => {
  if (amount <= 0) return 0;
  const available = balances.map(netInvestments);
  const total = available.reduce((s, v) => s + v, 0);
  const net = Math.min(Math.max(0, amount), Math.max(0, total));
  if (total > 0) for (const [i, b] of balances.entries()) {
    const requested = net * available[i] / total;
    // Within each owner, use the already-tax-reserved brokerage/crypto bucket
    // first, then the contribution-first investment account. No shared allowance.
    const ordinary = Math.min(requested, Math.max(0, b.invested - (b.ia || 0)));
    if (!(requested - ordinary > 0)) { // nothing asked of the account: leave it untouched
      b.invested -= ordinary;
      if (toCash) b.cash += ordinary;
      continue;
    }
    const result = withdrawRealInvestmentAccount({ balanceReal: b.ia || 0,
      allowanceNominal: b.allowanceNominal || 0 }, Math.max(0, requested - ordinary),
      RATES.incomeTax, priceAt(b));
    b.invested -= ordinary + result.grossReal;
    if (b.ia !== undefined) {
      b.ia = result.account.balanceReal;
      b.allowanceNominal = result.account.allowanceNominal;
      b.taxPaid = (b.taxPaid || 0) + result.taxReal;
    }
    if (toCash) b.cash += ordinary + result.netReal;
  }
  return net;
};
const growBalances = (balances, duration, cashReturn, investmentReturn) => {
  for (const b of balances) {
    b.cash *= (1 + cashReturn) ** duration;
    const accountReturn = b.stressReturn ?? b.accountReturn ?? investmentReturn;
    const ia = (b.ia || 0) * (1 + accountReturn) ** duration;
    // Stress overrides affect both exposed buckets; ordinary base returns retain
    // their separate after-tax approximation.
    const ordinaryReturn = b.stressOrdinary ?? b.stressReturn ?? b.brokerageReturn ?? investmentReturn;
    b.invested = (b.invested - (b.ia || 0)) * (1 + ordinaryReturn) ** duration + ia;
    if (b.ia !== undefined) { b.ia = ia; b.elapsed += duration; }
  }
};
const depositInvestment = (b, value, contribution = value) => {
  b.invested += value;
  if (b.ia !== undefined && b.destination !== 'brokerage') {
    b.ia += value;
    b.allowanceNominal += contribution * priceAt(b);
  }
};
// Reserve replenishment is an external withdrawal and may itself incur tax.
const reserveCash = (balances, reserve) => {
  const missing = Math.max(0, reserve - bucketTotal(balances, 'cash'));
  const transfer = withdrawInvestments(balances, missing, true);
  return missing - transfer;
};
const spendPortfolio = (balances, amount, reserve = 0) => {
  const cash = Math.min(Math.max(0, amount), Math.max(0, bucketTotal(balances, 'cash') - reserve));
  takeBucket(balances, 'cash', cash);
  const invested = withdrawInvestments(balances, amount - cash);
  return { cash, invested, shortfall: Math.max(0, amount - cash - invested) };
};

/** One retirement period. Reserve is in real euros; negative cash returns
 * require replenishment from investments, never use of protected principal.
 * Investment-account exits reserve tax immediately; ordinary assets retain
 * their separately disclosed after-tax approximation.
 */
export function retirementStep(opening, withdrawal, duration, cashReturn, investmentReturn, reserve = 0, inPlace = false) {
  const balances = inPlace ? opening : opening.map((b) => ({ ...b }));
  const priorTax = opening.reduce((s, b) => s + (b.taxPaid || 0), 0);
  let shortfall = reserveCash(balances, reserve);
  const spent = spendPortfolio(balances, withdrawal, reserve);
  shortfall += spent.shortfall;
  const cashBeforeReturn = bucketTotal(balances, 'cash');
  const investedBeforeReturn = bucketTotal(balances, 'invested');
  growBalances(balances, duration, cashReturn, investmentReturn);
  const cashGrowth = bucketTotal(balances, 'cash') - cashBeforeReturn;
  const investmentGrowth = bucketTotal(balances, 'invested') - investedBeforeReturn;
  shortfall += reserveCash(balances, reserve);
  return { balances, shortfall, fromCash: spent.cash, fromInvestments: spent.invested,
    cashGrowth, investmentGrowth,
    investmentTax: balances.reduce((s, b) => s + (b.taxPaid || 0), 0) - priorTax };
}

// Salary, savings and deficits settle at month end, including partial months.
const investedSaving = (grossAnnual, monthlyFee = 0) => Math.max(0, grossAnnual - 12 * monthlyFee);
export function accumulationStep(opening, surplus, years, cashReturn, investmentReturn, shares) {
  const balances = opening.map((b) => ({ ...b }));
  let shortfall = opening.shortfall || 0;
  const start = opening[0]?.elapsed || 0;
  for (let t = start; t < start + years && shortfall <= MONEY_EPSILON;) {
    const end = Math.min(start + years, (Math.floor(t * 12 + 1e-8) + 1) / 12);
    const duration = end - t;
    growBalances(balances, duration, cashReturn, investmentReturn);
    if (surplus >= 0) {
      for (let i = 0; i < balances.length; i++)
        depositInvestment(balances[i], investedSaving(surplus * shares[i], balances[i].monthlyFee) * duration);
    } else {
      shortfall += spendPortfolio(balances, -surplus * duration).shortfall;
      if (shortfall > MONEY_EPSILON) shortfall += -surplus * (start + years - end);
    }
    t = end;
  }
  balances.shortfall = shortfall;
  if (shortfall > MONEY_EPSILON) balances.firstGapMonth = opening.firstGapMonth ??
    Math.max(1, Math.ceil(balances[0].elapsed * 12 - 1e-8));
  return balances;
}

// ---------------------------------------------------------------- income tax

/** Estonian take-home from a gross annual salary. */
export function netFromGross(grossAnnual, { pillar2Rate = 0.02, pensionAge = false } = {}) {
  const ui = pensionAge ? 0 : grossAnnual * RATES.unemploymentInsuranceEmployee;
  const p2 = grossAnnual * pillar2Rate;
  const exemption =
    12 * (pensionAge ? RATES.basicExemptionPensionAge : RATES.basicExemptionMonthly);
  const taxable = Math.max(0, grossAnnual - ui - p2 - exemption);
  const incomeTax = taxable * RATES.incomeTax;
  return {
    gross: grossAnnual, exemption,
    unemploymentInsurance: ui,
    pillar2Employee: p2,
    pillar2State: grossAnnual * RATES.pillar2.stateRate,
    taxable,
    incomeTax,
    net: grossAnnual - ui - p2 - incomeTax,
    effectiveRate: grossAnnual > 0 ? (ui + p2 + incomeTax) / grossAnnual : 0,
  };
}

/** Full Pillar III payment, deductible portion, and salary-only refund estimate. */
export function pillar3(grossAnnual, contributionAnnual = null, { pillar2Rate = 0.02, pensionAge = false } = {}) {
  const cap = Math.min(RATES.pillar3.maxAnnual, grossAnnual * RATES.pillar3.maxShareOfGross);
  const contribution = contributionAnnual === null ? cap : Math.max(0, contributionAnnual);
  const deductible = Math.min(contribution, cap);
  const incomeTaxPaid = netFromGross(grossAnnual, { pillar2Rate, pensionAge }).incomeTax;
  // The refund is a deduction against your own tax: no tax, no refund, and it
  // cannot be transferred to a spouse.
  const refund = Math.min(deductible * RATES.pillar3.refundRate, incomeTaxPaid);
  // What the refund would be if the allowance were used in full - that is the
  // number a rule needs in order to say what is being left unclaimed.
  const maxRefund = Math.min(cap * RATES.pillar3.refundRate, incomeTaxPaid);
  return {
    cap, contribution, deductible, refund, maxRefund,
    unclaimed: Math.max(0, maxRefund - refund),
    wasted: contribution * RATES.pillar3.refundRate - refund,
  };
}

// ------------------------------------------------------------------ pensions

/** Projected state pension age for a birth year, and when the pillars unlock. */
export function pensionAges(birthYear) {
  const { knownByBirthYear, knownByCalendarYear, driftMonthsPerYearEstimate, pillarUnlockOffsetYears } =
    RATES.pensionAge;
  const yearTurning65 = birthYear + 65;
  const known = Object.keys(knownByCalendarYear).map(Number).sort();
  const lastKnownYear = known[known.length - 1];
  let stateAge;
  let confirmed = false;
  // Only a projection past the table has a range; an older cohort absent from
  // it has an assumed age and no published bound to quote.
  let range = null;
  if (knownByBirthYear?.[birthYear] != null) {
    stateAge = knownByBirthYear[birthYear];
    confirmed = true;
  } else if (knownByCalendarYear[yearTurning65] != null) {
    stateAge = knownByCalendarYear[yearTurning65];
    confirmed = true;
  } else if (yearTurning65 > lastKnownYear) {
    stateAge = knownByCalendarYear[lastKnownYear];
    confirmed = false;
    stateAge += ((yearTurning65 - lastKnownYear) * driftMonthsPerYearEstimate) / 12;
    range = {
      min: knownByCalendarYear[lastKnownYear],
      max: knownByCalendarYear[lastKnownYear] +
        ((yearTurning65 - lastKnownYear) * RATES.pensionAge.maxDriftMonthsPerYear) / 12,
    };
  } else {
    // Only relevant to already-retired cohorts absent from the recent transition
    // table. Keep the date conservative and explicitly mark it unconfirmed.
    stateAge = 65;
  }
  return {
    statePensionAge: stateAge,
    pillarUnlockAge: stateAge + pillarUnlockOffsetYears,
    confirmed,
    estimateRange: range,
    note: confirmed ? null : range
      ? 'Scenario midpoint only; the official age has not been published. Use the displayed range.'
      : 'Assumed 65 for a cohort outside the transition table; check the official record.',
  };
}

/**
 * Monthly Pillar I entitlement for a career of `yearsWorked` at `grossAnnual`.
 *
 * The accrual is what makes this matter to a FIRE plan: stopping work stops the
 * coefficient accumulating, so retiring early cuts the state pension in direct
 * proportion to the years given up. Only the post-2021 ühendosa rule is
 * modelled - earlier years accrued on a slightly different basis, which moves
 * the answer by a few euros a month and cannot be reconstructed without a full
 * contribution history.
 */
/**
 * Income tax on a state pension. Pillar I *is* taxable, unlike a Pillar II
 * lifetime annuity, but pension age carries a larger basic exemption and there
 * is normally no other income left to use it against.
 */
export function statePensionNet(grossAnnual, { pensionAge = true } = {}) {
  const exemption = 12 * (pensionAge
    ? RATES.basicExemptionPensionAge : RATES.basicExemptionMonthly);
  const taxable = Math.max(0, grossAnnual - exemption);
  return { gross: grossAnnual, taxable, tax: taxable * RATES.incomeTax,
           net: grossAnnual - taxable * RATES.incomeTax };
}

/** Salary-based service estimate, not a reconstruction of social-tax records.
 * Assumes contributions on entered salary only; no employer minimum top-up,
 * state-paid contributions, or special qualifying periods are inferred.
 * Pillar II membership affects pension units, not qualifying service.
 */
export function pensionServicePerYear(grossAnnual) {
  return clamp(grossAnnual / RATES.minimumAnnualWageForPension, 0, 1);
}

/** Coefficient earned per year of work at a given wage, in or out of Pillar II. */
export function pillar1UnitsPerYear(grossAnnual, inPillar2 = true) {
  const p1 = RATES.pillar1;
  const averageAnnual = 12 * RATES.averageGrossWageMonthly;
  const wageRatio = averageAnnual > 0 ? grossAnnual / averageAnnual : 0;
  // Belonging to Pillar II costs 20% of the accrual, on both halves.
  const factor = inPillar2 ? p1.pillar2MemberFactor : 1;
  const minimumAnnual = RATES.minimumAnnualWageForPension;
  const solidarity = Math.min(p1.solidarityMax,
    minimumAnnual > 0 ? Math.max(0, grossAnnual) / minimumAnnual : 0) * factor;
  const insurance = wageRatio * factor;           // uncapped, then reduced
  return solidarity * p1.solidarityWeight + insurance * (1 - p1.solidarityWeight);
}

/**
 * Pillar I from coefficient units rather than from a career length.
 *
 * `unitsSoFar` is what has actually accrued — the figure Sotsiaalkindlustusamet
 * holds and shows in the self-service portal. It is the honest input: it already
 * accounts for years abroad, months out of work and a salary that changed, none
 * of which a "started working at age" guess can represent. Someone who moved to
 * Estonia mid-career is the case that guess gets badly wrong, and it gets it
 * wrong in the flattering direction.
 *
 * `serviceYears` is used only for the 15-year earned-pension threshold. This
 * standalone function returns zero below it; national-pension residence and
 * foreign-pension conditions must be established separately by the caller.
 */
export function pillar1Monthly({
  grossAnnual, unitsSoFar = 0, futureYears = 0, serviceYears = null, inPillar2 = true,
}) {
  const p1 = RATES.pillar1;
  const perYear = pillar1UnitsPerYear(grossAnnual, inPillar2);
  const future = Math.max(0, futureYears);
  const units = Math.max(0, unitsSoFar) + perYear * future;
  // Qualifying service and pension units are separate contribution measures.
  const service = serviceYears == null
    ? future * pensionServicePerYear(grossAnnual) : Math.max(0, serviceYears);
  if (service < p1.minServiceYears) return 0;
  return p1.baseMonthly + p1.yearRateMonthly * units;
}

/**
 * What the pension pillars turn a given salary into. Deliberately standalone:
 * it answers "is this job worth it for my pension?" without needing a whole
 * household plan.
 */
export function pillarProjection({
  birthYear, grossMonthly, pillar2Rate = 0.02, pillar3Annual = 0,
  workUntilAge = null, realReturn = 0.05, currentYear = RATES.year,
  startingPillar2 = 0, startingPillar3 = 0,
}) {
  const gross = (grossMonthly || 0) * 12;
  const ages = pensionAges(birthYear);
  const ageNow = currentYear - birthYear;
  const stopAge = workUntilAge ?? ages.pillarUnlockAge;
  const unlockAge = Math.max(ageNow, ages.pillarUnlockAge, stopAge);
  const yearsWorking = Math.max(0, stopAge - ageNow);
  const yearsToUnlock = Math.max(0, unlockAge - ageNow);
  const idleYears = yearsToUnlock - yearsWorking;

  const payroll = { pillar2Rate, pensionAge: ageNow > ages.statePensionAge };
  const tax = netFromGross(gross, payroll);
  const p3 = pillar3(gross, pillar3Annual, payroll);

  const ownAnnual = gross * pillar2Rate;
  const stateAnnual = gross * RATES.pillar2.stateRate;

  const af = annuityFactor(realReturn, yearsWorking);
  const idle = (1 + realReturn) ** idleYears;
  const grow = (v) => v * af * idle;

  const pot2 = startingPillar2 * (1 + realReturn) ** yearsToUnlock +
    grow(ownAnnual) + grow(stateAnnual);
  const pot3 = startingPillar3 * (1 + realReturn) ** yearsToUnlock +
    grow(p3.contribution);

  // A fund pension paced over the statistically recommended duration is taxed
  // at 0%. Remaining life expectancy at that age is roughly 20 years. This is a
  // scale illustration for the pension page only, labelled as such there; the
  // simulator requires the official duration and never uses this figure.
  const payoutYears = 20;
  const monthlyPension = (pot2 + pot3) / payoutYears / 12;

  return {
    ageNow, unlockAge, unlockYear: birthYear + unlockAge, yearsWorking, yearsToUnlock,
    pensionAgeConfirmed: ages.confirmed, pensionAgeRange: ages.estimateRange,
    tax, pillar3: p3,
    contributions: {
      ownAnnual, stateAnnual, totalAnnual: ownAnnual + stateAnnual,
      ownMonthly: ownAnnual / 12, stateMonthly: stateAnnual / 12,
      pillar3Annual: p3.contribution, refund: p3.refund,
    },
    // Out of pocket: your Pillar II slice plus Pillar III, less the refund.
    netCostAnnual: ownAnnual + p3.contribution - p3.refund,
    pot2, pot3, total: pot2 + pot3,
    monthlyPension, payoutYears,
  };
}

// ----------------------------------------------------------------- mortgage

export function mortgage({ price, deposit, termYears, rate, collateralValue = price,
  resetMonths = 0, resetRate = null }) {
  const loan = Math.max(0, price - Math.min(price, deposit));
  const ltv = loan === 0 ? 0 : collateralValue > 0 ? loan / collateralValue : Infinity;
  const months = termYears * 12;
  const pay = (r, principal = loan, n = months) => {
    const i = r / 12;
    return i === 0 ? principal / n : principal * i / -Math.expm1(-n * Math.log1p(i));
  };
  const balance = (principal, r, n, k) => {
    if (k >= n) return 0;
    if (r === 0) return principal * (1 - k / n);
    const log = Math.log1p(r / 12);
    return principal * Math.expm1((k - n) * log) / Math.expm1(-n * log);
  };
  const monthly = pay(rate);
  const reset = resetRate != null && resetMonths > 0 && resetMonths < months;
  const firstTerm = reset ? resetMonths : months;
  const remaining = balance(loan, rate, months, firstTerm);
  const next = reset ? pay(resetRate, remaining, months - firstTerm) : monthly;
  return {
    loan, ltv, monthly, stressedMonthly: pay(Math.max(rate, RATES.mortgage.stressRate)),
    resetMonthly: reset ? next : null,
    totalInterest: monthly * firstTerm + next * (months - firstTerm) - loan,
    withinLtvLimit: loan === 0 || (collateralValue > 0 && loan <= collateralValue * RATES.mortgage.maxLtv + MONEY_EPSILON),
    balanceAfter(years) {
      const k = Math.max(0, years * 12);
      return k <= firstTerm ? balance(loan, rate, months, k)
        : balance(remaining, resetRate, months - firstTerm, k - firstTerm);
    },
  };
}

// --------------------------------------------------------------- the engine

/**
 * @param {object} input - see docs/DATA-MODEL.md
 * @returns a fully derived plan
 */
export function simulate(input) {
  const a = { ...DEFAULTS, ...(input.assumptions || {}) };
  const hh = input.household;
  const people = input.persons.map((p) => ({ ...p }));

  const currentYear = input.currentYear || RATES.year;
  // ---- income -------------------------------------------------------------
  for (const p of people) {
    const gross = (p.income.grossMonthly || 0) * 12;
    const payroll = { pillar2Rate: p.pillar2Rate ?? 0.02,
      pensionAge: currentYear - p.birthYear > pensionAges(p.birthYear).statePensionAge };
    const derived = netFromGross(gross, payroll);
    p.breakStart = (p.pauseAfterMonths || 0) / 12;
    p.breakEnd = p.breakStart + (p.pauseMonths || 0) / 12;
    p.grossAnnual = gross;
    p.estimatedServicePerYear = pensionServicePerYear(gross);
    // Trust an explicitly supplied net figure over the model.
    p.netAnnual = p.income.netMonthly != null ? p.income.netMonthly * 12 : derived.net;
    p.tax = derived;
    // Unspecified means "not contributing", not "assume the maximum" - otherwise
    // the unused-allowance finding would never surface for someone who hasn't started.
    p.pillar3 = pillar3(gross, p.pillar3Annual ?? 0, payroll);
    // A net salary identifies an earner but cannot establish pension contributions.
    p.employed = gross > 0 || p.netAnnual > 0;
  }

  // Non-salary income belongs to the person who owns the asset producing it,
  // which matters when working out what each of them would have alone.
  for (const p of people) p.otherNetAnnual = (p.income.otherNetMonthly || 0) * 12;
  // Legacy household-level rental is attributed to the first person.
  const legacyRental = (hh.rentalIncomeNetMonthly || 0) * 12;
  if (legacyRental) people[0].otherNetAnnual += legacyRental;

  const rentalNet = people.reduce((s, p) => s + p.otherNetAnnual, 0);
  const paused = (p, date) => date >= currentYear + p.breakStart && date < currentYear + p.breakEnd;
  const paidYears = (p, years) => years - overlapYears(0, years, p.breakStart, p.breakEnd);
  const salaryAt = (p, date) => paused(p, date) ? 0 : p.netAnnual;
  const incomeAt = date => people.reduce((sum, p) => sum + salaryAt(p, date) + p.otherNetAnnual, 0);
  const householdNetIncome = incomeAt(currentYear);

  // ---- pension dates ------------------------------------------------------
  // Needed this early because they decide when health cover stops being an
  // expense, which feeds the spending figures below.
  const drawAtStatePensionAge = (a.pillarDrawAge || 'unlock') === 'statePension';

  // The state pension may be taken up to five years early, but each year of it
  // demands five more years of service - and a short career is precisely what
  // early retirement produces. So the request is capped by what the person has
  // actually accrued, and the cap is reported rather than silently applied.
  // Keep the saved choice, but never let a hidden Pillar I setting move fund dates.
  const earlyRequested = a.pensionPolicy === 'all' ? Math.max(0, Math.min(
    RATES.pillar1.maxEarlyYears, Math.round(a.statePensionEarlyYears || 0))) : 0;
  const earlyAllowedFor = (serviceYears) => {
    let allowed = 0;
    for (const [years, needed] of Object.entries(RATES.pillar1.earlyDrawingServiceYears)) {
      if (serviceYears >= needed) allowed = Math.max(allowed, Number(years));
    }
    return Math.min(allowed, earlyRequested);
  };
  const lumpSum = a.pillarPayout === 'lumpSum';
  a.pillarPayout = lumpSum ? 'lumpSum' : 'fundPension';
  const lumpInvestedShare = clamp(a.pensionLumpSumInvestedShare ?? 0, 0, 1);
  // Derived from the two draw dates, so it is redone whenever they move.
  const setPillarEnd = (p) => {
    // Compatibility headline: the date by which every countable pot has begun.
    p.pillarDrawYear = Math.max(p.pillar2DrawYear, p.pillar3DrawYear ?? p.pillar2DrawYear);
    p.pillarDrawAge = p.pillarDrawYear - p.birthYear;
    p.pillarIncomeEndYear = p.pillarDrawYear + (p.payoutYears ?? 0);
    p.pillarIncomeEndAge = p.pillarIncomeEndYear - p.birthYear;
  };
  for (const p of people) {
    p.pension = pensionAges(p.birthYear);
    p.pensionUnlockYear = p.birthYear + p.pension.pillarUnlockAge;
    p.statePensionStandardYear = p.birthYear + p.pension.statePensionAge;
    p.statePensionYear = p.statePensionStandardYear;
    p.statePensionEarlyYears = 0;
    p.statePensionAdjustment = 0;
    // When the pots are actually taken, which need not be the first legal day.
    // Deferring leaves them invested, so the pot is larger when it does start.
    p.pillar2DrawYear = drawAtStatePensionAge ? p.statePensionYear : p.pensionUnlockYear;
    p.pillar2DrawAge = drawAtStatePensionAge
      ? p.pension.statePensionAge : p.pension.pillarUnlockAge;
    const hasPillar3 = (p.assets?.pillar3 || 0) > 0 || (p.pillar3Annual || 0) > 0;
    p.pillar3EligibilityKnown = !hasPillar3 || p.pillar3FirstContributionYear != null;
    if (hasPillar3 && p.pillar3EligibilityKnown) {
      const first = p.pillar3FirstContributionYear;
      const legalYear = first <= 2020
        ? Math.max(p.birthYear + 55, first + RATES.pillar3.minHoldYears)
        : Math.max(p.pensionUnlockYear, first + RATES.pillar3.minHoldYears);
      p.pillar3LegalYear = legalYear;
      p.pillar3DrawYear = drawAtStatePensionAge
        ? Math.max(legalYear, p.statePensionYear) : legalYear;
    } else {
      p.pillar3DrawYear = null;
    }
    // Do not invent an insurer price or an official tax-free duration. Those
    // must come from a current quote / Pensionikeskus result supplied by the user.
    p.payoutYears = validFundYears(p.fundPensionYears) ? p.fundPensionYears : null;
    const term3 = p.pillar3PayoutYears ?? p.payoutYears;
    p.pillar3Duration = validFundYears(term3) ? term3 : null;
    setPillarEnd(p);
    p.ageNow = currentYear - p.birthYear;
    // Pillar I accrual comes from the accrued coefficient and nothing else. No
    // estimate from a career length: it could only ever be worse than the figure
    // the state already holds, and it flattered anyone who worked outside
    // Estonia. Blank means nothing accrued yet, which is the honest default.
    p.pillar1UnitsSoFar = Math.max(0, p.pillar1Units ?? 0);
    p.pillar1UnitsKnown = p.pillar1Units != null;
    // Service years and coefficient units are legally different quantities.
    // Never infer one from the other: a high or low salary would move the
    // coefficient without changing the number of qualifying years.
    p.yearsWorkedSoFar = p.yearsWorkedEstonia == null
      ? null : Math.max(0, p.yearsWorkedEstonia);
    p.euEeaServiceYears = Math.max(0, p.yearsWorkedEuEea || 0);
    p.serviceYearsKnown = p.yearsWorkedSoFar != null;
  }
  // The binding date for the household is whoever's money arrives last, since
  // the portfolio has to carry until then.
  const lastToUnlock = people.reduce((x, y) =>
    y.pillarDrawYear > x.pillarDrawYear ? y : x);
  const ages = lastToUnlock.pension;

  // ---- spending, now and at FI -------------------------------------------
  const s = hh.spending;
  // With no supplied end date, dependent costs continue for the whole plan. It
  // is safer to overfund an unknown liability than erase it on the FI date.
  const childCostsEndYear = s.childCostsEndYear ?? Infinity;
  const purchase = hh.property?.purchase || null;
  const debtAnnual = 12 * (purchase?.otherDebtMonthly || 0);
  const debtEnd = purchase?.otherDebtMonths > 0 ? currentYear + purchase.otherDebtMonths / 12 : Infinity;
  const moveDate = currentYear + (purchase?.monthsAway || 0) / 12;
  const nonHousingAt = date => (date < debtEnd ? debtAnnual : 0) +
    12 * ((s.other || 0) + (s.buffer || 0)) +
    (date < childCostsEndYear ? 12 * (s.childCosts || 0) : 0);
  const spendNow = nonHousingAt(currentYear) + 12 * (s.housing || 0);
  const mort = purchase ? mortgage(purchase) : null;
  const housingAfter = purchase ? 12 * (mort.monthly + (purchase.runningCostsMonthly || 0)) : 12 * (s.housing || 0);
  const spendAfterMove = nonHousingAt(moveDate) + housingAfter;

  // Pillar III contributions leave the counted portfolio - the balance is
  // excluded from the plan - so they reduce what can be invested. The refund
  // comes back, so only the net cost bites. Charged for every working year the
  // user enters it, even past the pot's draw date: the money really leaves, and
  // not crediting it to a pot already drawn errs on the safe side.
  const pillar3CostAt = date => people.reduce((sum, p) => sum + (paused(p, date) ? 0 :
    Math.max(0, p.pillar3.contribution - p.pillar3.refund)), 0);
  const pillar3NetCost = pillar3CostAt(moveDate);

  // Life cover buys protection rather than assets, so the premium leaves the
  // surplus and never appears in the portfolio.
  const lifeInsuranceCost = people.reduce(
    (x, p) => x + (p.lifeInsurance ? (p.lifeInsuranceMonthly || 0) * 12 : 0), 0);

  // A voluntary health contract is a real outgoing today, and one worth seeing
  // separately: it buys cover rather than assets, so it never appears in the
  // portfolio. Only the years before FI - past FI nobody is employed, so every
  // adult needs one and it is already inside perpetual spending.
  const healthInsuranceCost = people.reduce(
    (x, p) => x + (p.healthInsurance ? (p.healthInsuranceMonthly ?? RATES.healthInsurance.voluntaryMonthly) * 12 : 0), 0);

  const outgoingAt = date => lifeInsuranceCost + healthInsuranceCost + pillar3CostAt(date);
  const fixedOutgoings = outgoingAt(currentYear);
  const surplusNow = householdNetIncome - spendNow - fixedOutgoings;
  const incomeAfterMove = incomeAt(moveDate);
  const stressedDebt = mort ? mort.stressedMonthly + (moveDate < debtEnd ? debtAnnual / 12 : 0) : 0;
  const surplusAfterMove = incomeAfterMove - spendAfterMove - outgoingAt(moveDate);

  // Perpetual spending excludes the mortgage (a finite liability, handled as a
  // lump sum) and child costs (finite too), and nets off rental income.
  const housingRunningAnnual = purchase
    ? 12 * (purchase.runningCostsMonthly || 0)
    : 12 * (s.housing || 0);
  const discretionaryAnnual = 12 * ((s.other || 0) + (s.buffer || 0));

  // Pension age is not proof of receipt or health entitlement. Coverage dates
  // are explicit, independent of pension benefit policy/trust. With no confirmed
  // route, retain premiums throughout retirement (including the capital floor).
  // The voluntary premium is set by law and is the same for everyone, so the
  // current rate is used rather than a person's entered contract price, which
  // is only what they pay today and goes stale when the rate is re-indexed.
  const healthPerPerson = 12 * RATES.healthInsurance.voluntaryMonthly;
  const healthEndFor = (p) => p.healthCoveredAfterFi ? -Infinity
    : (Number.isFinite(p.healthCoverageFromYear) && p.healthCoverageFromYear >= 1900 &&
        p.healthCoverageFromYear <= 2200 ? p.healthCoverageFromYear : Infinity);
  const ongoingHealthAnnual = people.filter((p) => healthEndFor(p) === Infinity).length * healthPerPerson;
  const healthCostBetween = (from, to) => people.reduce((x, p) => {
    if (p.healthCoveredAfterFi) return x;
    return x + healthPerPerson * overlapYears(from, to, -Infinity, healthEndFor(p));
  }, 0);
  const healthCostIn = (year) => healthCostBetween(year, year + 1);

  // Spending is in today's money throughout, because the return is real. This
  // is growth ON TOP of inflation - the cost of the same life rising faster
  // than the general index - applied from the day work stops.
  const g = a.spendingGrowth || 0;
  const recurringExpenses = discretionaryAnnual + housingRunningAnnual +
    (childCostsEndYear === Infinity ? 12 * (s.childCosts || 0) : 0);
  const fixedNet = (debtEnd === Infinity ? debtAnnual : 0) - rentalNet;
  const perpetual = recurringExpenses + fixedNet;

  // ---- allocation shares --------------------------------------------------
  // The split decides ownership of the pooled money, so it has to be known
  // before the starting balances are divided up.
  const rawShares = people.map((p) =>
    p.allocationShare != null ? p.allocationShare : 1 / people.length);
  const shareSum = rawShares.reduce((x, y) => x + y, 0) || 1;
  people.forEach((p, i) => { p.share = rawShares[i] / shareSum; });

  // Recalculate the split whenever the working surplus changes. The step
  // prorates these annual rates for each full or partial month.
  const fixedOwner = people.length === 2 && [0, 1].includes(hh.fixedSavingFor)
    ? hh.fixedSavingFor : null;
  const savingShares = (surplus) => {
    if (fixedOwner == null || surplus <= 0) return people.map(p => p.share);
    const requested = Math.max(0, hh.fixedSavingMonthly || 0);
    const target = requested > 0 ? (requested + (people[fixedOwner].monthlyFee || 0)) * 12 : 0;
    const fixed = Math.min(1, target / surplus);
    return fixedOwner === 0 ? [fixed, 1 - fixed] : [1 - fixed, fixed];
  };

  // ---- starting portfolios ------------------------------------------------
  // Assets stay with whoever holds them. The allocation share governs future
  // savings only; to change who owns existing money, move it in the inputs.
  const countCrypto = !(input.excludeCrypto ?? true);
  for (const p of people) {
    const as = p.assets || {};
    p.investmentTaxReserve = 0; // Tax is reserved on exits, never at opening.
    const brokerageBasis = Math.min(as.brokerage || 0, as.brokerageCostBasis || 0);
    p.brokerageTaxReserve = Math.max(0, (as.brokerage || 0) - brokerageBasis) *
      RATES.incomeTax;
    const cryptoBasis = Math.min(as.crypto || 0, as.cryptoCostBasis || 0);
    p.cryptoTaxReserve = countCrypto
      ? Math.max(0, (as.crypto || 0) - cryptoBasis) * RATES.crypto.taxRate : 0;
    p.startPortfolio =
      (as.investmentAccount || 0) - p.investmentTaxReserve +
      (as.brokerage || 0) - p.brokerageTaxReserve +
      (as.cash || 0) + (countCrypto ? (as.crypto || 0) - p.cryptoTaxReserve : 0);
    p.excluded = (as.pillar2 || 0) + (as.pillar3 || 0) + (countCrypto ? 0 : as.crypto || 0);
  }

  // House cash leaves on the completion date, not today. The projection below
  // compounds and saves at the pre-move rate until that event, then deducts it.
  let cashForHouse = 0, reserve = 0, transactionCosts = 0, emergencyFund = 0;
  if (purchase) {
    const emergency = (spendAfterMove / 12) * a.emergencyFundMonths;
    transactionCosts = purchase.price * a.transactionCostRate;
    emergencyFund = emergency;
    cashForHouse = Math.min(purchase.price, purchase.deposit) +
      transactionCosts + (purchase.movingCosts || 0);
    reserve = cashForHouse + emergency;

  }

  const totalStart = people.reduce((sum, p) => sum + p.startPortfolio, 0);

  // ---- timeline -----------------------------------------------------------
  // A negative surplus means the household is drawing down, not saving nothing.
  // Existing investments can still fund FI without new savings, but every
  // working-year deficit must be funded; it must not be clamped away.
  const annualSaving = Math.max(0, surplusAfterMove);
  const afterMoveShares = savingShares(annualSaving);
  const houseYears = purchase ? Math.max(0, purchase.monthsAway || 0) / 12 : Infinity;
  const inflation = a.inflation ?? DEFAULTS.inflation;
  const purchaseYear = purchase ? currentYear + houseYears : -Infinity;
  const mortgageEndYear = purchase ? purchaseYear + purchase.termYears : -Infinity;
  // Inputs describe the purchase in today's purchasing power. Freeze the
  // nominal payment at completion; deflate thereafter. Use the calendar-year
  // opening (or completion if later) for every portion of the same year, so
  // changing the FI date cannot reprice an identical payment.
  const resetYear = mort?.resetMonthly != null ? purchaseYear + purchase.resetMonths / 12 : Infinity;
  const mortgageAnnualIn = (year) => purchase ? 12 * (year >= resetYear ? mort.resetMonthly : mort.monthly) /
    (1 + inflation) ** Math.max(0, Math.floor(year) - purchaseYear) : 0;
  const mortgageCostBetween = (from, to) => {
    let cost = 0;
    for (let start = Math.max(from, purchaseYear); start < Math.min(to, mortgageEndYear);) {
      const end = Math.min(to, mortgageEndYear, Math.floor(start) + 1, start < resetYear ? resetYear : Infinity);
      cost += mortgageAnnualIn(start) * (end - start);
      start = end;
    }
    return cost;
  };
  const netReturn = (rate, fee) => fee ? (1 + rate) * (1 - fee) - 1 : rate;
  const initialBalances = people.map((p) => ({ cash: p.assets?.cash || 0,
    invested: p.startPortfolio - (p.assets?.cash || 0),
    ia: p.assets?.investmentAccount || 0,
    allowanceNominal: p.assets?.investmentAccountContributions || 0,
    destination: p.investmentDestination || 'investmentAccount',
    elapsed: 0, inflation, taxPaid: 0,
    accountReturn: netReturn(p.accountReturn ?? a.realReturn, p.managementFee),
    brokerageReturn: netReturn(p.brokerageReturn ?? a.brokerageRealReturn ?? a.realReturn, p.managementFee),
    managementFee: p.managementFee || 0, monthlyFee: p.monthlyFee || 0 }));
  const advance = (balances, surplus, years) => accumulationStep(balances, surplus,
    years, a.cashRealReturn ?? 0, a.realReturn, savingShares(surplus));
  // What the working years save is set by the date, exactly as the need is in
  // retirement: rent until completion, then running costs and the (deflating)
  // mortgage payment until the last one, and child costs until they end. The
  // headline surplus figures above are only the rates at particular dates.
  const surplusIn = (date) => incomeAt(date) - nonHousingAt(date) - outgoingAt(date) -
    (!purchase || date < purchaseYear ? 12 * (s.housing || 0)
      : 12 * (purchase.runningCostsMonthly || 0) +
        (date < mortgageEndYear ? mortgageAnnualIn(date) : 0));
  const currentSaving = Math.max(0, surplusIn(currentYear));
  const monthlyAt = amount => savingShares(amount).map((s, i) =>
    investedSaving(s * amount, people[i].monthlyFee) / 12);
  const monthlyByOwner = monthlyAt(currentSaving);
  const pauseEvents = people.filter(p => p.breakEnd > p.breakStart).flatMap(p => [p.breakStart, p.breakEnd]);
  const workingEvents = [houseYears, resetYear - currentYear, mortgageEndYear - currentYear, childCostsEndYear - currentYear,
    debtEnd - currentYear, ...pauseEvents].filter(Number.isFinite);
  const depleting = ![0, ...workingEvents].some(y => y >= 0 && surplusIn(currentYear + y) > 0);
  // Advance between two points, in years from now, one flat stretch at a time.
  // Inside a deflating mortgage every calendar year is its own stretch, so each
  // payment is priced for its own year. `saved` turns the surplus into what is
  // actually paid in (CoastFIRE keeps the deficits and drops the saving).
  const accumulate = (balances, from, to, { yearly = false, saved = (x) => x } = {}) => {
    if (!(from < to)) return advance(balances, 0, 0);
    const events = workingEvents;
    for (let t = from; t < to;) {
      const date = currentYear + t;
      let end = to;
      for (const e of events) if (e > t && e < end) end = e;
      if (yearly || (inflation !== 0 && date >= purchaseYear && date < mortgageEndYear)) {
        end = Math.min(end, Math.floor(date) + 1 - currentYear);
      }
      balances = advance(balances, saved(surplusIn(date)), end - t);
      t = end;
    }
    return balances;
  };
  const beforeHouse = purchase ? accumulate(initialBalances, 0, houseYears) : initialBalances;
  const projectedAtHouse = beforeHouse.shortfall > MONEY_EPSILON ? -Infinity :
    beforeHouse.reduce((s, b) => s + b.cash + netInvestments(b), 0);
  const completionGap = reserve - projectedAtHouse;
  const houseFundingShortfall = purchase && completionGap > MONEY_EPSILON ? completionGap : 0;
  // Memoised: the accumulation depends on nothing the solver changes, and the
  // solver asks for the same date many times. Callers must not mutate the result.
  const balancesCache = new Map();
  const balancesAt = (years) => {
    if (!balancesCache.has(years)) balancesCache.set(years, accumulateTo(years));
    return balancesCache.get(years);
  };
  const accumulateTo = (years) => {
    const balances = accumulate(initialBalances, 0, Math.min(years, houseYears));
    if (!purchase || years < houseYears || houseFundingShortfall > 0) return balances;
    let remaining = cashForHouse;
    const payer = purchase.paidBy;
    if (typeof payer === 'number' && people[payer]) {
      const order = [payer, ...people.map((_, i) => i).filter((i) => i !== payer)];
      for (const i of order) {
        const take = Math.min(balances[i].cash + netInvestments(balances[i]), remaining);
        spendPortfolio([balances[i]], take);
        remaining -= take;
      }
    } else {
      const available = balances.map((b) => b.cash + netInvestments(b));
      const sum = available.reduce((s, v) => s + v, 0) || 1;
      for (const [i, b] of balances.entries()) spendPortfolio([b], cashForHouse * available[i] / sum);
    }
    reserveCash(balances, emergencyFund);
    return accumulate(balances, houseYears, years);
  };
  const project = (years) => {
    if (purchase && years >= houseYears && houseFundingShortfall > 0) return -Infinity;
    const balances = balancesAt(years);
    return balances.shortfall > MONEY_EPSILON ? -Infinity : portfolioTotal(balances);
  };
  const ownershipAt = (years) => balancesAt(years).map((b) => b.cash + b.invested);
  const retirementReserve = Math.max(0, Math.min(1e9, a.retirementCashReserve || 0));
  const retirementBalances = (capital, years) => {
    const projected = balancesAt(years);
    const total = portfolioTotal(projected);
    const balances = projected.map((b) => ({
      ...b,
      cash: total > 0 ? b.cash * capital / total : 0,
      invested: total > 0 ? b.invested * capital / total : 0,
      ia: total > 0 ? b.ia * capital / total : 0,
    }));
    // Keep recorded allowance fixed when valuing a smaller hypothetical pot.
    // Reserve transfers occur in the shared retirement step and are taxed there.
    return balances;
  };

  // Present value at the FI date of the health premiums still owed, i.e. those
  // falling between stopping work and confirmed coverage, capped at the horizon.
  // Present value of a payment stream that itself grows at g, discounted at the
  // real return. Reduces to the flat annuity factor when g is zero.
  const pvAnnuity = (n) => {
    if (n <= 0) return 0;
    const r = a.realReturn;
    if (Math.abs(r - g) < 1e-9) return n / (1 + r);
    return (1 - ((1 + g) / (1 + r)) ** n) / (r - g);
  };
  const healthBridgeAt = (y) => people.reduce(
    (x, p) => x + (p.healthCoveredAfterFi ? 0 : healthPerPerson) * pvAnnuity(
      Math.max(0, Math.min(healthEndFor(p), planEndYear) - (currentYear + y))), 0);

  const primary = people[0];
  const ageNow = currentYear - primary.birthYear;

  // ---- pension income, if the plan is allowed to lean on it ---------------
  // Pension money is individual: own balance, own contributions while working,
  // own unlock date. Contributions stop at FI - that is the whole reason
  // retiring early costs pension, and why the FI date and the pension it
  // produces have to be solved together rather than one after the other.
  const fundValue = (p, kind, yrs, yearsToFi) => {
    const contributing = Math.min(yearsToFi, yrs);
    const factor = end => annuityFactor(a.realReturn, end) * (1 + a.realReturn) ** Math.max(0, yrs - end);
    let deposits = factor(contributing);
    if (p.breakEnd > p.breakStart && contributing > p.breakStart) {
      const resume = Math.min(contributing, p.breakEnd);
      deposits = factor(p.breakStart) + annuityFactor(a.realReturn, contributing - resume) *
        (1 + a.realReturn) ** (yrs - contributing);
    }
    if (kind === 'pillar2') {
      const rate = (p.pillar2Rate ?? 0.02) + RATES.pillar2.stateRate;
      return (p.assets?.pillar2 || 0) * (1 + a.realReturn) ** yrs +
        p.grossAnnual * rate * deposits;
    }
    return (p.assets?.pillar3 || 0) * (1 + a.realReturn) ** yrs +
      p.pillar3.contribution * deposits;
  };
  const potAtDraw = (p, yearsToFi, kind) => {
    const selected = kind === 'pillar2' ? p.pillar2DrawYear : p.pillar3DrawYear;
    if (selected == null) return 0;
    const yrs = Math.max(0, selected - currentYear, Number.isFinite(yearsToFi) ? yearsToFi : 0);
    return fundValue(p, kind, yrs, yearsToFi);
  };
  const potAtUnlock = (p, yearsToFi) =>
    potAtDraw(p, yearsToFi, 'pillar2') + potAtDraw(p, yearsToFi, 'pillar3');

  const policy = a.pensionPolicy || 'ignore';
  const countPots = policy === 'ownPots' || policy === 'all';
  const countState = policy === 'all';

  // Pillar I can only be counted when the inputs establish entitlement. EU/EEA
  // aggregation can establish a right, but the cross-border pro-rata amount
  // cannot be reconstructed here, so such cases remain deliberately uncounted.
  const stateMonthlyFor = (p, elapsed) => {
    const futureYears = paidYears(p, elapsed);
    if (!p.pillar1UnitsKnown || !p.serviceYearsKnown) return 0;
    const estonianService = p.yearsWorkedSoFar +
      Math.max(0, futureYears) * p.estimatedServicePerYear;
    if (estonianService >= RATES.pillar1.minServiceYears) {
      return pillar1Monthly({
        grossAnnual: p.grossAnnual,
        unitsSoFar: p.pillar1UnitsSoFar,
        futureYears,
        serviceYears: estonianService,
        // Every rate on offer is a member's rate (leaving Pillar II is not modelled).
        inPillar2: true,
      });
    }
    if (p.euEeaServiceYears > 0) return 0; // amount requires official pro-rata calculation
    return p.nationalPensionEligible ? RATES.pillar1.nationalPensionMonthly : 0;
  };

  // Fund withdrawals redeem fixed units over the entered duration. Remaining
  // units stay invested; payments follow returns and stop when units run out.
  // A haircut on what the pension is believed to deliver. Applied to the income,
  // not to the balance: the pot is still the pot, this is how much of it the
  // plan is willing to depend on.
  const potsShare = a.potsCountedShare ?? 1;
  const stateShare = a.stateCountedShare ?? 1;
  const potIncomeIn = (p, year, yearsToFi, stress = null, share = potsShare, to = year + 1) => {
    if (lumpSum) return 0; // Capital transfers are not recurring income.
    const from = Math.max(year, currentYear + yearsToFi);
    let income = 0;
    for (const kind of ['pillar2', 'pillar3']) {
      const selected = kind === 'pillar2' ? p.pillar2DrawYear : p.pillar3DrawYear;
      if (selected == null) continue;
      const draw = Math.max(selected, currentYear + yearsToFi);
      const duration = kind === 'pillar3' ? p.pillar3Duration : p.payoutYears;
      if (duration == null) continue;
      const active = overlapYears(from, to, draw, draw + duration);
      if (!active) continue;
      const base = potAtDraw(p, yearsToFi, kind) / duration * share;
      income += base * active * (1 + a.realReturn) ** Math.max(0, from - draw) *
        pensionStressFactor(currentYear + yearsToFi, Math.max(from, draw), a.realReturn, stress);
    }
    return income;
  };

  // The one "pension income in year Y" function. The trust shares are
  // parameters so the haircut replay can ask the same question at 100%.
  const pensionBreakdownIn = (year, yearsToFi, stress = null,
    shares, to) => {
    let pots = 0, state = 0;
    for (const p of people) {
      // A fund pension stops. That is the whole point of offering the choice:
      // the portfolio has to be able to take over again afterwards.
      if (countPots && to > Math.min(p.pillar2DrawYear,
          p.pillar3DrawYear ?? Infinity)) {
        pots += potIncomeIn(p, year, yearsToFi, stress, shares.pots, to);
      }
      if (countState && to > p.statePensionYear) {
        // Net, not gross: a qualifying fund pension is 0%-taxed but Pillar I is not,
        // and only what survives the tax can be spent.
        const gross = 12 * stateMonthlyFor(p, yearsToFi) *
          (1 + p.statePensionAdjustment);
        const active = overlapYears(Math.max(year, currentYear + yearsToFi), to,
          p.statePensionYear, Infinity);
        state += statePensionNet(gross, {
          pensionAge: year >= p.statePensionStandardYear,
        }).net * shares.state * active;
      }
    }
    return { pots, state, total: pots + state };
  };

  const lumpEvents = (y, share = potsShare, stress = null) => {
    if (!lumpSum || !countPots || share <= 0 || !Number.isFinite(y)) return [];
    return people.flatMap((p, owner) => ['pillar2', 'pillar3'].flatMap((kind) => {
      const selected = kind === 'pillar2' ? p.pillar2DrawYear : p.pillar3DrawYear;
      if (selected == null) return [];
      const date = Math.max(selected, currentYear + y);
      const gross = potAtDraw(p, y, kind) * pensionStressFactor(currentYear + y, date, a.realReturn, stress);
      if (gross <= 0) return [];
      const tax = gross * RATES.pillar2.payout.lumpSum;
      return [{ owner, kind, date, gross, tax,
        net: gross - tax, credited: (gross - tax) * share }];
    }));
  };
  const creditLump = (balances, event) => {
    balances[event.owner].cash += event.credited * (1 - lumpInvestedShare);
    depositInvestment(balances[event.owner], event.credited * lumpInvestedShare);
  };
  const openingWithLumps = (balances, y, share = potsShare, stress = null) => {
    const result = balances.map((b) => ({ ...b }));
    for (const event of lumpEvents(y, share, stress)) {
      if (event.date === currentYear + y) creditLump(result, event);
    }
    return result;
  };
  // One chronological ledger for feasibility, stress tests and annual reports.
  // Split months at receipt dates so no payment can cover an earlier gap.
  const retirementYear = (opening, year, y, rate = a.realReturn, stress = null, full = false) => {
    const fiYear = currentYear + y;
    const shares = full ? { pots: 1, state: 1 } : { pots: potsShare, state: stateShare };
    const balances = opening.map(b => ({ ...b }));
    let cursor = Math.max(year, fiYear);
    const events = lumpEvents(y, shares.pots, stress).filter(e => e.date >= cursor && e.date < year + 1)
      .sort((a, b) => a.date - b.date);
    const totals = { balances, need: 0, pots: 0, state: 0, fromPortfolio: 0, unusedPension: 0,
      shortfall: 0, fromCash: 0, fromInvestments: 0, cashGrowth: 0, investmentGrowth: 0,
      investmentTax: 0, lumpGross: 0, lumpTax: 0, lumpNet: 0 };
    const boundaries = [];
    for (const p of people) {
      if (countState && shares.state > 0 && stateMonthlyFor(p, y) > 0) boundaries.push(p.statePensionYear);
      if (countPots && shares.pots > 0 && !lumpSum) {
        for (const [date, term, kind] of [[p.pillar2DrawYear, p.payoutYears, 'pillar2'], [p.pillar3DrawYear, p.pillar3Duration, 'pillar3']]) {
          if (date != null && term != null && potAtDraw(p, y, kind) > 0) boundaries.push(date, Math.max(date, fiYear) + term);
        }
      }
    }
    let event = 0;
    for (let month = 1; month <= 12; month++) {
      const limit = year + month / 12;
      while (cursor < limit) {
        while (event < events.length && events[event].date <= cursor) {
          const e = events[event++];
          creditLump(balances, e);
          totals.lumpGross += e.gross;
          totals.lumpTax += e.tax;
          totals.lumpNet += e.credited;
        }
        const end = Math.min(limit, events[event]?.date ?? Infinity);
        // Price each pension interval separately, but withdraw the combined gap
        // at month start. A tiny pension must not delay the rest of the bills.
        let withdrawal = 0;
        for (let from = cursor; from < end;) {
          let to = end;
          for (const date of boundaries) if (date > from && date < to) to = date;
          const need = needIn(from, to, fiYear);
          const income = pensionBreakdownIn(from, y, stress, shares, to);
          withdrawal += Math.max(0, need - income.total);
          totals.need += need;
          totals.pots += income.pots;
          totals.state += income.state;
          totals.unusedPension += Math.max(0, income.total - need);
          from = to;
        }
        // Stress years run from the FI anniversary. Blend growth across an
        // anniversary inside a month without moving the withdrawal date.
        if (stress?.badYears) {
          const index = Math.floor(cursor - fiYear + 1e-10);
          const fraction = Math.min(1, Math.max(0, (fiYear + index + 1 - cursor) / (end - cursor)));
          const stressed = i => stress.path?.[i] ?? stress.badReturn;
          for (const b of balances) {
            const blend = normal => {
              if (index >= stress.badYears) return normal;
              const first = netReturn(stressed(index), b.managementFee);
              if (fraction === 1) return first;
              const next = index + 1 < stress.badYears ? netReturn(stressed(index + 1), b.managementFee) : normal;
              return (1 + first) ** fraction * (1 + next) ** (1 - fraction) - 1;
            };
            b.stressReturn = blend(b.accountReturn);
            b.stressOrdinary = blend(b.brokerageReturn);
          }
        }
        const step = retirementStep(balances, withdrawal, end - cursor,
          a.cashRealReturn ?? 0, rate, retirementReserve, true);
        totals.fromPortfolio += withdrawal;
        totals.shortfall += step.shortfall;
        totals.fromCash += step.fromCash;
        totals.fromInvestments += step.fromInvestments;
        totals.cashGrowth += step.cashGrowth;
        totals.investmentGrowth += step.investmentGrowth;
        totals.investmentTax += step.investmentTax;
        if (totals.shortfall > MONEY_EPSILON) return totals;
        cursor = end;
      }
    }
    return totals;
  };

  // The plan has to hold until the youngest person reaches the planning age.
  const planEndYear = currentYear +
    Math.max(...people.map((p) => a.planToAge - p.ageNow));

  // What a year costs, in today's money: the base plus health cover, grown by
  // however many years have passed since work stopped.
  const needIn = (from, to, fiYear) => {
    const duration = to - from;
    const housing = purchase
      ? 12 * (s.housing || 0) * overlapYears(from, to, -Infinity, purchaseYear) +
        12 * (purchase.runningCostsMonthly || 0) * overlapYears(from, to, purchaseYear, Infinity)
      : 12 * (s.housing || 0) * duration;
    const mortgageCost = mortgageCostBetween(from, to);
    const childCost = 12 * (s.childCosts || 0) *
      overlapYears(from, to, -Infinity, childCostsEndYear);
    const base = discretionaryAnnual * duration +
      housing + childCost + healthCostBetween(from, to);
    // Lifestyle growth does not reprice the contractual mortgage payment.
    return base * (1 + g) ** Math.max(0, Math.floor(from) - fiYear) - rentalNet * duration + mortgageCost + debtAnnual * overlapYears(from, to, -Infinity, debtEnd);
  };

  // The floor the portfolio may never drop below.
  //
  //   drawdown  - zero. The money only has to reach planToAge.
  //   perpetual - the capital that funds permanent spending at the withdrawal
  //               rate indefinitely, less any income that is itself permanent.
  //               Only the state pension qualifies: it is indexed by law,
  //               whereas a fund
  //               pension stops outright. Counting those as permanent would be
  //               the optimistic error.
  //
  // Credit only the discounted value of established lifelong income.
  // Bridge spending and partial first payments still use the dated schedule.
  const permanentCredit = (date, y) => countState && stateShare > 0
    ? people.reduce((sum, p) => {
        if (p.statePensionYear >= planEndYear) return sum;
        const gross = 12 * stateMonthlyFor(p, y) * (1 + p.statePensionAdjustment);
        const net = statePensionNet(gross, { pensionAge: true }).net;
        return sum + net * stateShare / (1 + a.swr) ** Math.max(0, p.statePensionYear - date);
      }, 0) : 0;
  const floorIn = (perpetualFloor, year, fiYear, y) => {
    if (!perpetualFloor) return 0;
    if (g >= a.swr) return Infinity;
    const spend = (recurringExpenses + ongoingHealthAnnual) * (1 + g) ** Math.max(0, year - fiYear);
    const permanent = permanentCredit(Math.max(year, fiYear), y);
    // Spending grows at g in real terms; the indexed pension is flat in real
    // terms. Capitalise the two streams separately instead of pretending the
    // pension grows at the household's lifestyle-growth rate.
    return Math.max(0, spend / (a.swr - g) + (fixedNet - permanent) / a.swr);
  };

  // One walk answers both questions. The pension settings feed it identically
  // either way, which is why counting no pension and believing a pension at 0%
  // now describe the same plan - they mean the same thing, so they must.
  const lastsFrom = (portfolioAtStop, y, perpetualFloor, suppliedBalances = null) => {
    if (!Number.isFinite(portfolioAtStop) || portfolioAtStop < 0) return false;
    let balances = suppliedBalances ? suppliedBalances.map((b) => ({ ...b }))
      : retirementBalances(portfolioAtStop, y);
    const fiYear = currentYear + y;
    if (balances.some((b) => b.cash < -MONEY_EPSILON || b.invested < -MONEY_EPSILON)) return false;
    const opening = openingWithLumps(balances, y);
    if (fiYear >= planEndYear || reserveCash(opening, retirementReserve) > MONEY_EPSILON) return false;
    // Checked on day one as well as every year after: a portfolio that only
    // clears the floor once it has grown was never perpetual-safe to begin with.
    if (spendableTotal(opening) - retirementReserve < floorIn(perpetualFloor, Math.floor(fiYear), fiYear, y) - MONEY_EPSILON) return false;
    for (let year = Math.floor(fiYear); year < planEndYear; year++) {
      const step = retirementYear(balances, year, y);
      if (step.shortfall > MONEY_EPSILON) return false;
      balances = step.balances;
      if (spendableTotal(balances) - retirementReserve < floorIn(perpetualFloor, year + 1, fiYear, y) - MONEY_EPSILON) return false;
    }
    return true;
  };

  const solveFor = (perpetualFloor) => {
    const ok = (y) => (!purchase || y >= houseYears) &&
      houseFundingShortfall <= 0 &&
      lastsFrom(project(y), y, perpetualFloor);
    const horizon = Math.min(100, planEndYear - currentYear - 1e-6);
    if (horizon <= 0 || houseFundingShortfall > 0) return Infinity;
    const events = [...workingEvents];
    for (const p of people) {
      for (const date of [p.pillar2DrawYear, p.pillar3DrawYear,
        p.statePensionYear, p.pillarIncomeEndYear, healthEndFor(p),
        p.pillar2DrawYear + (p.payoutYears ?? 0),
        p.pillar3DrawYear == null ? null : p.pillar3DrawYear + (p.pillar3Duration ?? 0)]) {
        if (date != null) events.push(date - currentYear);
      }
    }
    return firstFundedDate(ok, horizon, events);
  };

  const perpetualMode = (a.portfolioEnd || 'perpetual') === 'perpetual';
  const lastsIfStoppingAt = (y) =>
    lastsFrom(project(y), y, perpetualMode);

  const setEarlyPension = (p, earlyYears) => {
      p.statePensionEarlyYears = earlyYears;
      p.statePensionYear = p.statePensionStandardYear - p.statePensionEarlyYears;
      p.statePensionAdjustment =
        RATES.pillar1.flexibleAdjustment[String(-p.statePensionEarlyYears)] ?? 0;
      if (drawAtStatePensionAge) {
        p.pillar2DrawYear = p.statePensionYear;
        p.pillar2DrawAge = p.pillar2DrawYear - p.birthYear;
        if (p.pillar3LegalYear != null) {
          p.pillar3DrawYear = Math.max(p.pillar3LegalYear, p.statePensionYear);
        }
        setPillarEnd(p);
      }
  };
  const earlyAllowedAt = (p, yearsToStop) => {
    if (!p.serviceYearsKnown) return 0;
    // Contributions after the proposed pension start cannot establish the
    // right to draw that pension earlier.
    for (let early = earlyRequested; early > 0; early--) {
      const workingYears = Math.max(0, Math.min(
        Number.isFinite(yearsToStop) ? yearsToStop : 0,
        p.statePensionStandardYear - early - currentYear));
      const service = p.yearsWorkedSoFar + paidYears(p, workingYears) * p.estimatedServicePerYear;
      if (earlyAllowedFor(service) >= early) return early;
    }
    return 0;
  };
  if (earlyRequested > 0) {
    const provisional = solveFor(perpetualMode);
    for (const p of people) setEarlyPension(p, earlyAllowedAt(p, provisional));
  }

  // A provisional date may permit an early pension that moves FI back across
  // its own service threshold. Re-solve after downgrading unsupported choices.
  // Never upgrade within this loop: discrete choices then strictly decrease,
  // so it terminates in at most five downgrades per person, without oscillation.
  // Both displayed horizons share these dates, so validate against the earlier
  // finite stop date. This is conservative, not a global pension-date optimizer.
  let yearsToFiPerpetual, yearsToFiBridged;
  while (true) {
    yearsToFiPerpetual = solveFor(true);
    yearsToFiBridged = solveFor(false);
    const earliest = Math.min(yearsToFiPerpetual, yearsToFiBridged);
    let changed = false;
    for (const p of people) {
      const allowed = earlyAllowedAt(p, earliest);
      if (allowed < p.statePensionEarlyYears) {
        setEarlyPension(p, allowed);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const bridging = !perpetualMode;
  // Extra working years can buy margin, but deficits may instead exhaust the
  // accessible portfolio before pensions are drawn. Recheck the buffered date.
  const bufferYears = Math.max(0, a.bufferYears || 0);
  const yearsToFiSolved = perpetualMode ? yearsToFiPerpetual : yearsToFiBridged;
  const bufferedDate = yearsToFiSolved + bufferYears;
  const yearsToFi = Number.isFinite(bufferedDate) && bufferedDate < planEndYear - currentYear &&
    (!bufferYears || lastsIfStoppingAt(bufferedDate)) ? bufferedDate : Infinity;

  // The smallest portfolio that survives from a given stop date. For a date the
  // solver had to search for, this is just what the portfolio will be worth then
  // - it was found by making that amount only barely enough. It differs when FI
  // is already reached, where projecting forward reports what you happen to hold
  // rather than what the plan needs, and those are not the same claim.
  // The headline and perpetual numbers are often the same question; ask once.
  const requiredCache = new Map();
  const requiredAt = (y, perpetualFloor) => {
    const key = `${y}|${perpetualFloor}`;
    if (!requiredCache.has(key)) requiredCache.set(key, solveRequired(y, perpetualFloor));
    return requiredCache.get(key);
  };
  const solveRequired = (y, perpetualFloor) => {
    if (!Number.isFinite(y)) return Infinity;
    const have = project(y);
    if (!lastsFrom(have, y, perpetualFloor)) return Infinity;
    if (lastsFrom(0, y, perpetualFloor)) return 0;
    let lo = 0, hi = have;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (lastsFrom(mid, y, perpetualFloor)) hi = mid; else lo = mid;
    }
    return hi;
  };
  const fiNumber = requiredAt(yearsToFiPerpetual, true);
  // Under bridging the "number" is whatever the portfolio has to be on the day
  // work stops, which is not spending/SWR - it is smaller, because it is allowed
  // to run down.
  // Two different quantities, and they are not interchangeable:
  //   fiNumber  - the least the portfolio must be worth. What "you need this
  //               much" honestly means.
  //   fiTarget  - what it will actually be worth on that date. Slightly more,
  //               because the plan is walked in whole years and you cannot stop
  //               in the middle of one.
  // Ownership and the schedule follow the money you will really have; the
  // headline follows the requirement.
  const fiTarget = Number.isFinite(yearsToFi)
    ? project(yearsToFi)
    : Infinity;

  const mortgageAtFi = mort && Number.isFinite(yearsToFi)
    ? mort.balanceAfter(Math.max(0, yearsToFi - houseYears)) /
      (1 + inflation) ** Math.max(0, yearsToFi - houseYears) : 0;

  // CoastFIRE: stop adding to the portfolio, keep working, and let compounding
  // finish the job by `targetYear`. Under bridging "finished" means the pot
  // survives to the end of the plan rather than reaching a fixed number. A date,
  // not an age: in a couple the target belongs to one person and the headline
  // age to another, and mixing them moves the answer by the age gap.
  const coastAt = (targetYear) => {
    if (targetYear >= planEndYear || houseFundingShortfall > 0) return null;
    const stopAt = targetYear - currentYear;
    for (let y = 0; y <= 60; y += 0.25) {
      if (y >= stopAt) return null;
      if (purchase && y < houseYears) continue; // house funding is not yet complete
      const opening = balancesAt(y);
      if (opening.shortfall > MONEY_EPSILON) continue;
      // Stop positive saving, not spending deficits. Keep the same cash-first
      // withdrawals, calendar-year mortgage deflation and dated cost changes
      // as accumulation. Configured earnings and pension contributions continue.
      const balances = accumulate(opening, y, stopAt,
        { yearly: true, saved: (surplus) => Math.min(0, surplus) });
      if (balances.shortfall > MONEY_EPSILON) continue;
      if (lastsFrom(portfolioTotal(balances), stopAt, perpetualMode, balances)) {
        return { years: y, age: ageNow + y, year: currentYear + y, portfolio: portfolioTotal(opening) };
      }
    }
    return null;
  };

  // ---- how much shock this absorbs ----------------------------------------
  // Opening shocks and historical return sequences. Spending and state pensions stay unchanged. Market-exposed pension income
  // and lump sums are recalculated under the same shock as accessible investments.
  const resilience = () => {
    if (!Number.isFinite(yearsToFi)) return null;
    // Every retirement year the plan has to pay for, the part-year at FI included.
    const horizon = Math.max(0, Math.ceil(planEndYear - Math.floor(currentYear + yearsToFi)));
    if (!horizon) return null;
    const fullYears = Math.floor(planEndYear - (currentYear + yearsToFi));
    const survives = (badYears, badReturn, crash = 0, path = null) => {
      const stress = { badYears, badReturn, crash, path };
      let balances = retirementBalances(fiTarget, yearsToFi);
      for (const b of balances) { b.invested *= 1 - crash; b.ia *= 1 - crash; }
      const fiYear = currentYear + yearsToFi;
      if (spendableTotal(openingWithLumps(balances, yearsToFi, potsShare, stress)) - retirementReserve < floorIn(perpetualMode, Math.floor(fiYear), fiYear, yearsToFi) - MONEY_EPSILON) {
        return false;
      }
      for (let i = 0; i < horizon; i++) {
        const paymentYear = Math.floor(fiYear) + i;
        const step = retirementYear(balances, paymentYear, yearsToFi, a.realReturn, stress);
        if (step.shortfall > MONEY_EPSILON) return false;
        balances = step.balances;
        const year = Math.floor(fiYear) + i + 1;
        if (spendableTotal(balances) - retirementReserve < floorIn(perpetualMode, year, fiYear, yearsToFi) - MONEY_EPSILON) return false;
      }
      return true;
    };
    // Saturation has to be reported as saturation. Counting up to the length of
    // the schedule and returning that number makes a plan that survives
    // everything look WORSE as it improves, because a later start date leaves
    // fewer years to count.
    const countBad = (rate) => {
      let n = 0;
      while (n <= horizon && survives(n, rate)) n++;
      const years = n - 1;
      return { years: Math.min(years, fullYears), all: years >= horizon };
    };
    // Largest immediate fall it still recovers from.
    let lo = 0, hi = 0.95;
    const crashLimitReached = survives(0, a.realReturn, hi);
    if (crashLimitReached) lo = hi;
    else if (survives(0, a.realReturn, 0)) {
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (survives(0, a.realReturn, mid)) lo = mid; else hi = mid;
      }
    }
    const flat = countBad(0), bear = countBad(-0.10);
    return {
      historicalWindows: [3, 6].filter(n => n <= fullYears).flatMap(n =>
        historicalReturns.slice(n - 1).map((_, i) => ({
          start: 2018 + i, end: 2018 + i + n - 1,
          holds: survives(n, 0, 0, historicalReturns.slice(i, i + n)),
        }))),
      historicalOpening: fullYears >= 2 ? survives(2, 0, 0, openingReturns) : null,
      reversedOpening: fullYears >= 2 ? survives(2, 0, 0, [...openingReturns].reverse()) : null,
      flatYears: flat.years, flatAll: flat.all,
      bearYears: bear.years, bearAll: bear.all,
      crash: lo, crashLimitReached, horizonYears: fullYears,
    };
  };

  // Replay only selected pension sources at full confidence on the same FI date.
  // This is the entire closing balance. Compare it with the scheduled closing
  // balance below to isolate the effect of receiving the full payments.
  let haircutBuffer = null;
  if (Number.isFinite(yearsToFi) &&
      ((countPots && potsShare < 1) || (countState && stateShare < 1))) {
    let balances = retirementBalances(fiTarget, yearsToFi);
    for (let year = Math.floor(currentYear + yearsToFi); year < planEndYear; year++) {
      // The same income as the schedule, un-haircut - including the part-years
      // at FI and at the first state-pension payment.
      balances = retirementYear(balances, year, yearsToFi, a.realReturn, null, true).balances;
    }
    haircutBuffer = Math.max(0, portfolioTotal(balances));
  }

  // ---- year-by-year drawdown ----------------------------------------------
  // The solver walks these years to find the FI date; this replays that walk and
  // keeps the working, so it can be read rather than trusted. Same arithmetic,
  // same order - if it ever disagrees with `lastsFrom` one of them is wrong.
  const schedule = [];
  if (Number.isFinite(yearsToFi)) {
    let balances = retirementBalances(fiTarget, yearsToFi);
    for (let year = Math.floor(currentYear + yearsToFi); year < planEndYear; year++) {
      const health = healthCostBetween(
        Math.max(year, currentYear + yearsToFi), year + 1);
      const opening = portfolioTotal(balances);
      const openingCash = bucketTotal(balances, 'cash');
      const openingInvestments = bucketTotal(balances, 'invested');
      const investedFor = year + 1 - Math.max(year, currentYear + yearsToFi);
      const step = retirementYear(balances, year, yearsToFi);
      const { need, fromPortfolio } = step;
      balances = step.balances;
      schedule.push({
        year,
        ages: people.map((p) => p.ageNow + (year - currentYear)),
        need, health,
        lumpGross: step.lumpGross, lumpTax: step.lumpTax, lumpNet: step.lumpNet,
        fromPots: step.pots,
        fromState: step.state,
        fromPortfolio,
        // Pension income beyond what is needed is not reinvested - conservative,
        // and it keeps the portfolio line meaning "what the portfolio provides".
        unusedPension: step.unusedPension,
        opening, closing: portfolioTotal(balances), investedFor,
        openingCash, openingInvestments, cash: bucketTotal(balances, 'cash'),
        investments: bucketTotal(balances, 'invested'), protectedReserve: retirementReserve,
        fromCash: step.fromCash, fromInvestments: step.fromInvestments,
        investmentTax: step.investmentTax,
        investmentAccount: bucketTotal(balances, 'ia'),
        contributionAllowanceNominal: bucketTotal(balances, 'allowanceNominal'),
        accounts: balances.map((b) => ({ cash: b.cash, investmentAccount: b.ia,
          ordinaryInvestments: b.invested - b.ia, allowanceNominal: b.allowanceNominal })),
        cashGrowth: step.cashGrowth, investmentGrowth: step.investmentGrowth,
        shortfall: step.shortfall,
      });
    }
  }

  // Evaluate other retirement dates before materialising actual draw dates.
  const coastToPensionUnlock = coastAt(Math.max(...people.map(p => p.pensionUnlockYear)));
  const coastTo60 = coastAt(primary.birthYear + 60);
  // ---- per person (ownership of the shared pot) ---------------------------
  for (const [i, p] of people.entries()) {
    p.annualSaving = investedSaving(annualSaving * afterMoveShares[i], p.monthlyFee);
    // What this person will own at the household FI date. The split decides
    // ownership of the pot, not who needs how much.
    p.portfolioAtFi = null;
    // There is one FI *date* for the household; people reach it at whatever
    // age they happen to be.
    p.ageAtFi = p.ageNow + yearsToFi;

    if (Number.isFinite(yearsToFi)) {
      p.pillar2DrawYear = Math.max(p.pillar2DrawYear, currentYear + yearsToFi);
      p.pillar2DrawAge = p.pillar2DrawYear - p.birthYear;
      if (p.pillar3DrawYear != null) p.pillar3DrawYear = Math.max(p.pillar3DrawYear, currentYear + yearsToFi);
      setPillarEnd(p);
    }
    p.pensionAtUnlock = potAtUnlock(p, yearsToFi);
    p.pillar2AtDraw = potAtDraw(p, yearsToFi, 'pillar2');
    p.pillar3AtDraw = potAtDraw(p, yearsToFi, 'pillar3');
    // What the pots and the state pension are each worth as annual income, on
    // the assumptions above. Reported whatever the policy, so the cost of
    // ignoring them stays visible.
    // The first year's payment. It does not stay there: see potIncomeIn.
    const funds = lumpSum ? [] : [
      { pillar: 'II', start: p.pillar2DrawYear, pot: p.pillar2AtDraw, duration: p.payoutYears },
      { pillar: 'III', start: p.pillar3DrawYear, pot: p.pillar3AtDraw, duration: p.pillar3Duration },
    ].filter(f => f.pot > 0);
    p.missingDurations = funds.filter(f => f.duration == null).map(f => f.pillar);
    p.pensionTermsKnown = !p.missingDurations.length;
    p.fundPayments = funds.filter(f => f.duration != null).map(f => ({
      ...f, end: f.start + f.duration, annual: f.pot * potsShare / f.duration,
    }));
    if (p.fundPayments.length) {
      p.pillarIncomeEndYear = Math.max(...p.fundPayments.map(f => f.end));
      p.pillarIncomeEndAge = p.pillarIncomeEndYear - p.birthYear;
    }
    const first = Math.min(...p.fundPayments.map(x => x.start));
    p.pensionIncome = p.fundPayments.reduce((sum, x) => sum + (x.start === first ? x.annual : 0), 0);
    p.pensionIncomeFinal = Number.isFinite(yearsToFi)
      ? potIncomeIn(p, Math.min(planEndYear - 1,
          Number.isFinite(p.pillarIncomeEndYear) ? p.pillarIncomeEndYear - 1 : planEndYear - 1),
        yearsToFi)
      : p.pensionIncome;
    p.yearsWorkedAtFi = p.serviceYearsKnown
      ? p.yearsWorkedSoFar + paidYears(p, Number.isFinite(yearsToFi) ? yearsToFi : 0) * p.estimatedServicePerYear
      : null;
    p.statePensionGross = 12 * stateMonthlyFor(
      p, Number.isFinite(yearsToFi) ? yearsToFi : 0) *
      (1 + p.statePensionAdjustment);
    const stateNet = statePensionNet(p.statePensionGross, {
      pensionAge: p.statePensionYear >= p.statePensionStandardYear,
    });
    p.statePensionTax = stateNet.tax;
    p.statePensionIncome = stateNet.net * stateShare;
    // Compare against working and drawing at standard age, independent of the early claim.
    p.statePensionIfWorkedOn = statePensionNet(12 * stateMonthlyFor(
      p, Math.max(0, p.statePensionStandardYear - currentYear)), { pensionAge: true }).net * stateShare;
  }
  if (Number.isFinite(yearsToFi)) {
    const owned = ownershipAt(yearsToFi);
    people.forEach((p, i) => { p.portfolioAtFi = owned[i]; });
  }
  const accumulation = [];
  const wealth = [];
  let firstSavingGap = null;
  if (fixedOwner != null && hh.fixedSavingMonthly > 0) {
    const limit = Number.isFinite(yearsToFi) ? yearsToFi : planEndYear - currentYear;
    for (let m = 0; m / 12 < limit; m++) {
      const available = monthlyAt(Math.max(0, surplusIn(currentYear + m / 12)))[fixedOwner];
      if (available + MONEY_EPSILON < hh.fixedSavingMonthly) {
        firstSavingGap = { month: m, available };
        break;
      }
    }
  }
  if (Number.isFinite(yearsToFi)) {
    const lastMonth = Math.ceil(yearsToFi * 12);
    for (let month = 0; month <= lastMonth; month += 3) {
      const years = Math.min(yearsToFi, month / 12);
      const perPerson = ownershipAt(years);
      accumulation.push({
        years, perPerson, total: perPerson.reduce((x, v) => x + v, 0),
      });
    }
    if (!accumulation.length || accumulation[accumulation.length - 1].years < yearsToFi) {
      const perPerson = ownershipAt(yearsToFi);
      accumulation.push({ years: yearsToFi, perPerson,
        total: perPerson.reduce((x, v) => x + v, 0) });
    }
  }

  if (people.length === 2 && Number.isFinite(yearsToFi)) {
    for (const point of accumulation) {
      if (point.years % 1 && point.years !== yearsToFi) continue;
      const equity = purchase && point.years >= houseYears
        ? purchase.price - mort.balanceAfter(point.years - houseYears) /
          (1 + inflation) ** (point.years - houseYears) : 0;
      const perPerson = people.map((p, i) => point.perPerson[i] +
        fundValue(p, 'pillar2', point.years, yearsToFi) + fundValue(p, 'pillar3', point.years, yearsToFi) +
        (purchase?.equityShare == null ? 0 : equity * (i ? 1 - purchase.equityShare : purchase.equityShare)));
      wealth.push({ years: point.years, perPerson, equity });
    }
  }

  const lastPayer = people.filter(p => p.fundPayments.length)
    .reduce((last, p) => !last || p.pillarIncomeEndYear > last.pillarIncomeEndYear ? p : last, null);
  return {
    assumptions: a,
    currentYear,
    income: { householdNetIncome, rentalNet, perPerson: people.map((p) => salaryAt(p, currentYear)), incomeAfterMove },
    spending: {
      now: spendNow, afterMove: spendAfterMove, perpetual,
      // Separate the dated premium budget from permanently unconfirmed cover.
      ongoingHealthAnnual,
      healthAtFi: Number.isFinite(yearsToFi) ? people.filter((p) =>
        healthEndFor(p) > currentYear + yearsToFi).length * healthPerPerson : 0,
      healthUntilYear: Math.max(currentYear, ...people.map((p) =>
        Math.min(healthEndFor(p), planEndYear))),
      healthBridgeCost: Number.isFinite(yearsToFi) ? healthBridgeAt(yearsToFi) : 0,
      healthYears: Number.isFinite(yearsToFi)
        ? Math.max(0, Math.max(currentYear, ...people.map((p) =>
            Math.min(healthEndFor(p), planEndYear))) - (currentYear + yearsToFi))
        : 0,
    },
    savings: {
      surplusNow, surplusAfterMove,
      firstSavingGap,
      monthlyByOwner,
      transactionFees: annualSaving - monthlyAt(annualSaving).reduce((s, v) => s + 12 * v, 0),
      pillar3NetCost, lifeInsuranceCost, healthInsuranceCost,
      rateNow: householdNetIncome > 0 ? surplusNow / householdNetIncome : 0,
      rateAfterMove: incomeAfterMove > 0 ? surplusAfterMove / incomeAfterMove : 0,
    },
    fi: {
      retirementCashReserve: retirementReserve,
      perpetualSpending: perpetual + ongoingHealthAnnual,
      // Under bridging the number is what the portfolio must be on the day work
      // stops - smaller than spending/SWR, because it is allowed to run down
      // once the pensions arrive.
      number: requiredAt(yearsToFi, perpetualMode),
      atFiDate: fiTarget,
      perpetualNumber: fiNumber,
      spendingGrowth: g,
      numberAt4pct: (perpetual + ongoingHealthAnnual) / 0.04 + retirementReserve,
      // Two different questions that a single flag used to answer badly.
      // `bridging` is about the PORTFOLIO: is it allowed to run down. Whether
      // any pension is actually in play is separate, and is what every pension
      // display should be gated on.
      bridging,
      countsPots: countPots && potsShare > 0,
      countsState: countState && stateShare > 0,
      countsPension: (countPots && potsShare > 0) || (countState && stateShare > 0),
      policy,
      pillarDrawAge: a.pillarDrawAge || 'unlock',
      pillarPayout: a.pillarPayout,
      lumpSums: lumpEvents(yearsToFi),
      bufferYears,
      yearsSolved: yearsToFiSolved,
      resilience: resilience(),
      statePensionEarlyRequested: earlyRequested,
      // The common advance is limited by the person with the shortest permitted advance.
      statePensionEarlyAllowed: Math.min(...people.map((x) => x.statePensionEarlyYears)),
      inflation, potsShare, stateShare, haircutBuffer,
      pensionBalanceDifference: haircutBuffer == null ? null
        : haircutBuffer - schedule[schedule.length - 1].closing,
      // When the pots stop paying, if they do. The years after this are back on
      // the portfolio alone, plus the state pension if it is being counted.
      pillarIncomeEndsYear: lastPayer?.pillarIncomeEndYear ?? null,
      pillarIncomeEndsAge: lastPayer?.pillarIncomeEndAge ?? null,
      // Both answers, always, so the cost of the choice is legible.
      yearsPerpetual: yearsToFiPerpetual,
      yearsBridged: yearsToFiBridged,
      pensionIncomeAtUnlock: people.reduce(
        (x, p) => x + (countPots ? p.pensionIncome : 0) +
                     (countState ? p.statePensionIncome : 0), 0),
      ownershipAtFi: people.map((p) => ({
        name: p.name, share: fixedOwner == null ? p.share : null, portfolio: p.portfolioAtFi, ageAtFi: p.ageAtFi,
      })),
    },
    portfolio: {
      start: totalStart,
      excluded: people.reduce((x, p) => x + p.excluded, 0),
      // Split out, because they are excluded for different reasons and belong
      // in different places: pension balances have a section of their own, and
      // crypto is simply left out of the plan.
      pensionBalances: people.reduce(
        (x, p) => x + (p.assets?.pillar2 || 0) + (p.assets?.pillar3 || 0), 0),
      cryptoExcluded: countCrypto ? 0 : people.reduce((x, p) => x + (p.assets?.crypto || 0), 0),
      investmentTaxReserve: people.reduce((x, p) => x + p.investmentTaxReserve, 0),
      investmentTaxBeforeFi: Number.isFinite(yearsToFi)
        ? balancesAt(yearsToFi).reduce((s, b) => s + b.taxPaid, 0) : null,
      brokerageTaxReserve: people.reduce((x, p) => x + p.brokerageTaxReserve, 0),
      cryptoTaxReserve: people.reduce((x, p) => x + p.cryptoTaxReserve, 0),
      // What the excluded pension money is likely to be worth once it unlocks.
      // Balances compound to each person's own unlock date; Pillar II keeps
      // receiving contributions (own rate plus the state's 4%) until FI, then
      // stops. Crypto is deliberately left flat - projecting it would be
      // inventing a return.
      pensionAtUnlock: people.reduce((x, p) => x + p.pensionAtUnlock, 0),
      perPerson: people.map((p) => ({
        name: p.name,
        pensionNow: (p.assets?.pillar2 || 0) + (p.assets?.pillar3 || 0),
        pensionAtUnlock: p.pensionAtUnlock,
        pensionIncome: p.pensionIncome,
        unlockAge: p.pension.pillarUnlockAge,
        unlockYear: p.pensionUnlockYear,
        pensionAgeConfirmed: p.pension.confirmed,
        pensionAgeRange: p.pension.estimateRange,
        drawAge: p.pillarDrawAge,
        statePensionEarlyYears: p.statePensionEarlyYears,
        pillar1UnitsSoFar: p.pillar1UnitsSoFar,
        pillar1UnitsKnown: p.pillar1UnitsKnown,
        statePensionAdjustment: p.statePensionAdjustment,
        drawYear: p.pillarDrawYear,
        pillar2DrawYear: p.pillar2DrawYear,
        pillar3DrawYear: p.pillar3DrawYear,
        pillar3EligibilityKnown: p.pillar3EligibilityKnown,
        deferred: drawAtStatePensionAge,
        payoutYears: p.payoutYears,
        pensionTermsKnown: p.pensionTermsKnown,
        incomeEndYear: p.pillarIncomeEndYear,
        incomeEndAge: p.pillarIncomeEndAge,
        crypto: p.assets?.crypto || 0,
      })),
    },
    schedule,
    house: purchase
      ? { ...mort,
          equityShare: purchase.equityShare ?? null,
          cashToComplete: cashForHouse, totalReserve: reserve,
          completionYear: purchaseYear,
          mortgageEndYear,
          fundsAtCompletion: projectedAtHouse,
          firstGapMonth: beforeHouse.firstGapMonth ?? null,
          fundingShortfall: houseFundingShortfall,
          feasible: houseFundingShortfall <= 0,
          // The parts, so the total can be checked rather than trusted.
          deposit: Math.min(purchase.price, purchase.deposit),
          transactionCosts, emergencyFund,
          movingCosts: purchase.movingCosts || 0,
          transactionCostRate: a.transactionCostRate,
          emergencyFundMonths: a.emergencyFundMonths,
          dsti: incomeAfterMove > 0 ? stressedDebt / (incomeAfterMove / 12)
            : (stressedDebt > 0 ? Infinity : 0),
          withinDstiLimit: stressedDebt <= 0 || (incomeAfterMove > 0 &&
            stressedDebt <= incomeAfterMove / 12 * RATES.mortgage.maxDsti + MONEY_EPSILON) }
      : null,
    timeline: {
      ageNow,
      yearsToFi, fiAge: ageNow + yearsToFi, fiYear: currentYear + yearsToFi,
      // The youngest person's planning age; every horizon above ends here.
      planEndYear,
      agesAtFi: people.map((p) => ({ name: p.name, age: p.ageNow + yearsToFi })),
      mortgageBalanceAtFi: mortgageAtFi,
      // Pension unlock is the last person's date; 60 is the first person's, to
      // match the headline ages, which are all theirs.
      coastToPensionUnlock,
      coastTo60,
      depleting,
      pension: ages,
      accumulation, wealth,
      bridgeYears: Math.max(0,
        Math.max(...people.map((p) => p.pillarDrawYear)) - (currentYear + yearsToFi)),
      pensionPerPerson: people.map((p) => ({
        name: p.name, unlockAge: p.pension.pillarUnlockAge, unlockYear: p.pensionUnlockYear,
      })),
    },
    persons: people,
  };
}
