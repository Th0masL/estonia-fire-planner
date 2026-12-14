// Form handling, persistence and rendering. All state lives in the browser:
// localStorage for convenience, a JSON file for portability. Nothing is sent
// anywhere, which is why the page can reasonably ask for real numbers.

import { simulate } from './calc.js';
import { actionPlan } from './rules.js';
import { RATES, DEFAULTS, ruleYearStatus } from './rates.js';
import {
  MAX_PERSONS, STORAGE_KEY, BACKUP_KEY, HASH_KEY, BOUNDS, MAX_NAME_LENGTH, MAX_IMPORT_BYTES,
  blankPerson, blankState, exampleState, encodeState, decodeState, readPlan, amountsInRange, invalidDuration, invalidPensionRecord, sanitise,
} from './state.js';
import { MAX_AMOUNT, eur, pct, pct1, escapeHtml, mortgageRatio, fundingGap } from './format.js';
import { infoBtn, infoRow, infoNote, bindExplain } from './explain.js';

const $ = (id) => document.getElementById(id);

/** "7 years 4 months" - how anyone waiting for a date actually measures it. */
function countdown(years) {
  if (!Number.isFinite(years)) return 'never';
  const months = Math.round(years * 12);
  if (months <= 0) return 'already there';
  const y = Math.floor(months / 12);
  const m = months % 12;
  const yPart = y ? `${y} year${y === 1 ? '' : 's'}` : '';
  const mPart = m ? `${m} month${m === 1 ? '' : 's'}` : '';
  return [yPart, mPart].filter(Boolean).join(' ');
}


// Each finding names the guide page that explains it.
const GUIDE = {
  'health-insurance': ['guide/health-insurance.html', 'Health insurance'],
  household:          ['guide/household.html', 'Household & children'],
  property:           ['guide/property.html', 'Buying a home'],
  pensions:           ['guide/pensions.html', 'Pension pillars'],
  portfolio:          ['guide/portfolio.html', 'Building the portfolio'],
  protection:         ['guide/protection.html', 'Account protection'],
  basics:             ['guide/fire-basics.html', 'FIRE basics'],
};

/** A plan handed over in the URL fragment. Sanitised like any other input:
 *  it is a string a stranger can edit. */
function fromHash() {
  const h = location.hash.slice(1);
  if (!h.startsWith(HASH_KEY)) return null;
  try {
    const next = readPlan(decodeState(h.slice(HASH_KEY.length)));
    if (next) return next;
  } catch { /* Report malformed payloads without replacing the current plan. */ }
  throw new Error('Could not read the shared plan. Your existing plan has been kept.');
}

let storedSnapshot = null;
let storagePaused = false;
function pauseStorage(message) {
  storagePaused = true;
  clearShare();
  $('storageWarning').hidden = false;
  $('storageWarning').textContent = message + ' Automatic saving is paused. Export any edits before reloading.';
}

function load() {
  try {
    storedSnapshot = localStorage.getItem(STORAGE_KEY);
    if (storedSnapshot === null) return null;
    const plan = readPlan(JSON.parse(storedSnapshot));
    if (plan) return plan;
  } catch { /* Leave unreadable or newer data untouched. */ }
  pauseStorage('Could not read the saved plan.');
  return null;
}

// Do not overwrite another tab's newer plan, even if its storage event is pending.
function canSave() {
  if (storagePaused) return false;
  try {
    if (localStorage.getItem(STORAGE_KEY) === storedSnapshot) return true;
    pauseStorage('Another tab changed or deleted the saved plan.');
  } catch { pauseStorage('Browser storage unavailable.'); }
  return false;
}
addEventListener('storage', event => {
  if (event.key === STORAGE_KEY || event.key === null) canSave();
});
function clearShare() {
  $('shareBox').hidden = true;
  $('shareUrl').value = '';
}

function hasInvalidAmount() {
  return invalidDuration(state) || invalidPensionRecord(state) || !amountsInRange(state) || Array.from(document.querySelectorAll('#inputs input[type="number"]'))
    .some(el => !el.closest('[hidden]') && el.validity.badInput);
}

function save() {
  clearShare();
  if (hasInvalidAmount() || !canSave()) return;
  try {
    const snapshot = canonicalPlan(state);
    localStorage.setItem(STORAGE_KEY, snapshot);
    storedSnapshot = snapshot;
  } catch { $('storageWarning').hidden = false; }
}

let shared = null, sharedError = null;
try { shared = fromHash(); } catch (e) { sharedError = e.message; }
let state = load() || blankState();

// ------------------------------------------------------------ previous plan

// Import, Example, Clear, Remove and a share link all replace what is here.
// The plan they replace is kept - in storage when it can be, and in memory
// always, since storage may be blocked - so the flash can offer Undo.
let previousPlan = null;

/** What the plan looks like once it has been through a reload. Comparing two
 *  plans in this form ignores differences a reload would erase anyway. */
const canonicalPlan = (s) => JSON.stringify(sanitise(JSON.parse(JSON.stringify(s))));
const isEmptyPlan = (s) => canonicalPlan(s) === canonicalPlan(blankState());

/** Keep the current plan before replacing it. Returns false when there was
 *  nothing worth keeping - an empty form - so there is nothing to undo, and an
 *  older backup is not overwritten with a blank one. */
function keepPrevious() {
  let prior = state;
  if (hasInvalidAmount()) {
    // An unfinished edit cannot be restored. Keep the last valid save instead.
    if (!storedSnapshot) return false;
    try { prior = readPlan(JSON.parse(storedSnapshot)); } catch { return false; }
  }
  if (!prior || isEmptyPlan(prior)) return false;
  previousPlan = canonicalPlan(prior);
  if (!canSave()) return true;
  try { localStorage.setItem(BACKUP_KEY, previousPlan); } catch { $('storageWarning').hidden = false; }
  return true;
}

function undoReplace() {
  let raw = previousPlan;
  if (raw == null) try { raw = localStorage.getItem(BACKUP_KEY); } catch {}
  let back = null;
  try { back = raw ? sanitise(JSON.parse(raw)) : null; } catch {}
  if (!back) { flash('There is no previous plan to go back to.', false); return; }
  // Swap rather than discard, so the plan being undone is not lost either.
  keepPrevious();
  state = back;
  stateToForm(); save(); render();
  flash('Restored the previous plan.');
}

/** Replace the whole plan, keeping the old one for Undo. */
function replacePlan(next, message) {
  const kept = keepPrevious();
  state = next;
  stateToForm(); save(); render();
  flash(message, true, kept ? undoReplace : null);
}

// ------------------------------------------------------------------ people UI

