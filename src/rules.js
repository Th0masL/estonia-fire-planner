// Action plan rules.
//
// Each rule inspects the simulated plan and, if it fires, returns a finding with
// a concrete number attached. The point is that nothing here is generic advice:
// every message quantifies what the reader specifically gains or risks.
//
// Severity ordering: critical > important > opportunity > info.

import { RATES } from './rates.js';
import { netFromGross, MONEY_EPSILON } from './calc.js';
import { eur, pct, pct1, escapeHtml, mortgageRatio, fundingGap } from './format.js';

const SEVERITY_ORDER = { critical: 0, important: 1, opportunity: 2, info: 3 };

// Titles and values are plain text. Details contain authored HTML; escape any
// user text at interpolation sites in details, not in the underlying plan.
/** @returns {Array<{id,severity,title,detail,value,link}>} */
export function actionPlan(sim, input) {
  const out = [];
  const add = (f) => out.push(f);
  const people = sim.persons;
  const hh = input.household;
  const a = sim.assumptions;

  if (a.pensionPolicy === 'all') {
    for (const [i, p] of people.entries()) {
      if (p.grossAnnual >= RATES.minimumAnnualWageForPension) continue;
      add({
        id: `pension-contributions-unverified-${i}`, severity: 'important', link: 'pensions',
        title: `${p.name || 'This person'}: verify pension contribution assumptions`,
        value: `${p.estimatedServicePerYear.toFixed(2)} estimated service years/year`,
        detail: `Future service and pension units are estimated from entered gross salary only. ` +
          `Employer minimum social-tax payments, exemptions and state-paid contributions are ` +
          `not inferred. A net-income override is not evidence of pension contributions. ` +
          `Check payroll and the official pension record before relying on the projected ` +
          `eligibility or income; the actual result may differ.`,
      });
    }
  }

  // ---------------------------------------------------------------- critical

  // Age and employment only identify a route to investigate. They do not prove
  // marriage/registered partnership, dependency, insured status or approval.
  const someoneEmployed = people.some((p) => p.employed);
  for (const p of people) {
    const yearsToPension = p.pension.statePensionAge - p.ageNow;
    const possibleSpouseRoute = someoneEmployed && !p.employed &&
      yearsToPension <= RATES.healthInsurance.dependentSpouseNearPensionYears &&
      yearsToPension >= 0;
    if (possibleSpouseRoute && !p.healthInsurance) {
      add({
        id: 'dependent-spouse-cover', severity: 'opportunity', link: 'health-insurance',
        title: `${p.name || 'This person'}: check dependent-partner coverage`,
        value: 'Eligibility not confirmed',
        detail:
          `A near-pension-age dependent spouse or registered partner may qualify through an ` +
          `insured supporting partner. These inputs do not establish legal partnership, ` +
          `dependency, the applicable age boundary or the supporting person's insured status. ` +
          `Apply to Tervisekassa and confirm the dates before removing any insurance budget. ` +
          `Stopping work is not necessarily the date coverage ends. This possible route does ` +
          `not suppress the unconfirmed-coverage warning or change the projection.`,
      });
    }
    const insured = p.employed || p.healthInsurance;
    if (!insured) {
      add({
        id: 'health-insurance-gap', severity: 'critical', link: 'health-insurance',
        title: `${p.name || 'This person'} may have no health insurance`,
        value: eur(RATES.healthInsurance.voluntaryMonthly) + '/month',
        detail:
          `The plan does not confirm current health coverage. Check employment, family, ` +
          `state-pension and other eligible routes with Tervisekassa. Eligible registered ` +
          `unemployed people can have insurance without receiving unemployment benefit; ` +
          `confirm registration conditions and coverage dates with Töötukassa. ` +
          `If no other route applies, the published voluntary premium is ` +
          `${eur(RATES.healthInsurance.voluntaryMonthly)}/month. The contract lasts one year, ` +
          `normally starts after one month and has specified termination conditions; signing ` +
          `while existing cover is valid can preserve continuity. Co-payments remain. ` +
          `Temporary coverage is not a confirmed lifelong coverage start.`,
      });
    }
  }

  if (!input.excludeCrypto) {
    for (const p of people.filter((x) => (x.assets?.crypto || 0) > 0)) {
      if (!p.assets?.cryptoMicaEligible) {
        add({
          id: `crypto-tax-${p.name}`, severity: 'important', link: 'portfolio',
          title: `${p.name}: crypto tax treatment is not confirmed`,
          value: eur(p.cryptoTaxReserve) + ' gain-tax reserve',
          detail: `The plan reserves ${pct1(RATES.crypto.taxRate)} of gains using the entered cost basis. Loss offsets and ` +
            `investment-account eligibility depend on acquisition through a MiCA-authorised ` +
            `provider; confirm the provider and transaction date before counting the balance.`,
        });
      }
    }
  }

  const hasDependents = !!hh.hasDependents;
  const takingMortgage = sim.house?.loan > 0;

  // Leaning on the pension is a legitimate choice, but it introduces failure
  // modes the perpetual model does not have. Each one gets said out loud.
  if (sim.fi.bridging && Number.isFinite(sim.timeline.yearsToFi)) {
    const stateTotal = sim.schedule.reduce((sum, row) => sum + row.fromState, 0);
    if (stateTotal > 0) {
      const total = sim.schedule.reduce((sum, row) => sum + row.fromPots, stateTotal);
      add({
        id: 'depends-on-state-pension', severity: 'important', link: 'pensions',
        title: 'The plan includes state pension payments',
        value: pct(stateTotal / total) + ' of recurring pension income over retirement',
        detail: 'Check your own record with SKA. Compare the plan with a lower state pension share to see how much the result changes.',
      });
    }

    const paying = people.filter(p => p.fundPayments.some(f => f.annual > 0));
    if (sim.fi.countsPots && paying.length) {
      // One person throughout: whoever's pots stop last, at their own age, and
      // the years from then to the end of the plan (the youngest's planning age).
      const last = paying.reduce((x, y) => y.pillarIncomeEndYear > x.pillarIncomeEndYear ? y : x);
      const endAge = last.pillarIncomeEndAge;
      const alone = Math.max(0, sim.timeline.planEndYear - last.pillarIncomeEndYear);
      add({
        id: 'payout-runs-out', severity: 'important', link: 'pensions',
        title: `Pension pots run dry at ${endAge.toFixed(0)}`,
        value: `${alone.toFixed(0)} years to cover after`,
        detail:
          `A fund pension is paced over the recommended duration and then stops — it is not a ` +
          `lifetime income. From ${Math.round(last.pillarIncomeEndYear)} the portfolio carries ` +
          `the household again${stateTotal > 0 ? ', with the modeled state pension' : ' alone'}, ` +
          `for the last ${alone.toFixed(0)} years of the plan${people.length > 1 ? '' : ` to ${sim.assumptions.planToAge}`}. That is priced ` +
          `into the target above. The advantage ` +
          `is that it depends on no insurer: you take it through your own pension fund.`,
      });
    }

    // The portfolio is deliberately run down to meet the pension. That makes a
    // bad first decade unrecoverable in a way the perpetual target is not.
    const bridge = sim.timeline.bridgeYears;
    if (bridge > 0) {
      add({
        id: 'bridge-sequence-risk', severity: 'info', link: 'risks',
        title: `${bridge.toFixed(0)} years until the last planned pension start`,
        value: eur(sim.spending.perpetual) + '/yr',
        detail:
          `Check the schedule for income and portfolio withdrawals before each pension starts. ` +
          `Poor early returns can increase the risk of running out of money.`,
      });
    }
  }

  if (sim.fi.countsPots) {
    for (const p of people) {
      if (!p.pensionTermsKnown) {
        add({
          id: `pension-terms-${p.name}`, severity: 'critical', link: 'pensions',
          title: `${p.name}: pension income cannot be verified`,
          value: `Pillar ${p.missingDurations.join(' and ')} payments excluded`,
          detail: `Enter the recommended tax-free duration returned by Pensionikeskus. It depends on ` +
              `age and the applicable Statistics Estonia life table.`,
        });
      }
      if (!p.pillar3EligibilityKnown) {
        add({
          id: `pillar3-date-${p.name}`, severity: 'critical', link: 'pensions',
          title: `${p.name}: Pillar III access date is unknown`,
          value: 'Pillar III income excluded',
          detail: `Enter the year of the first Pillar III contribution. Accounts first funded by ` +
            `2020 and those first funded from 2021 have different favorable-withdrawal ages, and ` +
            `the five-year holding condition also applies.`,
        });
      }
    }
  }

  // A coefficient in the hundreds can only be the portal's three-decimal display
  // entered without dividing. Silently accepting it would produce a state pension
  // of hundreds of thousands a month, presented with a straight face.
  for (const p of people) {
    if (p.pillar1UnitsKnown && p.pillar1UnitsSoFar > 200) {
      add({
        id: 'pension-units-scale', severity: 'critical', link: 'pensions',
        title: `${p.name || 'This person'}: the pension units look a thousand times too big`,
        value: p.pillar1UnitsSoFar.toLocaleString('en-IE') + ' entered',
        detail:
          `The law writes these coefficients to three decimals — a year at the average wage earns ` +
          `1,000, meaning one — and the portal often shows them with the separator dropped. A ` +
          `figure like 14620 means 14.620. Divide by a thousand: ` +
          `${(p.pillar1UnitsSoFar / 1000).toFixed(3)} is almost certainly what was meant. A whole ` +
          `career is a few dozen units, never hundreds.`,
      });
    }
  }

  const requested = sim.fi.statePensionEarlyRequested;
  for (const [i, p] of people.entries()) {
    const allowed = p.statePensionEarlyYears;
    if (allowed >= requested) continue;
    const need = RATES.pillar1.earlyDrawingServiceYears[requested];
    add({
      id: `early-pension-service-${i}`, severity: 'important', link: 'pensions',
      title: `${p.name}: early state pension request reduced`,
      value: allowed ? `${allowed} of ${requested} years early` : 'Standard pension age used',
      detail: `Drawing ${requested} ${requested === 1 ? 'year' : 'years'} early requires ${need} years of service by the requested start date. ` +
        (p.serviceYearsKnown
          ? 'The plan could not confirm enough service at that date across both retirement scenarios.'
          : 'Enter this person’s Estonian pension service to check eligibility.'),
    });
  }

  if (sim.fi.policy === 'all' && Number.isFinite(sim.timeline.yearsToFi)) {
    for (const p of people) {
      const lost = p.statePensionIfWorkedOn - p.statePensionIncome;
      if (lost > 12 * 25 && p.ageAtFi < p.pension.statePensionAge) {
        add({
          id: 'state-pension-forgone', severity: 'info', link: 'pensions',
          title: `${p.name}: lower projected state pension`,
          value: eur(lost / 12) + '/month',
          detail: `The plan counts ${eur(p.statePensionIncome / 12)} a month at the planned start, compared with ` +
            `${eur(p.statePensionIfWorkedOn / 12)} if you work until standard pension age and start drawing then. ` +
            (p.statePensionEarlyYears
              ? 'The comparison includes the early withdrawal reduction and the tax treatment at each start date.'
              : 'Stopping work earlier leaves fewer years to earn pension units.'),
        });
      }
    }
  }
  const uncovered = people.filter((p) => !p.lifeInsurance);
  if ((hasDependents || takingMortgage) && uncovered.length) {
    add({
      id: 'no-life-cover', severity: 'critical', link: 'household',
      title: people.length > 1 && uncovered.length === 1
        ? `${uncovered[0].name}: review life-cover needs`
        : 'Review household life-cover needs',
      value: takingMortgage ? eur(sim.house.loan) + ' of debt' : 'dependents',
      detail:
        `Life cover is not recorded for ` +
        `${uncovered.length === people.length ? 'the adults in this plan' : escapeHtml(uncovered[0].name)}. ` +
        `Estimate the household shortfall after loss of income or unpaid care, allowing for ` +
        `accessible assets, debts, survivor income and existing benefits. Compare actual policy ` +
        `terms and quotes before choosing cover. The life-cover checkbox does not establish ` +
        `adequacy and does not record separate disability or critical-illness cover; review ` +
        `those risks separately. No relative claim probability or required sum is calculated.`,
    });
  }

  if (sim.house?.firstGapMonth) {
    add({
      id: 'house-funding-shortfall', severity: 'critical', link: 'property',
      title: 'The budget runs short before paying for the home',
      value: `Month ${sim.house.firstGapMonth}`,
      detail: `Cash and investments cannot cover living costs through completion. Review the budget before the purchase. Later income cannot pay earlier bills.`,
    });
  } else if (sim.house?.fundingShortfall > 0) {
    add({
      id: 'house-funding-shortfall', severity: 'critical', link: 'property',
      title: 'The planned purchase is not funded',
      value: fundingGap(sim.house.fundingShortfall) + ' short',
      detail: `On the completion date the projected accessible balance does not cover the ` +
        `deposit, transaction and moving costs while retaining the selected emergency reserve. ` +
        `The simulator therefore does not report an FI date.`,
    });
  }

  const houseCash = people.reduce((s, p) => s + (p.assets?.cash || 0), 0);
  if (sim.house && hh.property?.purchase?.monthsAway <= 36 &&
      houseCash + MONEY_EPSILON < sim.house.totalReserve) {
    add({
      id: 'house-fund-at-risk', severity: 'important', link: 'property',
      title: 'Near-term house reserve is not identified as cash',
      value: eur(sim.house.cashToComplete),
      detail:
        `Entered cash is below the completion reserve, so some funding must come from future ` +
        `saving or investment/brokerage balances. The simulator cannot see their instruments. ` +
        `Confirm that money needed within three years is not exposed to equity drawdown risk.`,
    });
  }

  // --------------------------------------------------------------- important

  for (const p of people) {
    const p3 = p.pillar3;
    if (p3.unclaimed > 1) {
      add({
        id: 'pillar3-unused', severity: 'important', link: 'pensions',
        title: `${p.name || 'You'}: Pillar III allowance not fully used`,
        value: eur(p3.unclaimed) + '/year unclaimed',
        detail:
          `Contributing ${eur(p3.cap)} a year — the lower of ${pct(RATES.pillar3.maxShareOfGross)} of gross and ` +
          `${eur(RATES.pillar3.maxAnnual)} — returns ${eur(p3.maxRefund)} of income tax. ` +
          `The money goes in pre-tax, so it beats the same amount in an investment account ` +
          `even if withdrawn early at the full ${pct1(RATES.incomeTax)}. Pay by personal transfer rather than ` +
          `payroll deduction if a mortgage application is pending.`,
      });
    }
    if (p3.wasted > 1 && (p.pillar3Annual ?? 0) > 0) {
      add({
        id: 'pillar3-no-refund', severity: 'important', link: 'pensions',
        title: `${p.name || 'This person'}: Pillar III refund is limited`,
        value: eur(p3.refund) + '/year estimated refund',
        detail:
          `The full ${eur(p3.contribution)} payment enters the pension pot, but only ` +
          `${eur(p3.deductible)} is within the modeled deduction allowance. The refund also ` +
          `depends on available income tax. This salary-only estimate excludes other taxable ` +
          `income and deductions; it is not a full tax-return calculation.`,
      });
    }
  }

  const totalInvested = people.reduce((s, p) => s +
    (p.assets?.investmentAccount || 0) + (p.assets?.brokerage || 0), 0);
  const totalLiquid = people.reduce(
    (s, p) => s + (p.assets?.cash || 0) + (p.assets?.investmentAccount || 0) +
      (p.assets?.brokerage || 0), 0);
  if (totalInvested === 0 && totalLiquid > 10_000) {
    add({
      id: 'no-equity', severity: 'important', link: 'portfolio',
      title: 'No invested assets entered',
      value: eur(totalLiquid) + ' liquid',
      detail:
        `Existing cash keeps the entered cash real return, including after FIRE. Future ` +
        `investable savings use the investment return. Check that both assumptions reflect ` +
        `your plan, and enter any actual investment or brokerage balances separately.`,
    });
  }

  // The guarantee is per depositor PER BANK, and the tool is told one cash total
  // with no idea how it is split. So this can only ever be a prompt to check -
  // calling it "unguaranteed" asserts something the model cannot know.
  for (const p of people) {
    const cash = p.assets?.cash || 0;
    if (cash > RATES.protection.depositGuarantee) {
      const banks = Math.ceil(cash / RATES.protection.depositGuarantee);
      add({
        id: 'above-deposit-guarantee', severity: 'info', link: 'protection',
        title: `${p.name || 'You'}: check how many banks the cash sits in`,
        value: `${banks} needed to cover ${eur(cash)}`,
        detail:
          `The guarantee is ${eur(RATES.protection.depositGuarantee)} per depositor ` +
          `<strong>per bank</strong>, including interest on eligible deposits. At one bank, ${eur(cash - RATES.protection.depositGuarantee)} would exceed the standard limit. Check each holder's combined deposits at each licensed bank. Money market funds have no deposit guarantee.`,
      });
    }
  }

  // These two are not optimisations to consider - they describe a purchase the
  // regulator will not permit, so the plan as entered cannot happen. That ranks
  // above anything about using an allowance better.
  if (sim.house && !sim.house.withinLtvLimit) {
    add({
      id: 'ltv-too-high', severity: 'critical', link: 'property',
      title: 'Check the loan against the standard LTV limit',
      value: Number.isFinite(sim.house.ltv) ? mortgageRatio(sim.house.ltv, RATES.mortgage.maxLtv, sim.house.withinLtvLimit) : 'No positive collateral value',
      detail: `Bank of Estonia caps housing loans at ${pct(RATES.mortgage.maxLtv)} LTV ` +
        `(${pct(RATES.mortgage.maxLtvWithKredEx)} with a KredEx guarantee). Ask the bank about eligibility, valuation and possible exceptions.`,
    });
  }
  if (takingMortgage && !sim.house.withinDstiLimit) {
    const noIncome = !Number.isFinite(sim.house.dsti);
    const ratio = mortgageRatio(sim.house.dsti, RATES.mortgage.maxDsti, sim.house.withinDstiLimit);
    add({
      id: 'dsti-too-high', severity: 'critical', link: 'property',
      title: noIncome ? 'Cannot calculate mortgage affordability' : 'The loan exceeds the regulatory DSTI baseline',
      value: noIncome ? 'No positive net income' : ratio,
      detail: noIncome ? 'The household has no positive net income at purchase. The planner cannot calculate a debt-to-income ratio for these payments.'
        : `Stress-tested at ${pct1(Math.max(hh.property.purchase.rate, RATES.mortgage.stressRate))}, payments are ${ratio.toLowerCase()} ` +
        `of net income against a ${pct(RATES.mortgage.maxDsti)} baseline. A bank would normally ` +
        `decline or require a smaller loan; only its limited regulatory exception quota can depart from it.`,
    });
  }

  // -------------------------------------------------------------- opportunity

  const idleCash = people.reduce((s, p) => s + (p.assets?.cash || 0), 0);
  const protectedCash = Math.max(sim.house?.totalReserve || 0, a.retirementCashReserve || 0);
  const excessCash = Math.max(0, idleCash - protectedCash);
  // Compare real purchasing-power returns, not a nominal yield with a real input.
  // This legacy scenario is not a live quote or a modeled after-tax product return.
  const scenarioReal = (1 + RATES.marketRates.moneyMarketFundNet) / (1 + a.inflation) - 1;
  const spread = scenarioReal - (a.cashRealReturn || 0);
  if (excessCash > 25_000 && spread > 1e-12) {
    const forgone = excessCash * spread;
    add({
      id: 'idle-cash', severity: 'opportunity', link: 'portfolio',
      title: 'Compare returns on unreserved cash',
      value: '~' + eur(forgone) + '/yr real difference',
      detail:
        `Illustration using the unverified ${RATES.marketRates.asOf} nominal money-market ` +
        `assumption of ${pct1(RATES.marketRates.moneyMarketFundNet)}: at ${pct1(a.inflation)} inflation, ` +
        `that is ${pct1(scenarioReal)} real, compared with your ${pct1(a.cashRealReturn || 0)} real cash return. ` +
        `The difference is before personal tax and is not guaranteed savings or a current offer. ` +
        `Purchase reserves and the protected emergency reserve are excluded without double counting. ` +
        `Check actual yield, fees, risk and investment-account eligibility ` +
        `before moving money needed for a known near-term purpose.`,
    });
  }

  for (const p of people) {
    const held = (p.assets?.investmentAccount || 0);
    if (held > 100_000) {
      add({
        id: 'custody-fee', severity: 'info', link: 'portfolio',
        title: `${p.name || 'You'}: check the custody tariff above €100k`,
        value: 'provider-specific',
        detail:
          `This estimate applies only if the assets are held under the LHV-style custody tariff ` +
          `encoded in the assumptions. Providers and instruments differ; verify the actual tariff ` +
          `before treating this as a saving.`,
      });
    }
  }

  const nonEarners = people.filter((p) => !p.employed);
  if (nonEarners.length && someoneEmployed && people.length > 1) {
    const gross = 12_000;
    const avoided = nonEarners[0].healthInsurance ? 12 * (nonEarners[0].healthInsuranceMonthly ?? RATES.healthInsurance.voluntaryMonthly) : 0;
    const gain = netFromGross(gross).net + avoided;
    // What the next euro keeps: a first euro inside the unused exemption, and a
    // euro on top of a salary well above it (default Pillar II rate for both).
    const firstEuro = netFromGross(1).net;
    const highEarner = netFromGross(100_001).net - netFromGross(100_000).net;
    add({
      id: 'partner-could-work', severity: 'opportunity', link: 'household',
      title: 'A second income is worth more than its size suggests',
      value: '~' + eur(gain) + '/year',
      detail:
        `An unused basic exemption means the first ${eur(12 * RATES.basicExemptionMonthly)} of ` +
        `a second salary is free of income tax, netting about ${pct(firstEuro)} against the ` +
        `~${pct(highEarner)} a high earner keeps of a marginal euro. A ${eur(gross)}/year job is worth roughly ${eur(gain)} ${avoided ? 'if the current voluntary premium ends' : 'with no assumed health saving'}. Check coverage and any existing income first.`,
    });
  }

  if (sim.timeline.coastToPensionUnlock) {
    const c = sim.timeline.coastToPensionUnlock;
    add({
      id: 'coast-fire', severity: 'info', link: 'basics',
      title: c.years <= 0 ? 'You have already reached CoastFIRE' : 'CoastFIRE is within reach',
      value: c.years <= 0 ? 'now' : `age ${c.age.toFixed(0)}`,
      detail:
        `From that point no further accessible-portfolio saving is needed to fund retirement ` +
        `at pension access. Configured earnings and pension contributions continue; spending ` +
        `deficits still draw down assets. Configured salary breaks still apply.`,
    });
  }

  // --------------------------------------------------------------------- info

  if (sim.timeline.bridgeYears > 0) {
    add({
      id: 'bridge', severity: 'info', link: 'pensions',
      title: 'Bridge to pension access',
      value: sim.timeline.bridgeYears.toFixed(0) + ' years',
      detail:
        `Pillar II retirement access starts five years before state pension age` +
        (sim.timeline.pensionPerPerson.length > 1
          ? `, and each person has their own date — ` +
            sim.timeline.pensionPerPerson
              .map((x) => `${escapeHtml(x.name)} at ${x.unlockAge.toFixed(0)} in ${Math.round(x.unlockYear)}`)
              .join(', ') + `. The longer wait is the one that binds`
          : `, projected at about ${sim.timeline.pension.pillarUnlockAge.toFixed(0)} for this birth year`) +
        (sim.fi.countsPots
          ? `. See the schedule for each fund's payments and any gap to cover from savings.`
          : `. The plan excludes pension balances entirely.`),
    });
  }

  return out.sort((x, y) => SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity]);
}
