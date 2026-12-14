// The saved plan: its shape, its defaults, and how it survives a round trip
// through localStorage, an exported file, or a share link.
//
// Split out of ui.js so it can be tested without a DOM. Everything here is pure
// and browser-independent - `btoa`/`atob` and `TextEncoder` exist in Node too.
//
// This is the trust boundary. Anything arriving from a URL fragment or a file
// the user picked is hostile until `sanitise` has been through it: the engine
// assumes numbers are numbers, and a share link is just a string someone can
// edit.

import { MAX_AMOUNT } from './format.js';
import { RATES, DEFAULTS, FUND_YEAR_RANGE, validFundYears } from './rates.js';

export const MAX_PERSONS = 2;
export const STORAGE_KEY = 'estonian-fire-simulator/v1';
// The plan that was in place before the last Import, Example, Clear, Remove or
// share link replaced it. One level only: enough to undo a mistaken click.
export const BACKUP_KEY = 'estonian-fire-simulator/v1-previous';
export const HASH_KEY = 'd=';
export const VERSION = 3;
export const MAX_NAME_LENGTH = 60;
// A saved plan is a few kilobytes. Anything this large is not one.
export const MAX_IMPORT_BYTES = 1_000_000;

/**
 * Allowed ranges, in the units the plan stores (0.05 is 5%). The one table:
 * `sanitise` clamps to it on every load, and the form takes its min/max
 * attributes from it, so the page can never accept a value that a reload
 * would silently change.
 */
export const BOUNDS = {
  realReturn: [0, 0.20],
  brokerageRealReturn: [0, 0.20],
  cashRealReturn: [-0.20, 0.20],
  retirementCashReserve: [0, 1e9],
  swr: [0.005, 0.10],
  spendingGrowth: [0, 0.05],
  inflation: [0, 0.15],
  potsCountedShare: [0, 1],
  stateCountedShare: [0, 1],
  statePensionEarlyYears: [0, 5],
  bufferYears: [0, 10],
  pensionLumpSumInvestedShare: [0, 1],
  planToAge: [75, 110],
  emergencyFundMonths: [0, 36],
  transactionCostRate: [0, 0.20],
  childCostsEndYear: [RATES.year, 2200],
  termYears: [1, RATES.mortgage.maxTermYears],
  mortgageRate: [0, 1],
  monthsAway: [0, 600],
  birthYear: [1900, RATES.year],
  pillar1Units: [0, 200],
  serviceYears: [0, 80],
  pillar3FirstContributionYear: [1998, RATES.year],
  fundPensionYears: FUND_YEAR_RANGE,
  healthCoverageFromYear: [1900, 2200],
};

export const blankPerson = (name) => ({
  name, birthYear: 1990,
  income: { grossMonthly: 0, netMonthly: null, otherNetMonthly: 0 },
  assets: {
    cash: 0, investmentAccount: 0, investmentAccountContributions: 0,
    brokerage: 0, brokerageCostBasis: 0,
    pillar2: 0, pillar3: 0, crypto: 0, cryptoCostBasis: 0,
  },
  pillar3Annual: 0, allocationShare: 1, investmentDestination: 'investmentAccount',
  pillar1Units: null,
  yearsWorkedEstonia: null,
  yearsWorkedEuEea: 0,
  nationalPensionEligible: false,
  pillar3FirstContributionYear: null,
  fundPensionYears: null, pillar3PayoutYears: null,
  lifeInsurance: false, lifeInsuranceMonthly: 0,
  healthInsurance: false, healthInsuranceMonthly: RATES.healthInsurance.voluntaryMonthly,
  healthCoveredAfterFi: false,
  healthCoverageFromYear: null,
});