function renderPeople() {
  const wrap = $('people');
  wrap.innerHTML = '';
  state.persons.forEach((p, i) => {
    const card = document.createElement('div');
    card.className = 'person';
    card.innerHTML = `
      <div class="person-head">
        <label class="pname-field">Name<input class="pname" maxlength="${MAX_NAME_LENGTH}" data-i="${i}" data-k="name"></label>
        <label class="byear">Born<input type="number" ${fieldRange('birthYear')} step="1" data-i="${i}" data-k="birthYear" value="${p.birthYear}"></label>
        ${state.persons.length > 1 ? `<button type="button" class="btn btn-quiet rm" data-i="${i}" aria-label="Remove ${escapeHtml(p.name)}">Remove</button>` : ''}
      </div>

      <p class="sub">Income</p>
      <div class="grid">
        <label>Gross salary <span class="u">€/mo</span><input type="number" min="0" step="100" data-i="${i}" data-k="income.grossMonthly" value="${p.income.grossMonthly}"></label>
        <label>Net salary <span class="u">€/mo, optional</span><input type="number" min="0" step="100" data-i="${i}" data-k="income.netMonthly" value="${p.income.netMonthly ?? ''}"></label>
      </div>
      <p class="hint" id="netHint${i}"></p>
      <p class="hint">Pillar II employee rate used for this person: ${pct(p.pillar2Rate ?? RATES.pillar2.employeeRates[0])} of gross salary. Entering net pay does not change this rate.</p>
      <details ${p.pauseMonths || p.managementFee || p.monthlyFee || p.accountReturn != null || p.brokerageReturn != null ? 'open' : ''}>
        <summary>Salary break, returns and fees</summary>
        <div class="grid">
          <label>Break starts after <span class="u">months from now</span><input type="number" ${fieldRange('monthsAway')} data-i="${i}" data-k="pauseAfterMonths" value="${p.pauseAfterMonths ?? ''}" placeholder="0"></label>
          <label>Break duration <span class="u">months</span><input type="number" ${fieldRange('monthsAway')} data-i="${i}" data-k="pauseMonths" value="${p.pauseMonths ?? ''}" placeholder="0"></label>
        </div>
        <p class="hint">A break pauses salary, modeled pension contributions, service and refunds.
          Other income and insurance costs continue. Pay resumes at the same rate. No benefits are assumed.</p>
        <div class="grid">
          ${[['accountReturn', 'Investment account'], ['brokerageReturn', 'Brokerage and crypto'], ['managementFee', 'Extra management fee']].map(([key,label]) =>
            `<label>${label} <span class="u">%/year</span><input type="number" ${fieldRange('realReturn', 100)} step="0.01" data-percent data-i="${i}" data-k="${key}" value="${p[key] == null ? '' : percentInput(p[key])}" placeholder="${key === 'managementFee' ? '0' : 'Use household rate'}"></label>`).join('')}
          <label>Trading fee <span class="u">€/month invested</span><input type="number" min="0" step="0.01" data-i="${i}" data-k="monthlyFee" value="${p.monthlyFee ?? ''}" placeholder="0"></label>
        </div>
        <p class="hint">Optional real returns override the household rates for accessible investments.
          Enter only fees missing from those returns. The annual fee applies to these investments,
          including in market shocks. A fixed target includes only the amount invested. The fee comes from the same surplus before deposit, capped at
          the amount allocated. Cash and pensions keep their household rates.</p>
      </details>

      <p class="sub">Counted toward FI ${infoBtn('counted-in')}</p>
      ${infoNote('counted-in', `Money you could spend tomorrow, and the only money the FI target is
        built from. <strong>Cash</strong> means accounts outside the investment-account wrapper — note that deposit
        protection is ${eur(RATES.protection.depositGuarantee)} per person per bank, so a large
        balance in one place is uninsured above that. <strong>Investment account</strong> means an
        Estonian declared <em>investeerimiskonto</em>. Tax is deferred until withdrawals exceed
        the unused contribution allowance; the simulator tracks that allowance and reserves tax
        on taxable withdrawals. Include all wrapper value here, not again under Cash; this model
        treats wrapper holdings as invested at the entered return. Enter the remaining allowance after
        prior reportable withdrawals, not lifetime deposits. It can exceed current value after losses.
        Enter what each person holds in their own name — it decides who owns what at FI.`)}
      <div class="grid">
        <label>Cash <span class="u">€</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.cash" value="${p.assets.cash}"></label>
        <label>Investment account <span class="u">€</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.investmentAccount" value="${p.assets.investmentAccount}"></label>
        <label>Investment-account unused contribution allowance <span class="u">€ remaining after prior withdrawals</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.investmentAccountContributions" value="${p.assets.investmentAccountContributions ?? 0}"></label>
        <label>Future investments go to<select data-i="${i}" data-k="investmentDestination"><option value="investmentAccount" ${p.investmentDestination !== 'brokerage' ? 'selected' : ''}>Investment account</option><option value="brokerage" ${p.investmentDestination === 'brokerage' ? 'selected' : ''}>Ordinary brokerage</option></select></label>
        <label>Ordinary brokerage account <span class="u">€</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.brokerage" value="${p.assets.brokerage ?? 0}"></label>
        <label>Brokerage cost basis <span class="u">€</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.brokerageCostBasis" value="${p.assets.brokerageCostBasis ?? 0}"></label>
      </div>

      <p class="hint">Use the remaining contribution allowance from your records, not lifetime
        deposits. New investment-account savings increase that allowance; market gains do not.
        Future-investment destination does not move existing holdings.</p>

      <p class="sub">Pensions and crypto ${infoBtn('counted-out')}</p>
      ${infoNote('counted-out', `Pension balances are separate from accessible savings. The selected pension policy
        controls whether future payments count. Pillar III allows earlier withdrawals subject to tax.
        The model excludes early taxable exits. Use the crypto checkbox to include or exclude crypto.`)}
      <div class="grid">
        <label>Pillar II balance <span class="u">€</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.pillar2" value="${p.assets.pillar2}"></label>
        <label>Pillar III balance <span class="u">€</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.pillar3" value="${p.assets.pillar3}"></label>
        <label>Crypto <span class="u">€</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.crypto" value="${p.assets.crypto}"></label>
        <label>Crypto cost basis <span class="u">€; used if crypto is counted</span><input type="number" min="0" step="1000" data-i="${i}" data-k="assets.cryptoCostBasis" value="${p.assets.cryptoCostBasis ?? 0}"></label>
        <label><input type="checkbox" data-i="${i}" data-k="assets.cryptoMicaEligible" ${p.assets.cryptoMicaEligible ? 'checked' : ''}> MiCA-provider financial-asset treatment confirmed</label>
      </div>
      <p class="sub">Paying into pensions ${infoBtn('paying-in')}</p>
      ${infoNote('paying-in', `<strong>Pillar III contributions</strong> are money out, not income:
        they reduce accessible savings and may qualify for an income tax refund. The full payment is invested;
        the salary-only refund estimate excludes other income and deductions. The allowance is
        the lower of ${pct(RATES.pillar3.maxShareOfGross)} of gross and
        ${eur(RATES.pillar3.maxAnnual)}, it is per earner, and it cannot be transferred to a
        spouse.${state.assumptions.pensionPolicy === 'all' ? ` <br><br><strong>Pension units
        earned</strong> is what Pillar I has actually accrued so far, and it is the figure to use if
        you can get it: Sotsiaalkindlustusamet holds it, and it appears in the pension calculator on
        their self-service portal. A year at the average Estonian wage earns roughly 1.0 unit, less
        if you are in Pillar II, more on a higher salary.<br><br>It beats any estimate because it
        already accounts for the things an estimate cannot — years worked <em>outside</em> Estonia,
        which build no Estonian pension at all, months between jobs, and a salary that changed.
        <strong>Qualifying service and pension units are separate inputs.</strong> If either is
        missing, state-pension income is excluded; the planner does not reconstruct past units
        from years worked or today's salary.` : ''}`)}
      <div class="grid">
        <label>Pillar III contributions <span class="u">€/yr</span><input type="number" min="0" step="500" data-i="${i}" data-k="pillar3Annual" value="${p.pillar3Annual}"></label>
        <label>First Pillar III contribution <span class="u">year; access and tax rules depend on it</span><input type="number" ${fieldRange('pillar3FirstContributionYear')} step="1" data-i="${i}" data-k="pillar3FirstContributionYear" value="${p.pillar3FirstContributionYear ?? ''}"></label>
        <label ${state.assumptions.pensionPolicy === 'all' ? '' : 'hidden'}>Pension units earned ${infoBtn('pension-units')} <span class="u">from the state's own record</span><input type="number" ${fieldRange('pillar1Units')} step="0.1" data-i="${i}" data-k="pillar1Units" value="${p.pillar1Units ?? ''}"></label>
        <label ${state.assumptions.pensionPolicy === 'all' ? '' : 'hidden'}>Estonian pension service <span class="u">qualifying years already accrued, not calendar years worked</span><input type="number" ${fieldRange('serviceYears')} step="0.1" data-i="${i}" data-k="yearsWorkedEstonia" value="${p.yearsWorkedEstonia ?? ''}"></label>
        <label ${state.assumptions.pensionPolicy === 'all' ? '' : 'hidden'}>Other EU/EEA service <span class="u">years; official pro-rata result still required</span><input type="number" ${fieldRange('serviceYears')} step="0.1" data-i="${i}" data-k="yearsWorkedEuEea" value="${p.yearsWorkedEuEea ?? 0}"></label>
        <label ${state.assumptions.pensionPolicy === 'all' ? '' : 'hidden'}><input type="checkbox" data-i="${i}" data-k="nationalPensionEligible" ${p.nationalPensionEligible ? 'checked' : ''}> National-pension residence/foreign-pension conditions confirmed</label>
        <label ${state.assumptions.pensionPolicy === 'ignore' || state.assumptions.pillarPayout === 'lumpSum' ? 'hidden' : ''}>Official fund-pension duration <span class="u">years, from Pensionikeskus</span><input type="number" ${fieldRange('fundPensionYears')} step="1" data-i="${i}" data-k="fundPensionYears" value="${p.fundPensionYears ?? ''}"></label>
        <label ${state.assumptions.pensionPolicy === 'ignore' || state.assumptions.pillarPayout === 'lumpSum' ? 'hidden' : ''}>Pillar III duration override <span class="u">years, blank uses duration above</span><input type="number" ${fieldRange('fundPensionYears')} step="1" data-i="${i}" data-k="pillar3PayoutYears" value="${p.pillar3PayoutYears ?? ''}"></label>
      </div>
      ${infoNote('pension-units', `Your accrued Pillar I coefficient — what the state has actually
        recorded, rather than anything estimated from a career length.
        <br><br><strong>Future service is a salary-based estimate.</strong> A year below the
        annual minimum wage adds a proportional qualifying year; zero gross salary adds none,
        even with a net-income override. Employer minimum social-tax top-ups, state-paid
        contributions and special qualifying periods are not inferred. Check your official
        service record; this estimate is not an eligibility determination.
        <br><br><strong>Where to find it.</strong> Sign in to Sotsiaalkindlustusamet's self-service
        at <a href="https://iseteenindus.sotsiaalkindlustusamet.ee/" target="_blank"
        rel="noopener">iseteenindus.sotsiaalkindlustusamet.ee</a> with an ID-card, Mobile-ID or
        Smart-ID, and open the pension calculator there — it is pre-filled from your own record. It
        is also reachable through <a href="https://www.eesti.ee/et" target="_blank"
        rel="noopener">eesti.ee</a>.
        <br><br>It may be shown as three separate components — <em>staažiosak</em> for work before
        1999, <em>kindlustusosak</em> for 1999–2020, and <em>ühendosa</em> from 2021. They share one
        per-unit rate, so <strong>add the three together</strong> and enter the total.
        <br><br><strong>Mind the decimal.</strong> The law writes these coefficients to three
        decimal places — a year at the average wage is <em>1,000</em>, not one thousand — and the
        portal often shows them with the separator dropped. So a component displayed as
        <em>14620</em> means <strong>14.620</strong>. Divide by a thousand before entering, or the
        figure comes out a thousand times too large; a plausible total here is a couple of dozen,
        never tens of thousands.
        <br><br>For scale, a year at the average Estonian wage earns about 1.0 — less inside
        Pillar II, more on a higher salary. Leave it blank and nothing is counted as accrued
        yet — only the years you have still to work. There is deliberately no estimate from a
        career length: it would flatter anyone who worked outside Estonia, since only Estonian
        social tax builds an Estonian pension.`)}

      <p class="sub">Insurance ${infoBtn('insurance')}</p>
      ${infoNote('insurance', `Both are outgoings, so both come off what can be invested — leave
        them out of monthly spending or they count twice. Neither becomes an asset: they buy
        protection, not a balance.<br><br><strong>Term life cover</strong> should be on each adult
        whose income or unpaid work the household depends on, for at least the outstanding mortgage
        plus several years of spending. <strong>A voluntary health contract</strong> is what someone
        without employment needs, because Estonian cover follows social tax rather than residency —
        currently ${eur(RATES.healthInsurance.voluntaryMonthly)} a month, starting one month after
        signing, so a gap cannot be closed retroactively.`)}
      <div class="checks">
        <label><input type="checkbox" data-i="${i}" data-k="lifeInsurance" ${p.lifeInsurance ? 'checked' : ''}> Pays for term life cover</label>
        <label><input type="checkbox" data-i="${i}" data-k="healthInsurance" ${p.healthInsurance ? 'checked' : ''}> Pays for a voluntary health contract</label>
        <label><input type="checkbox" data-i="${i}" data-k="healthCoveredAfterFi" ${p.healthCoveredAfterFi ? 'checked' : ''}> Confirmed health cover throughout retirement, with no extra premium (for example S1)</label>
        <label class="coverage-date" ${p.healthCoveredAfterFi ? 'hidden' : ''}>Confirmed health-cover start year <span class="u">optional; no extra premium from this date</span><input type="number" ${fieldRange('healthCoverageFromYear')} step="1" data-i="${i}" data-k="healthCoverageFromYear" value="${p.healthCoverageFromYear ?? ''}"></label>
        <p class="hint">Leave the year blank unless an ongoing coverage route is confirmed.
          Pension age alone is not confirmation. Without a route, premiums continue through
          the planning horizon and remain in the perpetual-income target. Older plans now
          use this conservative assumption; confirm your coverage before changing it.</p>
      </div>
      <div class="grid" ${p.lifeInsurance || p.healthInsurance ? '' : 'hidden'}>
        <label ${p.lifeInsurance ? '' : 'hidden'}>Life cover <span class="u">€/mo</span><input type="number" min="0" step="5" data-i="${i}" data-k="lifeInsuranceMonthly" value="${p.lifeInsuranceMonthly ?? 0}"></label>
        <label ${p.healthInsurance ? '' : 'hidden'}>Health contract <span class="u">€/mo</span><input type="number" min="0" step="1" data-i="${i}" data-k="healthInsuranceMonthly" value="${p.healthInsuranceMonthly ?? RATES.healthInsurance.voluntaryMonthly}"></label>
      </div>
`;
    card.querySelector('.pname').value = p.name;
    wrap.appendChild(card);
  });

  updatePersonLabels();
  $('addPerson').hidden = state.persons.length > 1;
  $('allocWrap').hidden = state.persons.length < 2;
}

const allocationPercent = share => Number((share * 100).toPrecision(12));
function showAllocation() {
  $('allocOut').textContent = state.persons.map(p =>
    `${allocationPercent(p.allocationShare)}% ${p.name}`).join(' / ');
}

function updatePersonLabels() {
  // Every Remove button says whom it removes, and follows the name as it is typed.
  document.querySelectorAll('#people .rm').forEach((b) => {
    b.setAttribute('aria-label', `Remove ${state.persons[+b.dataset.i]?.name ?? ''}`);
  });

  // Who funds the house only needs asking when there is more than one person.
  const pb = $('paidByWrap'), sel = $('hPaidBy');
  pb.hidden = $('equityWrap').hidden = state.persons.length < 2;
  $('equityName').textContent = `Home equity for ${state.persons[0].name} (%) · rest to partner`;
  if (!pb.hidden) {
    const cur = state.household.property?.purchase?.paidBy ?? 'proportional';
    sel.replaceChildren(new Option('Both, by cash and investments', 'proportional'),
      ...state.persons.map((p, i) => new Option(p.name, String(i))));
    sel.value = String(cur);
  }

  if (state.persons.length === 2) {
    const owner = state.household.fixedSavingFor;
    $('allocMode').replaceChildren(new Option('Percentage split', 'percent'),
      ...state.persons.map((p, i) => new Option(`Fixed amount for ${p.name || 'Person ' + (i + 1)}`, String(i))));
    $('allocMode').value = owner == null ? 'percent' : String(owner);
    $('allocFixed').hidden = $('allocHelp').hidden = owner == null;
    $('allocPercent').hidden = owner != null;
    $('allocAmount').value = state.household.fixedSavingMonthly ?? '';
    $('alloc').value = allocationPercent(state.persons[0].allocationShare);
    showAllocation();
  }
}

function setDeep(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
  o[parts[parts.length - 1]] = value;
}

// ------------------------------------------------------------------- bounds

// Form fields whose range comes from BOUNDS, with the factor between the stored
// value and the one shown (percentages are stored as fractions).
const FIELD_BOUNDS = {
  aReturn: ['realReturn', 100], aBrokerageReturn: ['brokerageRealReturn', 100],
  aCashReturn: ['cashRealReturn', 100], aRetirementReserve: ['retirementCashReserve', 1],
  aSwr: ['swr', 100], aInflation: ['inflation', 100], aPlanToAge: ['planToAge', 1],
  aSpendGrowth: ['spendingGrowth', 100], aBufferYears: ['bufferYears', 1],
  aTransactionCosts: ['transactionCostRate', 100], aEmergencyMonths: ['emergencyFundMonths', 1],
  aPotsShare: ['potsCountedShare', 100], aStateShare: ['stateCountedShare', 100],
  aStateEarly: ['statePensionEarlyYears', 1], aLumpInvestedShare: ['pensionLumpSumInvestedShare', 100],
  sChildEnd: ['childCostsEndYear', 1], hTerm: ['termYears', 1], hRate: ['mortgageRate', 100],
  hResetMonths: ['monthsAway', 1], hResetRate: ['mortgageRate', 100],
  hMonths: ['monthsAway', 1], hDebtMonths: ['monthsAway', 1],
};
// toFixed trims float noise: 0.2 * 100 is 20.000000000000004.
const boundShown = (key, scale, end) => +(BOUNDS[key][end] * scale).toFixed(6);
/** min/max attributes for a person-card field, from the same table. */
const fieldRange = (key, scale = 1) => `min="${boundShown(key, scale, 0)}" max="${boundShown(key, scale, 1)}"`;

for (const [id, [key, scale]] of Object.entries(FIELD_BOUNDS)) {
  $(id).min = boundShown(key, scale, 0);
  $(id).max = boundShown(key, scale, 1);
}

/**
 * Mark every visible number field the plan cannot use as typed, the way the
 * pension calculator does. The engine runs on the sanitised plan, so an
 * out-of-range value is clamped exactly as a reload would clamp it - this says
 * so beside the field instead of leaving the result to change silently later.
 * Returns how many fields are out of range.
 */
function markRanges() {
  let bad = 0;
  document.querySelectorAll('#inputs input[type="number"]').forEach((el, n) => {
    const v = el.validity;
    const excessive = Math.abs(el.valueAsNumber) > MAX_AMOUNT && !v.rangeOverflow && !v.rangeUnderflow;
    const fractional = (el.id === 'aPlanToAge' || el.dataset.k === 'birthYear') &&
      el.value !== '' && !Number.isInteger(el.valueAsNumber) && !v.rangeUnderflow && !v.rangeOverflow;
    const duration = ['fundPensionYears', 'pillar3PayoutYears'].includes(el.dataset.k);
    const firstYear = el.dataset.k === 'pillar3FirstContributionYear';
    const out = !el.closest('[hidden]') && (((duration || firstYear) && v.stepMismatch) || excessive || fractional || v.rangeUnderflow || v.rangeOverflow || v.badInput);
    let note = el.nextElementSibling?.classList.contains('field-error') ? el.nextElementSibling : null;
    el.setAttribute('aria-invalid', String(!!out));
    if (!out) {
      if (note) { note.remove(); el.removeAttribute('aria-describedby'); }
      return;
    }
    bad++;
    if (!note) {
      note = document.createElement('span');
      note.className = 'field-error';
      note.id = el.id ? `${el.id}-error` : `field-error-${n}`;
      // Inside the label, so hidden from the field's name; it is announced
      // once, as the description.
      note.setAttribute('aria-hidden', 'true');
      el.after(note);
      el.setAttribute('aria-describedby', note.id);
    }
    if (duration || firstYear) {
      note.textContent = `Enter a whole number from ${el.min} to ${el.max}, or leave blank.`;
      return;
    }
    if (['pillar1Units', 'yearsWorkedEstonia', 'yearsWorkedEuEea'].includes(el.dataset.k)) {
      note.textContent = `Enter a number from ${el.min} to ${el.max}, or clear the field.`;
      return;
    }
    if (excessive) {
      note.textContent = 'Amount too large. Enter a smaller value.';
      return;
    }
    if (fractional) {
      const round = el.id === 'aPlanToAge' ? Math.ceil : Math.round;
      note.textContent = `Enter a whole year. The plan uses ${round(el.valueAsNumber)}.`;
      return;
    }
    const lo = el.min === '' ? null : +el.min, hi = el.max === '' ? null : +el.max;
    const allowed = lo != null && hi != null ? `between ${lo} and ${hi}`
      : lo != null ? `at least ${lo}` : `at most ${hi}`;
    const used = v.badInput ? 'Complete this number to resume calculation and saving'
      : el.dataset.k === 'healthCoverageFromYear' ? 'The plan ignores this year'
      : `The plan uses ${v.rangeUnderflow ? lo : hi}`;
    note.textContent = `Must be ${allowed}. ${used} until it is changed.`;
  });
  return bad;
}

/** When no FI date exists, name the input responsible if one stands out. */
function whyNoFi(sim, a, onTrack, badFields) {
  const why = [];
  if (sim.house?.firstGapMonth) {
    why.push(`Cash and investments first fall short in month ${sim.house.firstGapMonth}, before the purchase payment. Review income, spending and any unpaid break before estimating what is available for the home.`);
  } else if (sim.house?.fundingShortfall > 0) {
    why.push(`The home purchase is short by ${fundingGap(sim.house.fundingShortfall)} including the emergency reserve. Review the deposit, costs and purchase date.`);
  } else if (Number.isFinite(sim.fi.yearsSolved) && sim.fi.bufferYears) {
    const beyond = sim.currentYear + sim.fi.yearsSolved + sim.fi.bufferYears >= sim.timeline.planEndYear;
    why.push(`The plan works ${sim.fi.yearsSolved ? 'in ' + countdown(sim.fi.yearsSolved) : 'today'} before extra work. Adding ${sim.fi.bufferYears} ${sim.fi.bufferYears === 1 ? 'year' : 'years'} ${beyond ? 'reaches or passes the end of the plan' : 'leaves the later retirement date unfunded'}. Review “Work on past the FI date”.`);
  } else if (!sim.fi.bridging && a.spendingGrowth >= a.swr) {
    why.push(`<strong>Spending growth</strong> (${pct1(a.spendingGrowth)} a year) is at or above
      the <strong>withdrawal rate</strong> (${pct1(a.swr)}), so no portfolio of any size can hold
      the capital floor. Review the spending-growth assumption, or choose <em>Last until the planning age</em>.`);
  } else if (!onTrack && sim.income.incomeAfterMove <= 0) {
    why.push(`The modeled income and assets do not cover spending to age
      ${a.planToAge}. Check any salary breaks and the balances.`);
  } else if (!onTrack) {
    why.push(`The budget shows no surplus ${sim.house ? 'at purchase' : 'today'}. The projection includes later budget changes and found no funded date through age ${a.planToAge}.`);
  } else {
    why.push(`No tested date covered the full plan. A positive surplus today may still leave too little
      to cover later costs. Check the timing of expenses, pension income and investment returns.`);
  }
  if (badFields) {
    why.push(`${badFields === 1 ? 'One field is' : `${badFields} fields are`} outside the allowed
      range and marked in the form; the plan uses the nearest allowed value.`);
  }
  return why.join(' ');
}

/** Each person's official fund-pension duration, as entered. */
function payoutYearsText(persons) {
  return persons.filter(p => p.fundPayments.length).map(p => {
    const terms = p.fundPayments.map(f => f.duration);
    const text = terms.length === 2 && terms[0] === terms[1]
      ? `${terms[0]} years`
      : p.fundPayments.map(f => `Pillar ${f.pillar} ${f.duration} years`).join(', ');
    return persons.length === 1 ? text : `${escapeHtml(p.name)} ${text}`;
  }).join(' · ');
}

function missingTermsText(persons) {
  return persons.filter(p => !p.pensionTermsKnown)
    .map(p => `${escapeHtml(p.name)} (Pillar ${p.missingDurations.join(' and ')})`).join(', ');
}

// -------------------------------------------------------------- form binding

const HOUSE = {
  hPrice: 'price', hDeposit: 'deposit', hTerm: 'termYears',
  hResetMonths: 'resetMonths', hResetRate: 'resetRate',
  hRate: 'rate', hRunning: 'runningCostsMonthly', hMonths: 'monthsAway',
  hMoving: 'movingCosts', hCollateral: 'collateralValue', hOtherDebt: 'otherDebtMonthly', hDebtMonths: 'otherDebtMonths',
};