const baseState = (over = {}) => ({
  version: VERSION,
  excludeCrypto: true,
  household: {
    hasDependents: false,
    spending: { housing: 0, childCosts: 0, other: 0, buffer: 0 },
    rentalIncomeNetMonthly: 0,
    property: null,
  },
  persons: [blankPerson('You')],
  assumptions: {
    realReturn: DEFAULTS.realReturn,
    brokerageRealReturn: DEFAULTS.realReturn,
    cashRealReturn: DEFAULTS.cashRealReturn,
    retirementCashReserve: DEFAULTS.retirementCashReserve,
    swr: DEFAULTS.swr,
    spendingGrowth: DEFAULTS.spendingGrowth,
    inflation: DEFAULTS.inflation,
    potsCountedShare: DEFAULTS.potsCountedShare,
    stateCountedShare: DEFAULTS.stateCountedShare,
    statePensionEarlyYears: DEFAULTS.statePensionEarlyYears,
    bufferYears: DEFAULTS.bufferYears,
    portfolioEnd: DEFAULTS.portfolioEnd,
    pensionPolicy: DEFAULTS.pensionPolicy,
    pillarDrawAge: DEFAULTS.pillarDrawAge,
    pillarPayout: DEFAULTS.pillarPayout,
    pensionLumpSumInvestedShare: 0,
    planToAge: DEFAULTS.planToAge,
  },
  ...over,
});

export const blankState = () => baseState();

/** A fictional Estonian example, so the tool can be seen working before any
 *  figures are entered. Values are synthetic and do not represent a person. */
export const exampleState = () => baseState({
  household: {
    hasDependents: true,
    spending: { housing: 600, childCosts: 180, other: 900, buffer: 120 },
    rentalIncomeNetMonthly: 0,
    property: null,
  },
  persons: [{
    ...blankPerson('You'),
    income: { grossMonthly: 3000, netMonthly: null, otherNetMonthly: 0 },
    // Illustrative records only, not official entitlements or a recommended
    // withdrawal duration. Real plans must use the person's own records.
    pillar1Units: 15,
    yearsWorkedEstonia: 12,
    pillar3FirstContributionYear: 2022,
    fundPensionYears: 25,
    assets: {
      cash: 10000, investmentAccount: 6000, investmentAccountContributions: 6000,
      brokerage: 0, brokerageCostBasis: 0,
      pillar2: 12000, pillar3: 3000, crypto: 0, cryptoCostBasis: 0,
    },
  }],
});

// ------------------------------------------------------------- share links

// The payload rides in the URL fragment rather than a query string: fragments
// are never transmitted to the server, so a shared plan stays between the
// people holding the link even on hosted deployments.

export function encodeState(s) {
  const bytes = new TextEncoder().encode(JSON.stringify(s));
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeState(str) {
  if (str.length > Math.ceil(MAX_IMPORT_BYTES * 4 / 3)) throw new Error('Shared plan is too large');
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

// ---------------------------------------------------------------- sanitise

/** A finite number, or the fallback. Rejects null, NaN and Infinity alike - the
 *  engine multiplies these, and one bad value turns every derived figure into
 *  NaN with no clue where it came from.
 *
 *  A numeric *string* is accepted and converted: hand-edited files and older
 *  exports both contain them, and silently reading "500000" as zero would be a
 *  worse failure than refusing the file outright. */
const num = (v, fallback = 0) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
};
const bool = (v, fallback = false) => {
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'true') return true;
  if (v === 0 || v === '0' || v === 'false' || v == null) return false;
  return fallback;
};
const bounded = (v, lo, hi, fallback) => Math.min(hi, Math.max(lo, num(v, fallback)));
const inBounds = (v, key, fallback) => bounded(v, BOUNDS[key][0], BOUNDS[key][1], fallback);

/** A copy holding only `keys`, in that order. Rebuilding rather than deleting
 *  means a hand-edited file cannot smuggle extra fields into storage, and the
 *  saved shape stays the one this file describes. */
const pickKeys = (o, keys) => {
  const out = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
};