function formToState(changedId) {
  const h = state.household;
  h.spending.housing = +$('sHousing').value || 0;
  h.spending.childCosts = +$('sChild').value || 0;
  h.spending.childCostsEndYear = $('sChildEnd').value === '' ? null : +$('sChildEnd').value;
  h.spending.other = +$('sOther').value || 0;
  h.spending.buffer = +$('sBuffer').value || 0;
  h.rentalIncomeNetMonthly = +$('otherIncome').value || 0;
  h.hasDependents = $('hasDependents').checked;
  state.excludeCrypto = $('excludeCrypto').checked;
  // `+value || fallback` swallows a deliberate zero, and 0% real return is a
  // legitimate - and interesting - thing to model. Only an empty or unparseable
  // field falls back.
  const field = (id, fallback) => {
    const raw = $(id).value;
    if (raw === '' || raw == null) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  // Never reconstruct untouched rates from formatted percentage fields.
  if (changedId === 'aReturn') state.assumptions.realReturn = field('aReturn', DEFAULTS.realReturn * 100) / 100;
  if (changedId === 'aBrokerageReturn') state.assumptions.brokerageRealReturn = field('aBrokerageReturn', DEFAULTS.realReturn * 100) / 100;
  if (changedId === 'aCashReturn') state.assumptions.cashRealReturn = field('aCashReturn', DEFAULTS.cashRealReturn * 100) / 100;
  state.assumptions.retirementCashReserve = Math.max(0, Math.min(1e9, field('aRetirementReserve', 0)));
  if (changedId === 'aSwr') state.assumptions.swr = field('aSwr', DEFAULTS.swr * 100) / 100;
  state.assumptions.planToAge = field('aPlanToAge', DEFAULTS.planToAge);
  if (changedId === 'aSpendGrowth') state.assumptions.spendingGrowth = field('aSpendGrowth', 0) / 100;
  state.assumptions.bufferYears = field('aBufferYears', 0);
  if (changedId === 'aInflation') state.assumptions.inflation = field('aInflation', DEFAULTS.inflation * 100) / 100;
  if (changedId === 'aTransactionCosts') state.assumptions.transactionCostRate = field('aTransactionCosts', DEFAULTS.transactionCostRate * 100) / 100;
  state.assumptions.emergencyFundMonths = field('aEmergencyMonths', DEFAULTS.emergencyFundMonths);
  // Counting Pillar I needs a career length, so that field comes and goes with
  // the policy. Safe to re-render here: focus is on the select, not on a card.
  const policyBefore = state.assumptions.pensionPolicy;
  state.assumptions.pensionPolicy = $('aPensionPolicy').value || 'ignore';
  state.assumptions.portfolioEnd = $('aPortfolioEnd').value || 'perpetual';
  if (policyBefore !== state.assumptions.pensionPolicy) renderPeople();
  state.assumptions.pillarDrawAge = $('aPillarDrawAge').value || 'unlock';
  const payoutBefore = state.assumptions.pillarPayout;
  state.assumptions.pillarPayout = $('aPillarPayout').value;
  if (changedId === 'aLumpInvestedShare') state.assumptions.pensionLumpSumInvestedShare = field('aLumpInvestedShare', 0) / 100;
  if (payoutBefore !== state.assumptions.pillarPayout) renderPeople();
  if (changedId === 'aPotsShare') state.assumptions.potsCountedShare = field('aPotsShare', 100) / 100;
  if (changedId === 'aStateShare') state.assumptions.stateCountedShare = field('aStateShare', 100) / 100;
  state.assumptions.statePensionEarlyYears = field('aStateEarly', 0);
  // Only meaningful once something is being counted.
  $('drawAgeWrap').hidden = state.assumptions.pensionPolicy === 'ignore';
  $('payoutWrap').hidden = state.assumptions.pensionPolicy === 'ignore';
  $('lumpShareWrap').hidden = state.assumptions.pensionPolicy === 'ignore' || state.assumptions.pillarPayout !== 'lumpSum';
  $('potsShareWrap').hidden = state.assumptions.pensionPolicy === 'ignore';
  $('stateShareWrap').hidden = state.assumptions.pensionPolicy !== 'all';
  $('earlyWrap').hidden = state.assumptions.pensionPolicy !== 'all';

  if ($('buying').checked) {
    const p = h.property?.purchase || {};
    for (const [id, key] of Object.entries(HOUSE)) {
      if ((['hCollateral','hDebtMonths','hResetRate','hResetMonths'].includes(id)) && $(id).value === '') {
        delete p[key];
        continue;
      }
      const v = +$(id).value || 0;
      if (key === 'rate' || key === 'resetRate') {
        if (changedId === id || p[key] == null) p[key] = v / 100;
      } else p[key] = v;
    }
    if (state.persons.length !== 2 || $('hEquity').value === '') delete p.equityShare;
    else if (changedId === 'hEquity' || p.equityShare == null) p.equityShare = +$('hEquity').value / 100;
    const pb = $('hPaidBy').value;
    p.paidBy = pb === 'proportional' || pb === '' ? 'proportional' : Number(pb);
    h.property = { purchase: p };
  } else {
    h.property = null;
  }
}

const percentInput = (rate) => {
  const value = Number((rate * 100).toPrecision(15));
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
};
function stateToForm() {
  const h = state.household;
  $('sHousing').value = h.spending.housing;
  $('sChild').value = h.spending.childCosts;
  $('sChildEnd').value = h.spending.childCostsEndYear ?? '';
  $('sOther').value = h.spending.other;
  $('sBuffer').value = h.spending.buffer;
  $('otherIncome').value = h.rentalIncomeNetMonthly;
  $('hasDependents').checked = !!h.hasDependents;
  $('excludeCrypto').checked = state.excludeCrypto !== false;
  $('aReturn').value = percentInput(state.assumptions.realReturn);
  $('aBrokerageReturn').value = percentInput(state.assumptions.brokerageRealReturn ?? DEFAULTS.realReturn);
  $('aCashReturn').value = percentInput(state.assumptions.cashRealReturn ?? DEFAULTS.cashRealReturn);
  $('aRetirementReserve').value = state.assumptions.retirementCashReserve ?? 0;
  $('aSwr').value = percentInput(state.assumptions.swr);
  $('aPlanToAge').value = state.assumptions.planToAge ?? DEFAULTS.planToAge;
  $('aSpendGrowth').value = percentInput(state.assumptions.spendingGrowth ?? 0);
  $('aBufferYears').value = state.assumptions.bufferYears ?? 0;
  $('aInflation').value = percentInput(state.assumptions.inflation ?? DEFAULTS.inflation);
  $('aTransactionCosts').value = percentInput(state.assumptions.transactionCostRate ?? DEFAULTS.transactionCostRate);
  $('aEmergencyMonths').value = state.assumptions.emergencyFundMonths ?? DEFAULTS.emergencyFundMonths;
  $('aPensionPolicy').value = state.assumptions.pensionPolicy || 'ignore';
  $('aPortfolioEnd').value = state.assumptions.portfolioEnd || 'perpetual';
  $('aPillarDrawAge').value = state.assumptions.pillarDrawAge || 'unlock';
  $('aPotsShare').value = percentInput(state.assumptions.potsCountedShare ?? 1);
  $('aStateShare').value = percentInput(state.assumptions.stateCountedShare ?? 1);
  $('aStateEarly').value = state.assumptions.statePensionEarlyYears ?? 0;
  $('drawAgeWrap').hidden = (state.assumptions.pensionPolicy || 'ignore') === 'ignore';
  $('payoutWrap').hidden = (state.assumptions.pensionPolicy || 'ignore') === 'ignore';
  $('aPillarPayout').value = state.assumptions.pillarPayout || 'fundPension';
  $('aLumpInvestedShare').value = (state.assumptions.pensionLumpSumInvestedShare ?? 0) * 100;
  $('lumpShareWrap').hidden = state.assumptions.pensionPolicy === 'ignore' || state.assumptions.pillarPayout !== 'lumpSum';
  $('potsShareWrap').hidden = (state.assumptions.pensionPolicy || 'ignore') === 'ignore';
  $('stateShareWrap').hidden = (state.assumptions.pensionPolicy || 'ignore') !== 'all';
  $('earlyWrap').hidden = (state.assumptions.pensionPolicy || 'ignore') !== 'all';

  const buying = !!h.property?.purchase;
  $('buying').checked = buying;
  $('houseFields').hidden = !buying;
  const p = h.property?.purchase || {
    price: 300000, deposit: 60000, termYears: 30, rate: 0.04,
    runningCostsMonthly: 300, monthsAway: 12, movingCosts: 10000,
    otherDebtMonthly: 0,
  };
  $('hEquity').value = p.equityShare == null ? '' : percentInput(p.equityShare);
  for (const [id, key] of Object.entries(HOUSE)) {
    $(id).value = p[key] == null ? '' : ['rate', 'resetRate'].includes(key) ? percentInput(p[key]) : p[key];
  }
  renderPeople();
}

// --------------------------------------------------------------------- chart

/**
 * Portfolio trajectory against the FI target. Inline SVG so it inherits the
 * page's colours and works with no dependencies. When there are two people the
 * area is split to show who owns what.
 */
function coupleOverview(sim) {
  const people = sim.persons;
  if (people.length !== 2) return '';
  const header = label => `<thead><tr><th scope="col">${label}</th>${people.map((p,i) =>
    `<th scope="col">${escapeHtml(p.name || 'Person ' + (i+1))}</th>`).join('')}<th scope="col">Household</th></tr></thead>`;
  const row = (label, values, format = eur) => {
    const total = values.some(v => v == null) ? null : values[0] + values[1];
    return `<tr><th scope="row">${label}</th>${[...values, total].map(v =>
      `<td>${v == null ? '—' : format(v)}</td>`).join('')}</tr>`;
  };
  const atFi = people.map(p => p.portfolioAtFi);
  const total = atFi[0] + atFi[1];
  const reached = Number.isFinite(sim.timeline.yearsToFi);
  return `<h3>Household overview</h3>
    <div class="schedule-wrap" tabindex="0" role="region" aria-label="Household overview">
    <table class="mini couple">${header('Today’s euros')}<tbody>
      ${row('Net salary per month', sim.income.perPerson.map(v => v / 12))}
      ${row('New investments per month', sim.savings.monthlyByOwner)}
      ${row('Accessible portfolio now', people.map(p => p.startPortfolio))}
      ${row('Pension funds now', sim.portfolio.perPerson.map(p => p.pensionNow))}
      ${reached ? row('Accessible portfolio at FI', atFi) +
        row('Ownership at FI', atFi.map(v => total > 0 ? v / total : null), pct1) +
        row('Pillar II at draw', people.map(p => p.pillar2AtDraw)) +
        row('Pillar III at draw', people.map(p => p.pillar3DrawYear == null ? null : p.pillar3AtDraw)) +
        (sim.fi.policy === 'all' ? row('Pillar I counted per month at start', people.map(p =>
          p.serviceYearsKnown && p.pillar1UnitsKnown ? p.statePensionIncome / 12 : null)) : '') : ''}
    </tbody></table></div>
    <p class="hint">Monthly amounts use today’s budget. Ownership is measured before pension transfers.
      Fund projections are gross amounts at each person’s draw date. Totals can span different dates.
      A dash means no estimate is available.</p>
    ${reached ? `<details><summary>Projected net worth through FI</summary>
      <p class="hint">Accessible balances plus gross Pillar II and III funds before withdrawals.
        ${sim.house?.equityShare != null
          ? 'Includes your split of home equity at constant real value less the outstanding mortgage.'
          : 'Excludes property and its mortgage. Enter a home equity split to include a planned purchase.'}
        Excludes other debts, unentered assets and future state pension income. These estimates do not increase spendable FIRE assets.</p>
      <div class="schedule-wrap" tabindex="0" role="region" aria-label="Projected net worth through FI">
        <table class="mini couple">${header('Year')}<tbody>${sim.timeline.wealth.map(w =>
          row(w.years === sim.timeline.yearsToFi ? 'At FI' : sim.currentYear + w.years, w.perPerson)).join('')}</tbody></table>
      </div></details>` : ''}`;
}

function chart(sim) {
  const t = sim.timeline;
  if (!Number.isFinite(t.yearsToFi)) return '';

  const W = 640, H = 260, PAD = { l: 56, r: 14, t: 14, b: 28 };
  const span = Math.max(6, Math.ceil(t.yearsToFi * 1.15));
  const samples = sim.timeline.accumulation || [];
  const sampleAt = (i, y) => {
    if (!samples.length) return 0;
    const hi = samples.findIndex((p) => p.years >= y);
    if (hi < 0) return samples[samples.length - 1].perPerson[i] || 0;
    if (hi === 0) return samples[0].perPerson[i] || 0;
    const a = samples[hi - 1], b = samples[hi];
    const f = b.years === a.years ? 0 : (y - a.years) / (b.years - a.years);
    return (a.perPerson[i] || 0) + ((b.perPerson[i] || 0) - (a.perPerson[i] || 0)) * f;
  };
  const series = sim.persons.map((p, i) => ({ name: p.name, at: (y) => sampleAt(i, y) }));
  const totalAt = (y) => series.reduce((acc, s) => acc + s.at(y), 0);

  const yMax = Math.max(1, sim.fi.number, totalAt(span), ...samples.map(s => s.total)) * 1.08;
  const x = (y) => PAD.l + (y / span) * (W - PAD.l - PAD.r);
  const yy = (v) => H - PAD.b - (v / yMax) * (H - PAD.t - PAD.b);

  const steps = 60;
  const pts = (fn) => Array.from({ length: steps + 1 }, (_, i) => {
    const y = (i / steps) * span;
    return `${x(y).toFixed(1)},${yy(fn(y)).toFixed(1)}`;
  }).join(' ');

  // Stacked areas, cumulative from the first person.
  let cum = () => 0;
  const bands = series.map((s, i) => {
    const below = cum;
    const upTo = (y) => below(y) + s.at(y);
    cum = upTo;
    const top = pts(upTo).split(' ');
    const bottom = pts(below).split(' ').reverse();
    return `<polygon class="band b${i}" points="${top.concat(bottom).join(' ')}"/>`;
  }).join('');

  const gridVals = [0.25, 0.5, 0.75, 1].map((f) => yMax * f);
  const grid = gridVals.map((v) =>
    `<line class="grid" x1="${PAD.l}" x2="${W - PAD.r}" y1="${yy(v)}" y2="${yy(v)}"/>
     <text class="lbl" x="${PAD.l - 8}" y="${yy(v) + 4}" text-anchor="end">${
       v >= 1e6 ? '€' + (v / 1e6).toFixed(1) + 'M' : '€' + Math.round(v / 1000) + 'k'}</text>`
  ).join('');

  const ticks = [0, 0.5, 1].map((f) => {
    const y = span * f;
    return `<text class="lbl" x="${x(y)}" y="${H - 8}" text-anchor="middle">${Math.round(sim.currentYear + y)}</text>`;
  }).join('');

  const fiY = yy(sim.fi.number);
  const cx = x(t.yearsToFi);
  const monthlyNeed = row => row.need / (12 * row.investedFor);

  return `
    ${sim.schedule.length ? `
    <h3>Where the money comes from, year by year ${infoBtn('schedule')}</h3>
    ${infoNote('schedule', `Every year from the day you stop working to age ${sim.assumptions.planToAge},
      with recurring income and spending averaged over the months in each row. The first
      row can cover less than a year. Lump sums and taxes are totals for that row.
      Cash and investments show closing balances after withdrawals and growth.
      The portfolio covers any gap when it occurs. A pension starting in April cannot
      pay January's bills, so the same row can show both withdrawals and spare pension income.
      The cash column includes the protected reserve, which cannot fund ordinary spending.
      Balances are totals, not monthly amounts. The final balance includes any protected reserve:
      ${sim.fi.bridging
        ? 'a bridged plan is meant to be spent, not preserved.'
        : 'this plan is not meant to run down at all, so it should still be growing at the end.'}`)}
    ${(() => {
      // Once pension income exceeds spending the sources stop summing to it, so
      // the surplus gets a column of its own rather than vanishing.
      const spare = sim.schedule.some((r) => r.unusedPension > 0.5);
      return `
    <div class="schedule-wrap" tabindex="0" role="region" aria-label="Retirement cash-flow schedule">
    <table class="mini schedule">
      <thead>
        <tr>
          <th>Year</th><th>Age</th>
          <th>Portfolio</th>
          ${sim.fi.countsPots ? '<th>Pillars II &amp; III</th>' : ''}
          ${sim.fi.countsPots && sim.fi.pillarPayout === 'lumpSum' ? '<th>Counted net lump sum (annual)</th><th>Withdrawal tax (annual)</th>' : ''}
          ${sim.fi.policy === 'all' ? '<th>State pension</th>' : ''}
          <th>Spending</th>${spare ? '<th>Spare</th>' : ''}<th>Cash left</th><th>Investments left</th><th>Portfolio left</th>
          <th>Investment-account tax reserve (annual)</th>
        </tr>
      </thead>
      <tbody>
      ${sim.schedule.map((row, i) => {
        const prev = sim.schedule[i - 1];
        // A row is a milestone when the mix of sources changes.
        const shape = (r) => r && `${r.fromPots > 0.5}|${r.fromState > 0.5}|${r.health > 0.5}`;
        const turn = !prev || shape(row) !== shape(prev);
        const mo = (v) => (v / row.investedFor > 0.5 ? eur(v / (12 * row.investedFor)) : '—');
        return `<tr class="${turn ? 'turn' : ''}">
          <td>${row.year}</td>
          <td>${row.ages.map((a) => a.toFixed(0)).join(' · ')}</td>
          <td>${mo(row.fromPortfolio)}</td>
          ${sim.fi.countsPots ? `<td>${mo(row.fromPots)}</td>` : ''}
          ${sim.fi.countsPots && sim.fi.pillarPayout === 'lumpSum' ? `<td>${eur(row.lumpNet)}</td><td>${eur(row.lumpTax)}</td>` : ''}
          ${sim.fi.policy === 'all' ? `<td>${mo(row.fromState)}</td>` : ''}
          <td>${eur(monthlyNeed(row))}</td>
          ${spare ? `<td class="${row.unusedPension > 0.5 ? 'spare' : ''}">${mo(row.unusedPension)}</td>` : ''}
          <td>${eur(row.cash)}</td><td>${eur(row.investments)}</td><td>${eur(row.closing)}</td>
          <td>${eur(row.investmentTax)}</td>
        </tr>`;
      }).join('')}
      </tbody>
    </table>
    </div>`;
    })()}
    <p class="hint">Spending is shown <strong>in today's money</strong>. It can change as
      payments start or end. Spending growth of ${pct1(sim.fi.spendingGrowth)} a year above
      inflation applies to living expenses and health cover. Rental income stays flat in real
      terms. At ${pct1(sim.fi.inflation)} inflation, the final row's
      ${eur(monthlyNeed(sim.schedule[sim.schedule.length - 1]))}/month would be about
      ${eur(monthlyNeed(sim.schedule[sim.schedule.length - 1]) * (1 + sim.fi.inflation) **
        (sim.schedule[sim.schedule.length - 1].year - sim.currentYear))} in that year's euros.
      The portfolio column falls as pension income arrives and
      rises again if it stops.${sim.schedule.some((r) => r.unusedPension > 0.5)
        ? ` <strong>Spare</strong> is pension income left after covering spending when the payment arrives. The simulation leaves it uninvested and excludes it from later spending.`
        : ''}</p>` : ''}

    <h3>Getting there</h3>
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img"
         aria-label="Portfolio growth reaching the FI target in ${Math.round(t.fiYear)}">
      ${grid}
      ${bands}
      <polyline class="total" points="${pts(totalAt)}"/>
      <line class="target" x1="${PAD.l}" x2="${W - PAD.r}" y1="${fiY}" y2="${fiY}"/>
      <text class="lbl target-lbl" x="${W - PAD.r}" y="${fiY - 6}" text-anchor="end">FI target</text>
      <line class="marker" x1="${cx}" x2="${cx}" y1="${fiY}" y2="${H - PAD.b}"/>
      <circle class="dot" cx="${cx}" cy="${fiY}" r="4.5"/>
      <text class="lbl" x="${cx}" y="${fiY - 12}" text-anchor="middle">${Math.round(t.fiYear)}</text>
      ${ticks}
    </svg>
    ${series.length > 1 ? `<p class="legend">${series.map((s, i) =>
      `<span class="key k${i}"></span>${escapeHtml(s.name)}`).join(' ')}</p>` : ''}
  `;
}

// ------------------------------------------------------------------ rendering

function render() {
  const ruleStatus = ruleYearStatus(new Date().getFullYear());
  $('ruleYearStatus').textContent = ruleStatus.message;
  $('ruleYearStatus').className = ruleStatus.mismatch ? 'alert' : 'hint';
  const badFields = markRanges();
  const invalidAmount = hasInvalidAmount();
  $('share').disabled = $('export').disabled = invalidAmount;
  if (invalidAmount) {
    $('headline').innerHTML = invalidDuration(state)
      ? '<p role="alert">Correct the fund duration or clear it before calculating or saving. The duration fields appear when you count pensions and select fund withdrawals.</p>'
      : invalidPensionRecord(state)
      ? '<p role="alert">Correct or clear the pension record before calculating or saving. Check the first Pillar III contribution year. Select the option that counts the state pension to check pension units and service years.</p>'
      : '<p role="alert">A number is incomplete or too large to calculate reliably. Correct it to resume calculation and saving.</p>';
    for (const id of ['chart', 'plan', 'pensionEffectHint', 'allocPreview', 'allocWarning', 'mortgageEcho', 'returnHint'])
      $(id).textContent = '';
    for (const hint of document.querySelectorAll('[id^="netHint"]')) hint.textContent = '';
    return;
  }
  let sim, noPensionSim, plan, clean;
  try {
    const currentYear = new Date().getFullYear();
    // The engine sees exactly what a reload would give it: the saved JSON,
    // sanitised. Otherwise a value the form lets through (a 50% return, a
    // negative salary) moves the result now and a different one after reload.
    clean = sanitise(JSON.parse(JSON.stringify(state)));
    if (!clean) throw new Error('the plan could not be read');
    sim = simulate({ ...clean, currentYear });
    // When pensions are active, keep a zero-benefit stress case beside the
    // selected result. Contributions and their effect on take-home stay exactly
    // as entered: only the benefits are switched off. That makes this a clean
    // answer to "what if no pension ever pays?", not a different tax/employment
    // history in which the pension system never existed.
    if (sim.fi.policy !== 'ignore') {
      noPensionSim = simulate({
        ...clean,
        assumptions: { ...clean.assumptions, pensionPolicy: 'ignore' },
        currentYear,
      });
    }
    plan = actionPlan(sim, clean);
  } catch (e) {
    // Still shown as an empty plan, but never silently: a thrown error here is
    // a bug, and the console is where anyone investigating it will look.
    console.error(e);
    $('headline').innerHTML = `<p class="empty">Add your income and spending to see a plan.</p>`;
    $('chart').innerHTML = ''; $('plan').innerHTML = '';
    $('pensionEffectHint').textContent = '';
    return;
  }

  $('allocPreview').textContent = sim.persons.length === 2
    ? 'Monthly investments at current income and expenses — ' + sim.persons.map((p, i) =>
      `${p.name || 'Person ' + (i + 1)} ${eur(sim.savings.monthlyByOwner[i])}`).join(' · ')
    : '';

  const gap = sim.savings.firstSavingGap;
  $('allocWarning').hidden = !gap;
  $('allocWarning').textContent = gap
    ? `Target shortfall in ${sim.currentYear + Math.floor(gap.month / 12)}, month ${gap.month % 12 + 1}. Only ${eur(gap.available)}/month is available for ${sim.persons[clean.household.fixedSavingFor].name}.`
    : '';

  // Show the take-home the model is actually using. Everything downstream -
  // savings rate, surplus, the FI date - is built on it, and leaving it unstated
  // means nobody can check it against a payslip or tell when to override it.
  sim.persons.forEach((p, i) => {
    const el = $(`netHint${i}`);
    if (!el) return;
    if (p.pauseMonths && !p.pauseAfterMonths) {
      el.textContent = 'Salary is paused for the first ' + p.pauseMonths + ' months.';
      return;
    }
    if (p.grossAnnual === 0) {
      el.textContent = p.netAnnual > 0 ? 'Net pay counts towards the budget. Enter gross salary to estimate pension contributions and service. Check health cover separately.' : '';
      return;
    }
    el.innerHTML = p.income.netMonthly != null
      ? `Using your figure of <strong>${eur(p.income.netMonthly)}</strong>/mo instead of the
         ${eur(p.tax.net / 12)}/mo the tax rules give. Clear the field to go back to the model.`
      : `Left blank, so it is worked out from gross: <strong>${eur(p.tax.net / 12)}</strong>/mo
         after ${eur(p.tax.incomeTax / 12)} income tax and
         ${eur((p.tax.unemploymentInsurance + p.tax.pillar2Employee) / 12)} unemployment insurance
         and Pillar II. Enter your payslip figure if it differs — it may include deductions the
         model cannot know about.`;
  });

  // The real/nominal pair has to track the two fields it describes. Stating a
  // fixed example beside inputs the reader can change is how prose goes stale.
  {
    const r = sim.assumptions.realReturn, i = sim.fi.inflation;
    const nominal = (1 + r) * (1 + i) - 1;
    const el = $('returnHint');
    if (el) {
      el.innerHTML =
        `<strong>Real return</strong> is growth after inflation has been taken out. Part of what
         shares return is only compensation for prices rising — that part is not wealth, it just
         keeps you level. At ${pct1(r)} real and ${pct1(i)} inflation you are assuming
         <strong>${pct1(nominal)} nominal</strong>, since the two multiply rather than add.
         ${r === 0 ? 'At 0% real the portfolio buys exactly what was put into it, however large the number gets.' : ''}
         <strong>Inflation is therefore already handled</strong>, and every figure on this page is
         in today's money: €1,000 of spending in 2050 means what €1,000 buys now, not the larger
         number you would actually hand over. <strong>Enter this after ongoing fund/broker fees and
         <em>before</em> investment-account withdrawal tax.</strong> This return also applies to pension funds.
         Investment-account withdrawals use each person's remaining nominal contribution allowance;
         excess withdrawals fund a ${pct(RATES.incomeTax)} tax reserve immediately. This is a planning
         reserve, not the statutory payment date; personal exemptions and credits are not modeled.
         Brokerage/crypto use the separate <strong>after-tax real return</strong> and an opening gains-tax
         reserve, not transaction-level taxation. Cash means money outside the investment account.
         New savings and reinvested pension lump sums follow each person's selected destination.
         Withdrawals use external cash first, then each owner's ordinary investments before their
         investment account. Tax allowances are never pooled between people.`;
    }
  }

  // Pension controls have prerequisites elsewhere in the form, and the
  // capital-floor portfolio mode intentionally treats temporary pot income
  // differently from an indexed state pension. Explain immediately when a
  // changed setting therefore cannot move the headline result.
  {
    const el = $('pensionEffectHint');
    const messages = [];
    if (sim.fi.policy === 'ignore') {
      messages.push('<strong>Pensions are currently ignored.</strong> Select a pension option to let them affect the plan.');
    } else {
      if (!sim.fi.countsPots) {
        messages.push('Pillars II and III are set to 0%, so their income is not counted.');
      } else {
        const missingTerms = missingTermsText(sim.persons);
        if (missingTerms) {
          messages.push(`Fund payments excluded for ${missingTerms}. Enter the official fund-pension duration under <strong>Paying into pensions</strong>.`);
        }
      }

      if (sim.fi.policy === 'all') {
        if (!sim.fi.countsState) {
          messages.push('The state pension is set to 0%, so it is not counted.');
        } else if (sim.persons.some((p) => !p.pillar1UnitsKnown || !p.serviceYearsKnown)) {
          messages.push('State-pension income is excluded for one or more people. Enter pension units and Estonian service years under <strong>Paying into pensions</strong>.');
        }
      }

      if (!sim.fi.bridging && sim.fi.pillarPayout === 'lumpSum') {
        messages.push('<strong>Capital-floor mode is selected.</strong> A counted net lump sum adds accessible capital when received; it is not permanent income and does not reduce the spending-based capital floor. Future receipts cannot satisfy that floor before they arrive.');
      } else if (!sim.fi.bridging) {
        messages.push('<strong>Capital-floor mode is selected.</strong> Temporary pension payments can cover dated expenses. Only eligible state income reduces the floor. We discount each future state pension at the withdrawal rate until payments begin. Choose <strong>Last until the planning age</strong> if the portfolio may be spent down as pensions take over.');
      } else if (!messages.length) {
        messages.push('<strong>Pension settings are active.</strong> They are included in both the amount needed when work stops and the calculated FI date.');
      }
    }
    el.innerHTML = messages.join(' ');
  }

  // Everything on the page is in today's money. For a figure that lands decades
  // out, the euros of that day are a different number, and saying so once per
  // figure beats one disclaimer nobody reads.
  const yearsOut = Number.isFinite(sim.timeline.yearsToFi) ? sim.timeline.yearsToFi : 0;
  const inCashOfFiYear = (real) => real * (1 + sim.fi.inflation) ** yearsOut;
  const cashNote = (real, when = Math.round(sim.timeline.fiYear)) =>
    sim.fi.inflation > 0 && yearsOut > 1
      ? ` In the euros of ${when}, that is about <strong>${eur(inCashOfFiYear(real))}</strong> at
         ${pct1(sim.fi.inflation)} inflation — the same basket, a bigger number.`
      : '';

  const ready = sim.spending.now > 0;
  if (!ready) {
    $('headline').innerHTML = `<p class="empty">Add your spending to see a plan.</p>`;
    $('chart').innerHTML = ''; $('plan').innerHTML = '';
    return;
  }

  const t = sim.timeline;
  // Surplus describes current cash flow, not retirement feasibility. Existing
  // assets may fund a valid plan even with no income or new savings.
  const onTrack = sim.savings.surplusAfterMove > 0;
  // A shortfall worth a fifth of a percent of income is a rounding error, not a
  // crisis. Say so proportionately rather than sounding the same alarm.
  const gapShare = sim.income.incomeAfterMove > 0
    ? -sim.savings.surplusAfterMove / sim.income.incomeAfterMove : 1;
  const marginal = !onTrack && gapShare < 0.02;
  const reachable = Number.isFinite(t.yearsToFi);

  const scenarioDate = (scenario) => {
    const reached = Number.isFinite(scenario.timeline.yearsToFi);
    if (!reached) return 'No FI date on these inputs';
    const ages = scenario.timeline.agesAtFi
      .map((x) => `${escapeHtml(x.name)} age ${x.age.toFixed(0)}`).join(' · ');
    return `FI ${Math.round(scenario.timeline.fiYear)} · ${ages}`;
  };
  const enteredPercent = rate => Number(percentInput(rate)) + '%';
  const pensionTrust = sim.fi.policy === 'all'
    ? `Pillars II & III at ${enteredPercent(sim.fi.potsShare)} · Pillar I at ${enteredPercent(sim.fi.stateShare)}`
    : `Pillars II & III at ${enteredPercent(sim.fi.potsShare)}`;
  const pensionComparison = noPensionSim ? `
    <h3 class="scenario-title">The same plan, with and without pension benefits</h3>
    <div class="scenario-compare" aria-label="FIRE comparison with and without pension benefits">
      <article class="scenario-card">
        <h4>Without pension benefits</h4>
        <b>${eur(noPensionSim.fi.number)}</b>
        <span>accessible portfolio needed</span>
        <p>${scenarioDate(noPensionSim)}</p>
        <small>Benefits assumed to pay zero. Salary deductions and contributions stay unchanged.</small>
      </article>
      <article class="scenario-card selected">
        <h4>Including pension benefits</h4>
        <b>${eur(sim.fi.number)}</b>
        <span>accessible portfolio needed</span>
        <p>${scenarioDate(sim)}</p>
        <small>${pensionTrust}. Only benefits supported by the required pension inputs are included.</small>
      </article>
    </div>` : '';

  $('headline').innerHTML = `
    ${pensionComparison}
    <div class="stat-row">
      <div class="stat"><b>${eur(sim.fi.number)}</b><span>${sim.fi.bridging
        ? 'needed when you stop' : `FI number at ${pct1(sim.assumptions.swr)}`} ${infoBtn('stat-number')}</span></div>
      <div class="stat ${reachable ? '' : 'stat-warn'}">${reachable
        ? (t.agesAtFi.length > 1
            ? `<b>${Math.round(t.fiYear)}</b><span>FI year · ${t.agesAtFi.map((a) => `${escapeHtml(a.name)} ${a.age.toFixed(0)}`).join(', ')}</span><span class="stat-sub">${countdown(t.yearsToFi)} to go</span>`
            : `<b>${t.fiAge.toFixed(0)}</b><span>age at FI · ${Math.round(t.fiYear)}</span><span class="stat-sub">${countdown(t.yearsToFi)} to go</span>`)
        : `<b>—</b><span>${Number.isFinite(sim.fi.yearsSolved) ? 'check extra work period' : sim.house?.fundingShortfall > 0 ? 'purchase unfunded' : 'not reached'}</span>`}</div>
      <div class="stat"><b>${pct(sim.savings.rateAfterMove)}</b><span>savings rate ${infoBtn('stat-rate')}</span></div>
      <div class="stat ${onTrack || marginal ? '' : 'stat-warn'}"><b>${eur(sim.savings.surplusAfterMove)}</b><span>${sim.savings.transactionFees > .005 ? 'surplus before trades' : onTrack ? 'saved per year' : 'short each year'}</span></div>
    </div>

    ${reachable ? '' : `<p class="alert alert-soft" id="fiBlocker">${whyNoFi(sim, clean.assumptions, onTrack, badFields)}</p>`}

    ${sim.house ? '<p class="hint">Savings figures use the budget at purchase, including any salary break at that date.</p>' : ''}
    ${sim.savings.transactionFees > .005 ? `<p class="hint">The annual surplus includes ${eur(sim.savings.transactionFees)} of trading fees. Net investments at this rate are ${eur(sim.savings.surplusAfterMove - sim.savings.transactionFees)}/year.</p>` : ''}
    <p class="hint" id="fiEstimateHint">FI timing is an estimate under your assumptions, not a
      market forecast. Displayed years and ages are rounded summaries, not instructions to retire
      at the start of that year. The search checks quarterly dates and major events; narrow
      feasible windows can be missed. A funded result is not proof of the earliest possible date.</p>

    ${onTrack ? '' : marginal
      ? `<p class="alert alert-soft">Income and spending are within ${pct(gapShare)} of each other —
         ${eur(-sim.savings.surplusAfterMove)} a year short. Essentially break-even, so nothing is
         being invested yet. The projection still includes existing assets and any actual
         shortfall; it does not assume extra income.</p>`
      : `<p class="alert">Spending is ${eur(-sim.savings.surplusAfterMove)} a year more than income
         ${sim.income.incomeAfterMove > 0 ? ` — ${pct(gapShare)} of it` : '(no current income)'}. Existing cash and investments must fund the gap.
         ${reachable ? 'The modeled assets still support the displayed FI date.' : 'See the funding explanation above.'}
         The projection does not assume that the gap is closed.</p>`}

    ${infoNote('stat-number', `${sim.fi.bridging
      ? `The accessible balance needed when you stop working. Each month, the portfolio covers
         the gap after counted income. The plan fails if spendable assets cannot cover a payment.
         Protected cash stays separate. A zero spendable balance can work if later income covers all later costs.`
      : `The recurring baseline implies a ${pct1(sim.assumptions.swr)} capital floor. Mortgage,
         dependent and health costs are then walked on their dated schedules; they are not blindly
         added as lump sums. The result is a planning heuristic, not a survival guarantee.`}`)}
    ${infoNote('stat-rate', `The share of net household income left over after everything — living
      costs, Pillar III net of its refund, and any insurance premiums. It is measured against
      <strong>net</strong> pay, not gross, so it is not comparable to figures quoted elsewhere that
      use gross. Higher spending can both reduce saving and raise the retirement target. Investment returns matter more as the balance grows. Compare one assumption at a time.`)}

    <h3>The plan</h3>
    <table class="mini">
      <tr class="thead"><th>Every year, once you stop</th><td></td></tr>
      <tr><th>Protected emergency cash after FIRE <span class="muted">included in the total target, unavailable for ordinary spending</span></th><td>${eur(sim.fi.retirementCashReserve)}</td></tr>
      <tr><th>Unprotected portion of the FIRE target <span class="muted">total target minus protected cash; also funds withdrawal tax</span></th><td>${eur(Math.max(0, sim.fi.number - sim.fi.retirementCashReserve))}</td></tr>
      <tr><th>Spending the plan must cover, permanently ${infoBtn('perp-spend')}${sim.fi.spendingGrowth ? ` <span class="muted">rising ${pct1(sim.fi.spendingGrowth)}/yr in real terms</span>` : ''}</th><td>${eur(sim.fi.perpetualSpending)}/yr</td></tr>
      ${infoRow('perp-spend', `The recurring baseline after dated liabilities have ended: the
        mortgage paid off and any dated dependent costs ended. Health premiums remain in this baseline
        unless a continuing coverage route is confirmed. Dated costs remain in the cash-flow
        schedule until their entered end.
        <br><br><strong>On inflation.</strong> This is in <em>today's money</em>, like every figure
        here. It does not need inflating, because the return you set is already net of inflation —
        the two cancel. So a flat figure means spending that keeps pace with prices exactly, buying
        the same basket every year.${cashNote(sim.fi.perpetualSpending)}
        ${sim.fi.spendingGrowth
          ? ` On top of that you have set spending to grow ${pct1(sim.fi.spendingGrowth)} a year
             <em>above</em> inflation, so it buys progressively more than this basket.`
          : ` The one thing that would make it rise in real terms is <em>Spending growth</em>,
             currently 0% — that is the cost of the same life outrunning the general index.`}`)}
      ${sim.spending.healthYears > 0.5 ? `
      <tr><th>Health-cover budget ${infoBtn('health')} <span class="muted">${sim.spending.healthYears.toFixed(0)} years within the horizon${sim.spending.ongoingHealthAnnual ? '; no confirmed end for some premiums' : ''}</span></th><td>${eur(sim.spending.healthAtFi)}/yr initially · ${eur(sim.spending.healthBridgeCost)} within-horizon funding</td></tr>
      ${infoRow('health', `Pension-based coverage depends on receiving a state pension, not simply
        reaching an estimated age. The planner budgets ${eur(RATES.healthInsurance.voluntaryMonthly)}/month
        per uncovered person until the entered confirmed coverage date. With no date it continues
        through the horizon and remains in the perpetual target. Pension income policy and trust
        do not change health eligibility. Confirm the route with Tervisekassa; co-payments and
        other medical costs are still part of your spending budget.`)}` : ''}
      ${sim.fi.countsPension ? `
      <tr><th>Recurring pension income ${infoBtn('pens-income')}</th><td>See annual schedule</td></tr>
      ${infoRow('pens-income', `The schedule shows actual overlap between payments.
        One-off lump sums are shown separately. Contributions stop when work ends.`)}` : ''}
      ${reachable ? `
      <tr class="thead"><th>At retirement, in today’s euros</th><td></td></tr>
      <tr><th>Projected accessible portfolio before pension transfers</th><td>${eur(sim.fi.atFiDate)}</td></tr>
      <tr><th>Needed on the day you stop ${infoBtn('stop-number')}</th><td>${eur(sim.fi.number)}</td></tr>
      ${infoRow('stop-number', `The accessible balance required at retirement depends on the selected capital floor,
        the timing of expenses and the pensions counted each year.
        <br><br>Stated in <em>today's money</em>, so it is comparable with the balances you hold
        now.${cashNote(sim.fi.number)} The projected amount uses your balances, savings and assumed returns.
        The required amount is the smallest starting balance the model finds for that date and asset mix.
        The difference is an estimated margin. Future returns and expenses can change it.`)}` : ''}
      <tr class="thead"><th>What you hold now</th><td></td></tr>
      <tr><th>Portfolio counted today ${infoBtn('counted')}</th><td>${eur(sim.portfolio.start)}</td></tr>
      ${infoRow('counted', `Cash, declared investment accounts and ordinary brokerage accounts${clean.excludeCrypto ? '' : ' plus crypto'} —
        investment accounts are shown before future withdrawal tax; brokerage/crypto are net of their
        approximate opening tax reserves. The FI target preserves the projected asset mix and recorded
        contribution allowance when testing a smaller portfolio.${sim.house ? ` House cash is not removed today; it leaves on the entered completion date.` : ''} Pension balances are
        inaccessible today and appear separately at their legal draw dates.`)}
      ${sim.portfolio.investmentTaxReserve > 0 ? `<tr><th>Latent investment-account tax reserved</th><td>−${eur(sim.portfolio.investmentTaxReserve)}</td></tr>` : ''}
      ${sim.portfolio.investmentTaxBeforeFi > 0 ? `<tr><th>Investment-account tax reserved before FI (includes home funding)</th><td>${eur(sim.portfolio.investmentTaxBeforeFi)}</td></tr>` : ''}
      ${sim.portfolio.brokerageTaxReserve > 0 ? `<tr><th>Latent brokerage gains tax reserved</th><td>−${eur(sim.portfolio.brokerageTaxReserve)}</td></tr>` : ''}
      ${sim.portfolio.cryptoTaxReserve > 0 ? `<tr><th>Latent crypto gains tax reserved</th><td>−${eur(sim.portfolio.cryptoTaxReserve)}</td></tr>` : ''}
      ${sim.portfolio.cryptoExcluded > 0 ? `
      <tr><th>Crypto — left out of the plan ${infoBtn('excluded')}</th><td>${eur(sim.portfolio.cryptoExcluded)}</td></tr>
      ${infoRow('excluded', `Held out of the target by choice, because a plan resting on it is a
        bet rather than a plan — the balance in five years is unknowable in a way a bond fund's is
        not. It is shown so the total is visible, and unticking <em>Exclude crypto</em> under
        Circumstances will count it as spendable, which will move the FI date a long way.
        <br><br>Pension balances are not listed here at all: they have their own section below,
        where the question is what income they produce rather than what they are worth today.`)}` : ''}
      ${t.coastToPensionUnlock ? `<tr class="thead"><th>Milestone on the way</th><td></td></tr>
      <tr><th>CoastFIRE ${infoBtn('coast')}</th><td>age ${t.coastToPensionUnlock.age.toFixed(0)}</td></tr>
      ${infoRow('coast', `The age from which you could stop <em>adding</em> to the portfolio and
        still fund retirement at pension access. Configured earnings and pension contributions
        continue; positive savings no longer enter the accessible portfolio, but any spending
        deficit still comes out of it. Configured salary breaks still apply.
        This milestone is searched in three-month steps.`)}` : ''}
      ${sim.savings.pillar3NetCost || sim.savings.lifeInsuranceCost || sim.savings.healthInsuranceCost ? `
      <tr class="thead"><th>Out of income before investing</th><td></td></tr>
      ${sim.savings.pillar3NetCost ? `<tr><th>Into Pillar III <span class="muted">net of refund</span></th><td>−${eur(sim.savings.pillar3NetCost)}/yr</td></tr>` : ''}
      ${sim.savings.lifeInsuranceCost ? `<tr><th>Life cover <span class="muted">protection, not savings</span></th><td>−${eur(sim.savings.lifeInsuranceCost)}/yr</td></tr>` : ''}
      ${sim.savings.healthInsuranceCost ? `<tr><th>Health contracts <span class="muted">only until FI; the ${eur(sim.spending.healthAtFi)}/yr above covers everyone after that</span></th><td>−${eur(sim.savings.healthInsuranceCost)}/yr</td></tr>` : ''}` : ''}
      ${sim.house ? `
      <tr class="thead"><th>Buying the home <span class="muted">${eur(clean.household.property.purchase.price)}, in ${clean.household.property.purchase.monthsAway} months</span></th><td></td></tr>
      ${sim.house.loan > 0 ? `<tr><th>Mortgage ${infoBtn('ltv')}</th><td>${eur(sim.house.loan)} · ${eur(sim.house.monthly)}/mo · LTV ${Number.isFinite(sim.house.ltv) ? mortgageRatio(sim.house.ltv, RATES.mortgage.maxLtv, sim.house.withinLtvLimit) : 'No positive collateral value'}</td></tr>
      ${infoRow('ltv', `LTV is loan-to-value: what you borrow as a share of the collateral valuation. A blank valuation uses the purchase price. The Bank of
        Estonia caps it at ${pct(RATES.mortgage.maxLtv)} — ${pct(RATES.mortgage.maxLtvWithKredEx)}
        with a KredEx guarantee — so the deposit has to cover at least the rest, on top of the
        transaction costs.`)}
      ${sim.house.resetMonthly == null ? '' : `<tr><th>Payment after ${clean.household.property.purchase.resetMonths} months</th><td>${eur(sim.house.resetMonthly)}/mo in completion-date euros</td></tr>`}
      <tr><th>Affordability (stressed) ${infoBtn('dsti')}</th><td>${Number.isFinite(sim.house.dsti)
        ? `DSTI ${mortgageRatio(sim.house.dsti, RATES.mortgage.maxDsti, sim.house.withinDstiLimit)} of a ${pct(RATES.mortgage.maxDsti)} limit`
        : 'DSTI unavailable — no positive net income at purchase'}</td></tr>
      ${infoRow('dsti', `DSTI is debt service to income: the monthly payment as a share of net
        monthly income, including the other loans and leases entered above. The regulatory baseline is
        ${pct(RATES.mortgage.maxDsti)}, tested
        at the higher of the contract rate and ${pct(RATES.mortgage.stressRate)}. Banks have a limited exception quota,
        so this is a baseline rather than an approval promise.`)}` : '<tr><th>Purchase method</th><td>Cash</td></tr>'}
      ${sim.house.firstGapMonth ? `<tr class="bad"><th>Budget first runs short before purchase</th><td>Month ${sim.house.firstGapMonth}</td></tr>` : `
      ${sim.house.fundingShortfall > 0 ? `<tr class="bad"><th>Funding shortfall at completion</th><td><strong>${fundingGap(sim.house.fundingShortfall)}</strong></td></tr>` : ''}
      <tr><th>Projected accessible funds at completion</th><td>${eur(sim.house.fundsAtCompletion)}</td></tr>`}
      <tr><th>Cash needed on completion day ${infoBtn('complete')}</th><td><strong>${eur(sim.house.totalReserve)}</strong></td></tr>
      <tr class="breakdown"><th>Deposit</th><td>${eur(sim.house.deposit)}</td></tr>
      <tr class="breakdown"><th>Notary, state fee, valuation, bank <span class="muted">${enteredPercent(sim.house.transactionCostRate)} of the price</span></th><td>${eur(sim.house.transactionCosts)}</td></tr>
      ${sim.house.movingCosts ? `<tr class="breakdown"><th>Moving &amp; furnishing</th><td>${eur(sim.house.movingCosts)}</td></tr>` : ''}
      <tr class="breakdown"><th>Emergency fund <span class="muted">${sim.house.emergencyFundMonths} months of spending after the move</span></th><td>${eur(sim.house.emergencyFund)}</td></tr>
      ${infoRow('complete', `Deposit, plus ${enteredPercent(sim.house.transactionCostRate)} of the price in
        notary, state fee, valuation and bank charges, plus moving and furnishing — and on top of
        all that an emergency fund of ${sim.house.emergencyFundMonths} months' spending, because
        completing with nothing left is how a good purchase becomes a bad one.`)}` : ''}
</table>

    ${sim.fi.resilience ? `
    <h3>How much shock this absorbs ${infoBtn('resilience')}</h3>
    ${infoNote('resilience', `Each test checks spending, reserves and any selected capital floor.
      Each historical test uses MSCI World net EUR returns adjusted for Estonian inflation,
      then resumes the plan's returns. The reversed order is hypothetical.
      See the <a href="guide/risks.html">risks guide</a> for assumptions. Spending and the modeled state pension stay unchanged. Accessible investments
      and Pillar II/III funds share the same shock: fund payments and future lump sums are recalculated.
      Cash retains its configured return. This assumes the same market exposure for all modeled
      investments, not each fund's actual allocation. Each return applies for 12 months from retirement or its anniversary, up to the end of the plan.
      <br><br><strong>An estimate, not a guaranteed retirement date.</strong> The search checks
      quarterly dates and major events, then refines a funded interval. It can miss narrow
      windows; it does not prove the globally earliest date or a four-month error bound.
      An unbuffered plan may have little margin, but that depends on its cash flows.
      Try <em>Work on past the FI date</em> under Assumptions to compare a later plan;
      that date is checked again for funding. Extra work can build margin when it adds savings,
      but its benefit is not fixed. Opening losses matter, and later losses can matter too.`)}
    <table class="mini">
      <tr><th>Full years of zero real investment returns it survives <span class="muted">right at the start</span></th><td><strong>${sim.fi.resilience.flatAll ? 'the whole plan' : sim.fi.resilience.flatYears}</strong></td></tr>
      <tr><th>Full years of −10% real investment returns it survives</th><td><strong>${sim.fi.resilience.bearAll ? 'the whole plan' : sim.fi.resilience.bearYears}</strong></td></tr>
      ${sim.fi.resilience.historicalOpening == null ? '' : `
      <tr><th>2022 then 2023 real investment returns <span class="muted">−25.8%, +14.7%</span></th><td>${sim.fi.resilience.historicalOpening ? 'Plan holds' : 'Falls short'}</td></tr>
      <tr><th>Same returns in reverse order</th><td>${sim.fi.resilience.reversedOpening ? 'Plan holds' : 'Falls short'}</td></tr>`}
      ${sim.fi.resilience.historicalWindows.map(w => `<tr><th>${w.start}–${w.end} real returns at retirement</th><td>${w.holds ? 'Plan holds' : 'Falls short'}</td></tr>`).join('')}
      <tr><th>Single investment crash on day one it recovers from</th><td><strong>${Math.floor(sim.fi.resilience.crash * 1000) / 10}%${sim.fi.resilience.crashLimitReached ? ' (maximum tested)' : ''}</strong></td></tr>
      ${sim.fi.bufferYears ? `<tr><th>With additional work <span class="muted">past the estimated FI year of ${(sim.currentYear + sim.fi.yearsSolved).toFixed(0)}</span></th><td>${sim.fi.bufferYears} ${sim.fi.bufferYears === 1 ? 'year' : 'years'} · ${eur(sim.fi.atFiDate - (sim.fi.number))} above the bar</td></tr>` : ''}
    </table>
    <p class="hint">${!sim.fi.resilience.flatAll && sim.fi.resilience.flatYears === 0 && !sim.fi.bufferYears
      ? `<strong>Zero real investment returns from retirement caused a shortfall within the first tested period or later in the plan.</strong>
         This does not mean every smaller shock would fail. Compare additional work, lower spending
         or different return assumptions, then review the recalculated funding and stress results.
         These are deterministic scenarios, not probabilities of success.`
      : `The rows test different shocks, a period of reduced returns versus a one-off loss.
         Their results need not improve proportionally when you change the retirement date.
         <br><br>These shocks apply to accessible investments and pension funds until withdrawal.
         Cash keeps its configured return; the modeled state pension is unchanged. The protected reserve is not
         available for ordinary withdrawals, even in these scenarios. Results are deterministic
         scenarios, not probabilities of success.`}</p>` : ''}

    ${sim.fi.haircutBuffer != null ? `
    <h3>Pension confidence and the final balance ${infoBtn('buffer')}</h3>
    ${infoNote('buffer', `Both projections use the same retirement date and starting portfolio.
      The second counts 100% of the selected pension benefits supported by your records.
      The difference shows how much that changes your final balance. It excludes money
      you would have left under either projection.`)}
    <table class="mini">
      <tr><th>Counting Pillars II &amp; III at</th><td>${enteredPercent(sim.fi.potsShare)}${sim.fi.policy === 'all' ? `, the state pension at ${enteredPercent(sim.fi.stateShare)}` : ''}</td></tr>
      <tr><th>Final balance at your selected percentages</th><td>${eur(sim.schedule[sim.schedule.length - 1].closing)}</td></tr>
      <tr><th>Final balance if selected pensions pay in full</th><td>${eur(sim.fi.haircutBuffer)}</td></tr>
      <tr><th>Difference in final balance</th><td><strong>${eur(sim.fi.pensionBalanceDifference)}</strong></td></tr>
    </table>` : ''}

    ${sim.portfolio.pensionAtUnlock > 1 ? `
    ${(() => {
      const f = sim.fi;
      const yp = f.yearsPerpetual, yb = f.yearsBridged;
      if (!Number.isFinite(yp) && !Number.isFinite(yb)) return '';
      const yrs = (y) => Number.isFinite(y) ? y.toFixed(1) + ' years' : 'No funded date';
      const saved = Number.isFinite(yp) && Number.isFinite(yb) ? yp - yb : null;
      return `
    <h3>What the portfolio has to do ${infoBtn('two-ways')}</h3>
    ${infoNote('two-ways', `Both rows use the same pension settings and exclude extra working years.
      The highlighted row shows your chosen rule. The headline checks any extra years separately.`)}
    <table class="mini">
      <tr class="${f.bridging ? '' : 'here'}"><th>Maintain the withdrawal-rate capital floor ${infoBtn('perpetual')}</th><td>${yrs(yp)}</td></tr>
      ${infoRow('perpetual', `A planning heuristic: the portfolio must remain above the capital
        floor implied by the selected ${pct1(sim.assumptions.swr)} withdrawal rate through the
        modeled horizon. It is <strong>not</strong> a guarantee of lasting forever. Actual success
        depends on return sequence, fees, taxes and future spending; use historical or stochastic
        analysis before relying on it.`)}
      <tr class="${f.bridging ? 'here' : ''}"><th>Allow drawdown until age ${sim.assumptions.planToAge} ${infoBtn('bridged')}</th><td>${yrs(yb)}</td></tr>
      ${infoRow('bridged', `The portfolio must cover expenses left after counted income
        until the youngest person reaches age ${sim.assumptions.planToAge}. It can finish with money left.
        Any protected reserve stays outside ordinary spending. Early losses can make the plan fall short.`)}
    </table>
    <p class="hint">Before extra working years, ${saved == null
      ? 'only one rule has a funded date within the planning period.'
      : Math.abs(saved) <= 0.1 ? 'the two estimated dates are close.'
      : `${saved > 0 ? 'drawdown' : 'the capital floor'} gives an estimated date <strong>${Math.abs(saved).toFixed(1)} years</strong> earlier.`}
      Both rows use the same pension settings.</p>`;
    })()}

    <h3>Pensions — ${sim.fi.countsPension ? 'projected benefits' : 'not counted in the plan'} ${infoBtn('draw-age')}</h3>
    ${infoNote('draw-age', `The plan starts each fund at the later of retirement and the selected eligible date.
      Pillar III uses your first contribution year and holding period. Confirm health coverage separately.
      Estimates assume no withdrawals before FIRE. Use the remaining duration for a fund already paying out.`)}
    <table class="mini">
      ${sim.portfolio.perPerson.filter((p) => p.pensionNow > 0 || p.pensionAtUnlock > 1).map((p) => `
        <tr><th>${escapeHtml(p.name)} <span class="muted">${p.deferred
          ? `unlocks ${Math.round(p.unlockYear)} at ${p.unlockAge.toFixed(0)}, taken ${Math.round(p.drawYear)} at ${p.drawAge.toFixed(0)}`
          : `unlocks ${Math.round(p.unlockYear)}, age ${p.unlockAge.toFixed(0)}`}${!p.pensionAgeConfirmed && p.pensionAgeRange
            ? ` — unconfirmed scenario; estimated state-pension age range ${p.pensionAgeRange.min.toFixed(1)}–${p.pensionAgeRange.max.toFixed(1)}` : ''}${!p.pillar3EligibilityKnown
            ? ' — Pillar III excluded: first-contribution year missing' : p.pillar3DrawYear != null && p.pillar3DrawYear !== p.pillar2DrawYear
              ? ` — Pillar II starts ${Math.round(p.pillar2DrawYear)}, Pillar III ${Math.round(p.pillar3DrawYear)}` : ''}</span></th>
        <td>${eur(p.pensionNow)} today · ${eur(p.pensionAtUnlock)} combined at respective draw dates</td></tr>`).join('')}
      ${sim.fi.countsPots ? sim.persons.flatMap(p => p.fundPayments.map(f => `
        <tr><th>${escapeHtml(p.name)} · Pillar ${f.pillar} ${infoBtn('erosion')}
          <span class="muted">${f.start.toFixed(2)}–${f.end.toFixed(2)}</span></th>
          <td>${eur(f.pot)} at start · ${eur(f.annual)}/yr initially</td></tr>`)).join('') : ''}
      ${sim.fi.countsPots && sim.fi.pillarPayout === 'lumpSum' ? sim.fi.lumpSums.map((e) => `<tr><th>${escapeHtml(sim.persons[e.owner].name)}: ${e.kind === 'pillar2' ? 'Pillar II' : 'Pillar III'} lump sum <span class="muted">${e.date.toFixed(1)}</span></th><td>${eur(e.gross)} gross − ${eur(e.tax)} tax = ${eur(e.net)} net; <strong>${eur(e.credited)} counted</strong></td></tr>`).join('') : ''}
      ${sim.fi.countsPots && missingTermsText(sim.persons) ? `<tr class="bad"><th>Missing fund duration</th><td>Payments excluded for ${missingTermsText(sim.persons)}</td></tr>` : ''}
      ${sim.fi.countsPots && sim.persons.some(p => p.fundPayments.length) ? `
      <tr><th>Taken as ${infoBtn('payout')}</th><td><strong>a fund pension</strong> · assumes qualifying tax-free payments · ${payoutYearsText(sim.persons)}</td></tr>
      ${(() => {
        const last = sim.fi.pillarIncomeEndsYear;
        const years = (sim.schedule[sim.schedule.length - 1]?.year ?? 0) + 1 - last;
        if (!Number.isFinite(last) || years <= 0) return '';
        return `<tr><th>Portfolio carries it again after fund payments end</th>
          <td>from ${last.toFixed(2)} · ${years.toFixed(1)} years</td></tr>`;
      })()}
      ${infoRow('erosion', `Fund payments follow the market value of the units redeemed. Returns can increase or decrease payments; there is no guaranteed income floor.`)}
      ${infoRow('payout', `A <em>fondipension</em> is paid out of your own pension fund with no insurer involved,
           and is taxed at <strong>0%</strong> so long as it is paced over the statutory recommended
           duration — remaining life expectancy at the age you start. The plan uses ${payoutYearsText(sim.persons)}. Paced faster it is taxed at
           ${pct(RATES.pillar2.payout.lumpSum)}. Check the recommended duration for each fund at its actual start age with Pensionikeskus. The schedule shows how the portfolio covers expenses after fund payments end.
        <br><br>This applies to Pillars II and III. The state pension is different: it <em>is</em> taxable,
        so it is shown net of income tax after the larger
        ${eur(12 * RATES.basicExemptionPensionAge)} pension-age exemption.`)}` : ''}
      ${sim.fi.policy === 'all' ? sim.persons.map((p) => `
        <tr><th>${escapeHtml(p.name)}: state pension <span class="muted">from ${Math.round(p.statePensionYear)}, ${p.yearsWorkedAtFi == null ? 'service years not supplied — income excluded' : `after ${p.yearsWorkedAtFi.toFixed(0)} Estonian service years`}, net of tax${p.statePensionEarlyYears ? `, drawn ${p.statePensionEarlyYears} ${p.statePensionEarlyYears === 1 ? 'year' : 'years'} early using the 2026 average forecast reduction of ${pct(-p.statePensionAdjustment)} for life` : ''}</span></th>
        <td><strong>${eur(p.statePensionIncome / 12)}</strong>/mo${p.ageAtFi < p.pension.statePensionAge && p.statePensionIfWorkedOn - p.statePensionIncome > 12
          ? ` <span class="muted">vs ${eur(p.statePensionIfWorkedOn / 12)} if working and starting payments at standard pension age</span>` : ''}</td></tr>`).join('') : ''}
    </table>
    <p class="hint">Pension balances grow at your selected real investment return.
      Each fund has its own qualifying date. Check tax conditions before taking money early.</p>` : ''}

    ${coupleOverview(sim)}
    ${sim.fi.ownershipAtFi.length > 1 && reachable ? `
    <h3>Who owns what at FI ${infoBtn('ownership')}</h3>
    ${infoNote('ownership', `Both people stop working on the same date. Each balance includes
      existing assets and that person's share of future savings, with withdrawals and growth
      applied to their own accounts.`)}
    <table class="mini">
      ${sim.fi.ownershipAtFi.map((o, i) => {
        const owner = clean.household.fixedSavingFor;
        const rule = owner == null ? `${allocationPercent(o.share)}% of new savings`
          : owner === i ? `Up to ${eur(clean.household.fixedSavingMonthly)}/month` : 'Remaining savings';
        return `<tr><th>${escapeHtml(o.name)} <span class="muted">age ${o.ageAtFi.toFixed(0)}</span></th><td>${rule} → ${eur(o.portfolio)}</td></tr>`;
      }).join('')}
    </table>
    <p class="hint">Only new savings are split. Existing assets stay with their owners.</p>` : ''}
  `;

  // Echo the computed payment next to the inputs so it can be checked against
  // a bank quote without scrolling to the results.
  const echo = $('mortgageEcho');
  if (sim.house?.loan > 0) {
    const p = clean.household.property.purchase;
    const reset = sim.house.resetMonthly != null
      ? `After ${p.resetMonths} payments the rate changes to ${pct1(p.resetRate)} and the payment becomes ${eur(sim.house.resetMonthly)}/month in completion-date euros. `
      : p.resetRate != null || p.resetMonths != null
        ? 'Rate change ignored. Enter a rate and a positive month before the loan ends. ' : '';
    echo.hidden = false;
    echo.innerHTML =
      `Repayment works out at <strong>${eur(sim.house.monthly)}/month</strong> ` +
      `on ${eur(sim.house.loan)} over ${p.termYears} years at ${pct1(p.rate)} — ` +
      `${eur(sim.house.stressedMonthly)} at the ${pct1(Math.max(p.rate, RATES.mortgage.stressRate))} stress rate. ` +
      reset + `Assumes a standard annuity schedule, and excludes home insurance, which Estonian ` +
      `lenders require.`;
  } else {
    echo.hidden = true;
  }

  $('chart').innerHTML = chart(sim);

  $('plan').innerHTML = `<h3>What to do</h3>` + (plan.length
    ? plan.map((f) => {
        const g = GUIDE[f.link];
        return `
        <article class="finding ${f.severity}">
          <header><h4>${escapeHtml(f.title)}</h4><span class="val">${escapeHtml(f.value)}</span></header>
          <p>${f.detail}${g ? ` <a class="more" href="${g[0]}">${g[1]} →</a>` : ''}</p>
        </article>`;
      }).join('')
    : `<p class="empty">Nothing flagged.</p>`);
}

// -------------------------------------------------------------------- events

// Typing moves the plan into `state` at once, but saving and re-running the
// engine wait until the keys stop for a moment: two full simulations per
// keystroke make a long number laggy to type. A `change` event, a button or
// leaving the page flushes whatever is waiting.
const SETTLE_MS = 150;
let settling = 0;
function commit() {
  clearTimeout(settling);
  settling = 0;
  save(); render();
}
function commitSoon() {
  clearShare();
  clearTimeout(settling);
  settling = setTimeout(commit, SETTLE_MS);
}
addEventListener('pagehide', () => { if (settling) commit(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && settling) commit();
});

function onChange(id) { formToState(id); commitSoon(); }

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.i !== undefined && el.dataset.k) {
    const p = state.persons[+el.dataset.i];
    const raw = el.type === 'checkbox' ? el.checked
      : el.type === 'number' ? (el.value === '' ? null : +el.value / (el.hasAttribute('data-percent') ? 100 : 1))
      : el.value;
    setDeep(p, el.dataset.k, raw);
    if (el.dataset.k === 'name') updatePersonLabels();
    if (['lifeInsurance', 'healthInsurance', 'healthCoveredAfterFi'].includes(el.dataset.k)) renderPeople();
    commitSoon();
    return;
  }
  if (el.id === 'allocMode' || el.id === 'allocAmount') {
    const h = state.household;
    if ($('allocMode').value === 'percent') {
      delete h.fixedSavingFor;
      delete h.fixedSavingMonthly;
    } else {
      h.fixedSavingFor = +$('allocMode').value;
      h.fixedSavingMonthly = Math.max(0, +$('allocAmount').value || 0);
    }
    if (el.id === 'allocMode') updatePersonLabels();
    commitSoon();
    return;
  }
  if (el.id === 'alloc') {
    // Keep imported precision until the user moves the slider.
    el.value = Number(el.value).toFixed(1);
    const s = +el.value / 100;
    state.persons[0].allocationShare = s;
    state.persons[1].allocationShare = 1 - s;
    showAllocation();
    commitSoon();
    return;
  }
  onChange(el.id);
});

document.addEventListener('change', async (e) => {
  // A committed value is shown straight away.
  if (e.target.id === 'buying') { $('houseFields').hidden = !e.target.checked; formToState(); commit(); }
  else if (settling) commit();
  if (e.target.id === 'importFile') {
    const file = e.target.files[0];
    if (!file) return;
    try {
      // Checked before reading: a saved plan is a few kilobytes, and parsing
      // a huge file would freeze the page before sanitise could refuse it.
      if (file.size > MAX_IMPORT_BYTES) {
        throw new Error(`the file is ${(file.size / 1e6).toFixed(1)} MB, and a saved plan ` +
          `is never more than ${MAX_IMPORT_BYTES / 1e6} MB. Nothing was changed.`);
      }
      const before = canonicalPlan(state);
      const parsed = readPlan(JSON.parse(await file.text()));
      if (before !== canonicalPlan(state)) throw new Error('the plan changed during import. Try again.');
      if (!parsed) throw new Error('not a simulator file');
      replacePlan(parsed, `Loaded ${file.name} — ${parsed.persons.length} ` +
        `${parsed.persons.length === 1 ? 'person' : 'people'}.`);
    } catch (err) {
      flash(`Could not read ${file.name}: ${err.message}`, false);
    } finally {
      // Reset so selecting the same file again still fires a change event.
      e.target.value = '';
    }
  }
});