const NUMERIC_ASSETS = [
  'cash', 'investmentAccount', 'investmentAccountContributions',
  'brokerage', 'brokerageCostBasis',
  'pillar2', 'pillar3', 'crypto',
  'cryptoCostBasis',
];
const SPEND_KEYS = ['housing', 'childCosts', 'other', 'buffer'];
const POLICIES = ['ignore', 'ownPots', 'all'];
const PORTFOLIO_ENDS = ['perpetual', 'drawdown'];
const DRAW_AGES = ['unlock', 'statePension'];
const INCOME_KEYS = ['grossMonthly', 'netMonthly', 'otherNetMonthly'];
const PURCHASE_KEYS = [
  'price', 'deposit', 'termYears', 'rate', 'runningCostsMonthly', 'movingCosts',
  'equityShare', 'resetMonths', 'resetRate', 'monthsAway', 'otherDebtMonthly', 'otherDebtMonths', 'collateralValue', 'paidBy',
];
const PERSON_KEYS = [...Object.keys(blankPerson('')), 'pillar2Rate',
  'pauseAfterMonths', 'pauseMonths', 'accountReturn', 'brokerageReturn', 'managementFee', 'monthlyFee'];
const ASSUMPTION_KEYS = [
  ...Object.keys(baseState().assumptions), 'emergencyFundMonths', 'transactionCostRate',
];
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function invalidDuration(s) {
  return s.persons.some(p => ['fundPensionYears', 'pillar3PayoutYears'].some(key =>
    p[key] != null && !validFundYears(num(p[key], NaN))));
}

// A missing record is allowed. A fabricated zero or date can unlock income.
export function invalidPensionRecord(s) {
  const outside = (value, key) => {
    if (value == null) return false;
    const n = num(value, NaN);
    const [min, max] = BOUNDS[key];
    return !(n >= min && n <= max) ||
      (key === 'pillar3FirstContributionYear' && !Number.isInteger(n));
  };
  return s.persons.some(p => outside(p.pillar1Units, 'pillar1Units') ||
    outside(p.yearsWorkedEstonia, 'serviceYears') || outside(p.yearsWorkedEuEea, 'serviceYears') ||
    outside(p.pillar3FirstContributionYear, 'pillar3FirstContributionYear'));
}

// Only inspect known numeric fields. Names and ignored metadata may be numeric strings.
export function amountsInRange(s) {
  const valid = (obj, keys) => keys.every(k => obj?.[k] == null ||
    Math.abs(num(obj[k], NaN)) <= MAX_AMOUNT);
  const h = s.household;
  return valid(h, ['fixedSavingMonthly', 'rentalIncomeNetMonthly']) &&
    valid(h.spending, SPEND_KEYS) &&
    valid(h.property?.purchase, ['price', 'deposit', 'runningCostsMonthly', 'movingCosts',
      'otherDebtMonthly', 'collateralValue']) &&
    s.persons.every(p => valid(p, ['monthlyFee', 'pillar3Annual', 'lifeInsuranceMonthly', 'healthInsuranceMonthly']) &&
      valid(p.income, INCOME_KEYS) && valid(p.assets, NUMERIC_ASSETS));
}

// Validate replacement plans before applying defaults. The live form can
// contain temporarily empty fields. A file with missing sections cannot.
export function readPlan(s) {
  const numeric = v => Number.isFinite(num(v, NaN));
  const section = (obj, keys) => isRecord(obj) &&
    keys.some(k => numeric(obj[k])) &&
    keys.every(k => obj[k] == null || numeric(obj[k]));
  if (!isRecord(s) || !Array.isArray(s.persons) || !s.persons.length ||
      s.persons.length > MAX_PERSONS || !section(s.household?.spending, SPEND_KEYS) ||
      !isRecord(s.assumptions) || !['realReturn', 'swr', 'planToAge'].every(k => numeric(s.assumptions[k])) ||
      (s.version != null && !Number.isInteger(num(s.version, NaN)))) return null;
  for (const p of s.persons) {
    if (!isRecord(p) || !numeric(p.birthYear) || !section(p.income, INCOME_KEYS) ||
        !section(p.assets, NUMERIC_ASSETS)) return null;
  }
  const property = s.household.property;
  if (property != null && !isRecord(property)) return null;
  if (property?.purchase != null && (!isRecord(property.purchase) ||
      !['price', 'deposit', 'monthsAway', 'rate', 'termYears'].every(k => numeric(property.purchase[k])))) return null;
  return amountsInRange(s) ? sanitise(s) : null;
}