/** A short status message. With `action`, it carries an Undo button and stays
 *  longer, and never disappears while the button has focus. */
function flash(msg, ok = true, action = null) {
  const el = $('status');
  el.textContent = msg;
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-quiet status-action';
    btn.textContent = 'Undo';
    btn.addEventListener('click', () => action());
    el.append(' ', btn);
  }
  el.className = 'status ' + (ok ? 'ok' : 'bad');
  el.hidden = false;
  clearTimeout(flash._t);
  const hide = () => {
    if (el.contains(document.activeElement)) flash._t = setTimeout(hide, 2000);
    else el.hidden = true;
  };
  flash._t = setTimeout(hide, action ? 15000 : 4000);
}

bindExplain(() => render());

document.addEventListener('click', (e) => {
  // Any button works on the plan as typed, so nothing is left waiting.
  if (settling && e.target.closest('button')) commit();
  if (e.target.disabled) return;
  if (e.target.id === 'import') $('importFile').click();
  if (e.target.id === 'addPerson') {
    // The model, the allocation slider and the ownership table are all built
    // for one or two people. Hiding the button is not enough - guard the action.
    if (state.persons.length >= MAX_PERSONS) return;
    state.persons.push(blankPerson('Partner'));
    state.persons[0].allocationShare = 0.5;
    state.persons[1].allocationShare = 0.5;
    save(); renderPeople(); render();
  }
  if (e.target.classList.contains('rm')) {
    const i = +e.target.dataset.i;
    const name = state.persons[i]?.name;
    if (name == null || !confirm(`Remove ${name} and every figure entered for them?`)) return;
    const kept = keepPrevious();
    state.persons.splice(i, 1);
    $('hEquity').value = '';
    if (state.household.property?.purchase) {
      delete state.household.property.purchase.equityShare;
      state.household.property.purchase.paidBy = 'proportional';
    }
    state.persons[0].allocationShare = 1;
    delete state.household.fixedSavingFor;
    delete state.household.fixedSavingMonthly;
    save(); renderPeople(); render();
    flash(`Removed ${name}.`, true, kept ? undoReplace : null);
  }
  if (e.target.id === 'reset') {
    if (confirm('Clear every field and start from an empty form?')) {
      replacePlan(blankState(), 'Cleared. Every field is now empty.');
    }
  }
  if (e.target.id === 'example') {
    if (!confirm('Replace what is here with a fictional example household? Pension balances, service, units and withdrawal duration are illustrative, not official records. Replace them with your own figures before using the plan.')) return;
    replacePlan(exampleState(), 'Loaded an example household — edit any field to make it yours.');
  }
  if (e.target.id === 'erasePlan' && confirm('Delete this browser’s plan and Undo copy? Exported files and shared links will still exist.')) {
    clearTimeout(settling);
    settling = 0;
    previousPlan = null;
    state = blankState();
    clearShare();
    stateToForm();
    render();
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(BACKUP_KEY);
      storedSnapshot = null;
      storagePaused = false;
      $('storageWarning').hidden = true;
      flash('Deleted the saved plan and Undo copy.');
    } catch { flash('Could not delete browser storage. Clear site data in your browser.', false); }
  }
  if (e.target.id === 'shareClose') clearShare();
  if (e.target.id === 'share') {
    const snapshot = JSON.parse(canonicalPlan(state));
    const url = location.origin === 'null'
      ? location.href.split('#')[0] + '#' + HASH_KEY + encodeState(snapshot)
      : location.origin + location.pathname + '#' + HASH_KEY + encodeState(snapshot);
    $('shareBox').hidden = false;
    $('shareUrl').value = url;
    $('shareUrl').select();
    navigator.clipboard?.writeText(url).then(
      () => $('shareUrl').value === url && flash('Link copied — it carries your figures, so share it carefully.'),
      () => $('shareUrl').value === url && flash('Link ready below — select and copy it.'));
  }
  if (e.target.id === 'export') {
    const blob = new Blob([JSON.stringify(JSON.parse(canonicalPlan(state)), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    const href = URL.createObjectURL(blob);
    a.href = href;
    a.download = 'estonian-fire-plan.json';
    a.click();
    // Revoking straight after click() can cancel the download in Safari, which
    // starts reading the blob only after the event has returned.
    setTimeout(() => URL.revokeObjectURL(href), 30000);
    flash('Exported estonian-fire-plan.json');
  }
});

/**
 * Adopt a plan that arrived in the URL, then clear it from the address bar.
 * Opening a link must not quietly wipe a different plan saved here: ask first,
 * and keep the old one for Undo either way.
 */
function adoptShared(next) {
  const differs = canonicalPlan(next) !== canonicalPlan(state);
  const agreed = !differs || isEmptyPlan(state) || confirm(
    'This link carries a different plan from the one saved in this browser.\n\n' +
    'Replace your saved plan with it? You can undo this straight afterwards.');
  if (agreed) {
    if (differs) replacePlan(next, 'Loaded a shared plan from the link.');
    else flash('Loaded a shared plan from the link.');
  }
  // Dropped after saving, so a failure in between cannot lose the plan.
  history.replaceState(null, '', location.pathname + location.search);
  if (!agreed) flash('Kept your saved plan. The shared plan was not loaded.');
}

stateToForm();
render();
if (shared) adoptShared(shared);
else if (sharedError) flash(sharedError, false);

// A link pasted into an already-open tab changes only the fragment, which does
// not reload the page - so listen for it explicitly.
addEventListener('hashchange', () => {
  try {
    const next = fromHash();
    if (next) {
      if (settling) commit();
      adoptShared(next);
    }
  } catch (e) { flash(e.message, false); }
});