/**
 * Accept only a shape the engine can actually handle.
 *
 * Returns null for anything unrecoverable, and a repaired object otherwise.
 * The result is rebuilt from the known keys only, so anything this file does
 * not describe is dropped. It also mutates the input on the way, so callers
 * should keep the return value and not the original.
 */
export function sanitise(s) {
  if (!isRecord(s)) return null;
  if (!Array.isArray(s.persons) || !s.persons.length) return null;
  if (!s.persons.every(isRecord) || !isRecord(s.household) || invalidDuration(s) || invalidPensionRecord(s)) return null;

  if (s.persons.length > MAX_PERSONS) s.persons = s.persons.slice(0, MAX_PERSONS);
  const incomingVersion = num(s.version, 1);
  if (incomingVersion > VERSION) return null;
  s.version = VERSION;
  s.excludeCrypto = s.excludeCrypto === undefined ? true : bool(s.excludeCrypto);
  if (s.currentYear !== undefined) s.currentYear = Math.round(bounded(s.currentYear, 1900, 2200, RATES.year));

  const h = s.household;
  if (s.persons.length === 2 && [0, 1].includes(h.fixedSavingFor)) {
    h.fixedSavingMonthly = Math.max(0, num(h.fixedSavingMonthly));
  } else {
    delete h.fixedSavingFor;
    delete h.fixedSavingMonthly;
  }
  h.hasDependents = bool(h.hasDependents);
  h.lifeInsurance = bool(h.lifeInsurance);
  h.spending = isRecord(h.spending) ? h.spending : {};
  for (const k of SPEND_KEYS) h.spending[k] = Math.max(0, num(h.spending[k]));
  h.spending.childCostsEndYear = h.spending.childCostsEndYear == null ? null
    : inBounds(h.spending.childCostsEndYear, 'childCostsEndYear', RATES.year + 18);
  h.spending = pickKeys(h.spending, [...SPEND_KEYS, 'childCostsEndYear']);
  h.rentalIncomeNetMonthly = num(h.rentalIncomeNetMonthly);

  const buy = h.property?.purchase;
  if (isRecord(buy)) {
    buy.price = Math.max(0, num(buy.price));
    buy.deposit = Math.max(0, num(buy.deposit));
    buy.deposit = Math.min(buy.deposit, buy.price);
    buy.termYears = inBounds(buy.termYears, 'termYears', RATES.mortgage.maxTermYears);
    if (s.persons.length === 2 && buy.equityShare != null)
      buy.equityShare = bounded(buy.equityShare, 0, 1, .5);
    else delete buy.equityShare;
    if (buy.resetMonths != null) buy.resetMonths = Math.round(inBounds(buy.resetMonths, 'monthsAway', 0));
    if (buy.resetRate != null) buy.resetRate = inBounds(buy.resetRate, 'mortgageRate', 0);
    buy.rate = inBounds(buy.rate, 'mortgageRate', 0.04);
    buy.runningCostsMonthly = Math.max(0, num(buy.runningCostsMonthly));
    buy.movingCosts = Math.max(0, num(buy.movingCosts));
    buy.monthsAway = inBounds(buy.monthsAway, 'monthsAway', 0);
    buy.otherDebtMonthly = Math.max(0, num(buy.otherDebtMonthly));
    if (buy.otherDebtMonths != null) buy.otherDebtMonths = inBounds(buy.otherDebtMonths, 'monthsAway', 0);
    if (buy.collateralValue == null) delete buy.collateralValue;
    else buy.collateralValue = Math.max(0, num(buy.collateralValue, buy.price));
    // Anything that is not a valid person index means "split it between them".
    if (typeof buy.paidBy !== 'number' || !s.persons[buy.paidBy]) buy.paidBy = 'proportional';
    h.property = { purchase: pickKeys(buy, PURCHASE_KEYS) };
  } else {
    h.property = null;
  }

  s.persons.forEach((p, i) => {
    // Capped by characters, not UTF-16 units, so an emoji is never cut in half.
    p.name = typeof p.name === 'string' && p.name.trim()
      ? Array.from(p.name).slice(0, MAX_NAME_LENGTH).join('') : (i ? 'Partner' : 'You');
    p.birthYear = Math.round(inBounds(p.birthYear, 'birthYear', 1990));
    p.income = isRecord(p.income) ? p.income : {};
    for (const key of ['pauseAfterMonths', 'pauseMonths'])
      if (p[key] != null) p[key] = Math.round(inBounds(p[key], 'monthsAway', 0));
    for (const key of ['accountReturn', 'brokerageReturn', 'managementFee'])
      if (p[key] != null) p[key] = inBounds(p[key], 'realReturn', 0);
    if (p.monthlyFee != null) p.monthlyFee = Math.max(0, num(p.monthlyFee));
    p.income.grossMonthly = Math.max(0, num(p.income.grossMonthly));
    p.income.netMonthly = p.income.netMonthly == null ? null
      : Math.max(0, num(p.income.netMonthly));
    p.income.otherNetMonthly = num(p.income.otherNetMonthly);
    p.income = pickKeys(p.income, INCOME_KEYS);
    p.assets = isRecord(p.assets) ? p.assets : {};
    for (const k of NUMERIC_ASSETS) p.assets[k] = Math.max(0, num(p.assets[k]));
    // Losses do not reduce recorded acquisition costs or unused investment-
    // account contribution allowance. Preserve these independently of value.
    p.assets.cryptoMicaEligible = bool(p.assets.cryptoMicaEligible);
    p.assets = pickKeys(p.assets, [...NUMERIC_ASSETS, 'cryptoMicaEligible']);
    // Only the three statutory rates exist; anything else would be rejected by
    // the pension registry, so it cannot be modelled honestly.
    p.pillar2Rate = RATES.pillar2.employeeRates.includes(p.pillar2Rate)
      ? p.pillar2Rate : RATES.pillar2.employeeRates[0];
    p.pillar3Annual = Math.max(0, num(p.pillar3Annual));
    // A career-start age is too vague. Service years, unlike pension coefficient
    // units, are retained because they answer the statutory 15-year eligibility test.
    delete p.careerStartAge;
    // Accrued coefficient units, from the SKA portal. null means "not known".
    p.pillar1Units = p.pillar1Units == null ? null : Number(p.pillar1Units);
    p.yearsWorkedEstonia = p.yearsWorkedEstonia == null ? null : Number(p.yearsWorkedEstonia);
    p.yearsWorkedEuEea = Number(p.yearsWorkedEuEea ?? 0);
    p.nationalPensionEligible = bool(p.nationalPensionEligible);
    p.pillar3FirstContributionYear = p.pillar3FirstContributionYear == null ? null
      : Number(p.pillar3FirstContributionYear);
    delete p.annuityMonthlyQuote; // Removed insurer quotes never become fund income.
    p.pillar3PayoutYears = p.pillar3PayoutYears == null ? null : Number(p.pillar3PayoutYears);
    p.fundPensionYears = p.fundPensionYears == null ? null : Number(p.fundPensionYears);
    p.lifeInsurance = bool(p.lifeInsurance);
    p.lifeInsuranceMonthly = Math.max(0, num(p.lifeInsuranceMonthly));
    p.healthInsurance = bool(p.healthInsurance);
    p.healthCoveredAfterFi = bool(p.healthCoveredAfterFi);
    p.healthCoverageFromYear = p.healthCoverageFromYear == null || p.healthCoverageFromYear === ''
      ? null : (Number.isFinite(Number(p.healthCoverageFromYear)) &&
          Number(p.healthCoverageFromYear) >= BOUNDS.healthCoverageFromYear[0] &&
          Number(p.healthCoverageFromYear) <= BOUNDS.healthCoverageFromYear[1]
        ? Number(p.healthCoverageFromYear) : null);
    p.healthInsuranceMonthly = Math.max(0,
      num(p.healthInsuranceMonthly, RATES.healthInsurance.voluntaryMonthly));
    p.allocationShare = bounded(p.allocationShare, 0, 1, 1 / s.persons.length);
    p.investmentDestination = p.investmentDestination === 'brokerage' ? 'brokerage' : 'investmentAccount';
  });

  // Shares must be a partition, or the per-person figures stop adding up to the
  // household. A single person always owns all of it.
  if (s.persons.length === 1) {
    s.persons[0].allocationShare = 1;
  } else {
    const sum = s.persons.reduce((x, p) => x + p.allocationShare, 0);
    s.persons.forEach((p) => { p.allocationShare = sum > 0 ? p.allocationShare / sum : 0.5; });
  }

  const a = isRecord(s.assumptions) ? s.assumptions : {};
  a.realReturn = inBounds(a.realReturn, 'realReturn', DEFAULTS.realReturn);
  a.brokerageRealReturn = inBounds(a.brokerageRealReturn, 'brokerageRealReturn', DEFAULTS.realReturn);
  a.cashRealReturn = inBounds(a.cashRealReturn, 'cashRealReturn', DEFAULTS.cashRealReturn);
  a.retirementCashReserve = inBounds(a.retirementCashReserve, 'retirementCashReserve', DEFAULTS.retirementCashReserve);
  a.swr = inBounds(a.swr, 'swr', DEFAULTS.swr);
  a.spendingGrowth = inBounds(a.spendingGrowth, 'spendingGrowth', DEFAULTS.spendingGrowth);
  a.inflation = inBounds(a.inflation, 'inflation', DEFAULTS.inflation);
  a.potsCountedShare = inBounds(a.potsCountedShare, 'potsCountedShare', DEFAULTS.potsCountedShare);
  a.stateCountedShare = inBounds(a.stateCountedShare, 'stateCountedShare', DEFAULTS.stateCountedShare);
  a.statePensionEarlyYears = Math.round(
    inBounds(a.statePensionEarlyYears, 'statePensionEarlyYears', DEFAULTS.statePensionEarlyYears));
  a.bufferYears = inBounds(a.bufferYears, 'bufferYears', DEFAULTS.bufferYears);
  a.pensionPolicy = POLICIES.includes(a.pensionPolicy) ? a.pensionPolicy : DEFAULTS.pensionPolicy;
  a.portfolioEnd = PORTFOLIO_ENDS.includes(a.portfolioEnd) ? a.portfolioEnd : DEFAULTS.portfolioEnd;
  a.pillarDrawAge = DRAW_AGES.includes(a.pillarDrawAge) ? a.pillarDrawAge : DEFAULTS.pillarDrawAge;
  a.pillarPayout = a.pillarPayout === 'lumpSum' ? 'lumpSum' : 'fundPension';
  a.pensionLumpSumInvestedShare = inBounds(a.pensionLumpSumInvestedShare, 'pensionLumpSumInvestedShare', 0);
  a.planToAge = Math.ceil(inBounds(a.planToAge, 'planToAge', DEFAULTS.planToAge));
  a.emergencyFundMonths = inBounds(a.emergencyFundMonths, 'emergencyFundMonths', DEFAULTS.emergencyFundMonths);
  a.transactionCostRate = inBounds(a.transactionCostRate, 'transactionCostRate', DEFAULTS.transactionCostRate);
  s.assumptions = pickKeys(a, ASSUMPTION_KEYS);
  s.persons = s.persons.map((p) => pickKeys(p, PERSON_KEYS));
  s.household = pickKeys(h, ['hasDependents', 'lifeInsurance', 'spending', 'rentalIncomeNetMonthly',
    'property', 'fixedSavingFor', 'fixedSavingMonthly']);

  return pickKeys(s, ['version', 'excludeCrypto', 'currentYear', 'household', 'persons', 'assumptions']);
}
