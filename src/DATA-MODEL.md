# Data model

<!-- Every figure below is illustrative. This file is published; nothing in it
     describes a real person. -->

The single shape passed to `simulate()`, persisted to `localStorage`, written by
Export, and carried in a share link. Changing it means touching the engine, the
form, persistence, the share encoder and the test fixtures — so change it
deliberately.

It lives in `state.js`, which owns the defaults, the share-link codec and
`sanitise()`. That module is the **trust boundary**: a share link is a string a
stranger can edit and an exported file is a file anyone can hand-edit, so
nothing reaches the engine before `sanitise()` has repaired it. It is covered by
`test/roundtrip.mjs` and `test/robustness.mjs`.

`readPlan()` checks the structure of file, link and stored plans before applying
defaults. It requires spending, income, assets, birth year and core assumptions.
The form, export and share link use the same normalized values. Planning ages
round up to a whole year and birth years round to the nearest year. Monetary
inputs above `2^46 - 1` euros in absolute value exceed the supported range.
This input limit does not guarantee cent accuracy over a long projection.

```jsonc
{
  "version": 3,
  "currentYear": 2026,          // optional; defaults to RATES.year
  "excludeCrypto": true,        // crypto counts toward FI only when false

  "household": {
    "hasDependents": true,      // drives the life-cover finding, nothing else
    "spending": {               // all EUR per month
      "housing": 700,          // rent or current mortgage + running costs
      "childCosts": 250,        // net of any allowances received
      "childCostsEndYear": 2044, // null means no assumed end
      "other": 900,
      "buffer": 200            // irregular costs: car, dentist, travel
    },
    "rentalIncomeNetMonthly": 0,   // legacy; attributed to persons[0]
    "property": {
      "purchase": {
        "price": 260000,
        "deposit": 45000,
        "termYears": 30,
        "rate": 0.04,                 // decimal, not percent
        "runningCostsMonthly": 300,   // excludes the mortgage payment
        "movingCosts": 8000,         // removals and furnishing, one-off
        "monthsAway": 12,
        "collateralValue": 260000,
        "otherDebtMonthly": 0,  // payments also reduce available household cash
        "otherDebtMonths": 0,   // months remaining from today, zero or absent means ongoing
        "paidBy": "proportional"      // or a person index
      }
    }
  },

  "persons": [                  // one or two
    {
      "name": "You",
      "birthYear": 1988,
      "income": {
        "grossMonthly": 3400,
        "netMonthly": 2680,    // optional; overrides the tax model when given
        "otherNetMonthly": 0    // rental etc., belongs to this person
      },
      "assets": {
        "cash": 24000,            // counted
        "investmentAccount": 0,    // gross value; withdrawals reserve tax explicitly
        "investmentAccountContributions": 0, // unused contribution allowance after prior withdrawals
        "pillar2": 21000,          // excluded — locked until unlock age
        "pillar3": 0,              // excluded
        "crypto": 4000           // excluded unless excludeCrypto is false
      },
      "investmentDestination": "investmentAccount", // or brokerage; future savings/receipts
      "pillar2Rate": 0.02,      // optional; 2%, 4% or 6%
      "pillar3Annual": 0,       // contribution, not balance
      "pillar3FirstContributionYear": null,
      "fundPensionYears": null,    // official Pensionikeskus duration
      "lifeInsurance": false,      // pays for term life cover
      "lifeInsuranceMonthly": 0,   // premium; deducted only when the flag is set
      "healthInsurance": false,    // pays for a voluntary Tervisekassa contract
      "healthInsuranceMonthly": 272,  // defaults from rates.js, editable
      "healthCoveredAfterFi": false,
      "yearsWorkedEstonia": 12,    // separate statutory service input
      "yearsWorkedEuEea": 0,
      "nationalPensionEligible": false,
      "pillar1Units": null,        // accrued Pillar I coefficient from the SKA
                                   // portal; exact, and beats any estimate
      "allocationShare": 0.5    // share of *future* savings, normalised
    }
  ],

  "assumptions": {
    "realReturn": 0.05,         // IA/pensions: after fees/inflation, before withdrawal tax
    "brokerageRealReturn": 0.05, // ordinary investments: after expected tax drag
    "cashRealReturn": 0,
    "retirementCashReserve": 0, // protected household cash, today's euros, from FI onward
    "swr": 0.035,
    "spendingGrowth": 0,        // real, i.e. ON TOP of inflation, after FI
    "pensionPolicy": "ignore",  // "ignore" | "ownPots" | "all"
    "pillarDrawAge": "unlock",  // "unlock" | "statePension"
    "pillarPayout": "fundPension", // "fundPension" | "lumpSum"
    "pensionLumpSumInvestedShare": 0, // 0–1 of net counted proceeds; rest is cash
    "transactionCostRate": 0.02,
    "emergencyFundMonths": 6
  }
}
```

## Rules the engine relies on

**Income is pooled, spending is shared.** There is one household FI target and
one FI *date*; people reach it at whatever age they happen to be.

**New savings.** Percentage mode uses each person's `allocationShare`.
For two people, optional `household.fixedSavingFor` (0 or 1) selects a person
to receive up to `household.fixedSavingMonthly` in real euros per month.
The other person gets any remainder. Recalculate with each change in surplus,
prorate partial months and keep each person's investment destination. No
internal transfer changes income, pension accrual or deficit funding. Removing
a person clears the fixed target. Older plans default to percentage mode.

Existing assets stay with whoever holds them. To change who owns existing money, move it between people in
the inputs — the model will not redistribute it.

**Optional person scenarios.** `pauseAfterMonths` and `pauseMonths` define
a salary gap measured from projection start. Salary, estimated service and
pension contributions pause. Other income and insurance continue. The annual
rates `accountReturn` and `brokerageReturn` override accessible returns only.
`managementFee` multiplies each annual investment growth factor by one minus
the fee, including under stress. `monthlyFee` comes from each positive allocation,
prorated for partial months, before depositing the remainder. The fixed target
is net of this fee. No fee is charged on pension receipts or withdrawals.
Missing options retain the household rates and zero additional costs.

**Accessible assets and pensions are separate streams.** Cash and the
gross value of `investmentAccount` accumulate toward the bridge; withdrawals
fund spending plus any tax reserve using each person's nominal allowance;
crypto joins only when `excludeCrypto` is false. Pension pots remain locked and
can reduce later portfolio withdrawals only when the policy counts them and the
required access/payout evidence is supplied.

**Cover is per person, and premiums are outgoings.** Life cover protects one
life; a health contract insures one person. Both belong to a person rather than
the household, both reduce what can be invested, and neither becomes an asset.

**Health cover is dated per person.** `healthInsurance` records a voluntary
contract paid today. `healthCoveredAfterFi` confirms ongoing cover without an
additional premium from FI onward. Otherwise optional `healthCoverageFromYear`
sets the confirmed start of such coverage; null/missing means unknown. It is
independent of pension income policy, trust and estimated pension age. Unknown
coverage means premiums throughout the horizon and in the perpetual capital
floor. Dated premium PV is reported only within the planning horizon, not as
an infinite lifetime cost. Other medical expenses remain in household spending.
Legacy plans retain their inputs but no longer receive automatic age-based
coverage; the UI asks users to review the changed assumption. This optional
field needs no conversion of old values and retains the existing data version.
Reference: [Tervisekassa insured equivalents](https://tervisekassa.ee/en/people/health-insurance/persons-equivalent-insured-persons),
checked 19 September 2026. An entered date is a user confirmation, not a verified
legal entitlement; temporary routes need review before being treated as ongoing.

**`portfolioEnd` sets the target.** In perpetual mode it is
the selected SWR capital-floor heuristic. It is tested through `planToAge` and
must not be described as a guarantee of lasting forever. In drawdown mode it is
whatever the portfolio must be **on the day work stops**, because the balance is
allowed to run down by the planning age. `fi.number` follows the selected mode;
`fi.perpetualNumber` retains the capital-floor result, and
`fi.yearsPerpetual` / `fi.yearsBridged` retain both dates.

**The FI date and the pension are solved together, not in sequence.**
Contributions stop the day work stops, so a later FI date buys a bigger pension,
which permits an earlier date. The engine bisects on the stop date with a full
drawdown simulation inside, rather than computing a target and then a date.

**Pillar II and Pillar III have separate legal dates.** Pillar II opens at state
pension age −5. Pillar III also depends on the first-contribution year and the
five-year holding period, with grandfathering for holdings acquired by 2020.
Each fund starts at the later of FI and the selected qualifying date. The optional
`pillar3PayoutYears` overrides the shared `fundPensionYears` duration and
works even if the shared duration is blank. The planner excludes only the
fund missing its duration. A fund with no projected balance needs no duration.
Enter whole years from 1 to 60 or leave the field blank. Invalid durations
block loading or saving the plan. These input limits do not establish eligibility.
Use the remaining balance and duration for an existing payout.

Leave unknown pension units, Estonian service years and the first Pillar III
contribution year blank. A recorded zero is different from an unknown value.
Invalid pension units, service years or contribution years block loading and
saving. The first contribution year must be a whole calendar year.

The capital floor applies from the opening date. Each eligible annual net state
pension is divided by the SWR and discounted back to the check date at that
rate for the years until receipt. This planning convention gives zero credit
for missing entitlement or zero trust. The cash-flow test separately checks
each year's actual payments. Salary uses the opening year's payroll assumptions.
Mid-year eligibility changes and simultaneous salary and pension tax require
a personal payroll estimate.

**Everything is in real terms.** `realReturn` is net of inflation, so every
figure the tool shows is in today's money. Fixed nominal flows need explicit
conversion; real returns must not be deflated again. `spendingGrowth` is the different question: whether the same life gets
more expensive *faster* than the general index. It applies from the FI date
onward, and it turns the perpetual target from `spending / swr` into
`spending / (swr - growth)` — infinite when growth reaches the withdrawal rate,
which is the honest answer rather than a large finite number.

**Projection year is not the rule year.** The browser starts projections in its
current calendar year. `RATES.year` identifies the loaded rule set and
`RATES.lastVerified` records its baseline review metadata; neither is changed by
the clock. Both calculators disclose all three and warn when projection/rule years
differ, including a historical mismatch. Individual rules may have separate source
checks; the baseline date is not a claim that every rule was freshly reverified.
The notice refreshes during normal rendering and on reload. It does not forecast
law changes or certify that the loaded rules apply to every future projection year.

Fund-pension income follows the modeled fund return until its entered duration ends.

**Fund withdrawals by default.** Insurer annuities are not modeled. Old annuity selections
normalize to fundPension; obsolete monthly quotes are discarded on load and never
used by the engine. Existing official fund durations are retained. Missing durations
remain unknown (income is excluded), rather than assuming a 20-year payout. (The
standalone pension page's `pillarProjection` still divides its pot by 20 years,
labelled there as a scale illustration, not a payout; the simulator never uses it.) The
remaining portfolio must cover expenses after fund payments stop. No income is
created from an empty fund.

### Optional lump sum

`pillarPayout: "lumpSum"` transfers each eligible Pillar II/III pot once into its
owner's accessible assets; it produces no recurring fund income. Transfer occurs
at the later of the selected qualifying draw date and FI. Working-year lump-sum
withdrawals and early taxable exits are not supported. Pension assets remain
invested and contributions continue while working until that modeled transfer.
Unknown Pillar III eligibility excludes that pot, not the known Pillar II pot.

Standard Estonian-resident withholding is modeled as 10% of the entire pot:
€100,000 gross − €10,000 tax = €90,000 net. The trust percentage applies to that
net capital, not to the tax rate. `pensionLumpSumInvestedShare` (0–1, default 0)
allocates counted proceeds between investments and cash, preserving ownership.
An allocation of 60% puts €54,000 into investments and €36,000 into cash at full
trust. Existing accessible assets are not reallocated. An ignored pension or 0%
trust contributes zero capital. Quotes from the removed annuity mode stay unused.

The solver, schedule, coast and stress calculations share dated receipt events.
Retirement spending is withdrawn monthly. A receipt within a month splits
the month into prorated periods. A receipt cannot repair a prior shortfall. Schedule fields `lumpGross`,
`lumpTax` and `lumpNet` are annual totals (the latter is counted after trust), not
monthly income. Opening accessible assets exclude that year's receipts, so
closing = opening + counted receipts − spending withdrawals − investment-account
tax reserves + cash/investment growth.
The FIRE target continues to mean required accessible assets before receipts.

Rate source checked 20 September 2026: [EMTA pension taxation](https://www.emta.ee/en/private-client/taxes-and-payment/taxable-income/pension-and-insurance-indemnities).
Special exemptions, non-resident treaty treatment, possible tax-return refunds,
and future law changes are not inferred. Reinvested proceeds follow the owner's
`investmentDestination`; investment-account deposits increase nominal allowance.
Ordinary brokerage retains the after-tax-return approximation. Stress affects both accessible investments and pension capital
before receipt; an initial crash precedes that year's pension receipts. Once paid,
proceeds follow their chosen cash/investment allocation without a second crash.

**Pillar I amount and eligibility use different evidence.** `pillar1Units` is
authoritative for the accrued amount; `yearsWorkedEstonia` is a separate explicit
input for statutory eligibility. One is never inferred from the other. EU/EEA
service may establish entitlement, but the simulator excludes the amount where
an official cross-border pro-rata calculation is required.

The early state pension request applies only when counting all pillars. Switching
to funded pensions alone retains the request for later but uses standard pension
age for deferred withdrawals. The planner checks each person's service separately.
The monthly comparison assumes continued work until standard pension age, with
payments starting then and the pension-age tax allowance applied.

**Pillar I is reported net, Pillars II and III gross.** A qualifying fund pension is 0%-taxed
so gross and net are the same thing; the state pension is ordinary taxable
income, charged at `incomeTax` above the larger `basicExemptionPensionAge`.
Mixing the two would overstate spendable income.

**`netMonthly` wins over the tax model when supplied.** Payslips include
deductions the model does not know about, so an explicit figure is trusted.

**Rates live in `rates.js`, never here.** Anything a politician can change
belongs there, and flows into both the calculator and the prose.

## Invariants

Enforced by `test/invariants.mjs` across generated households:

- per-person portfolios sum to the household portfolio, and to the FI target
- money spent on a house leaves someone's balance
- excluded assets never reach the target
- zero or negative savings do not rule out FI: existing assets may fund it;
  working-year deficits must still be funded, and retirement must last to the planning horizon
- every person has their own age, pension unlock and portfolio; the bridge uses
  the longest wait
- Pillar III reduces investable surplus by the full payment net of refund;
  only the deductible portion is limited, never the pension contribution
- life and health premiums reduce the surplus and never enter the portfolio
- nobody paying for cover is told they have none, and nobody without it is missed
- a bridged plan survives to the end of the plan, checked by an independent
  drawdown walk rather than by the solver that produced it
- counting pensions never delays FI (when the return exceeds the withdrawal rate)
- stopping work early cannot grow a pension pot, nor raise the state pension
- a refund never exceeds the income tax actually paid
- allocation shares sum to 1
- nothing rendered is `NaN`, `Infinity` or `undefined`

## Cash preservation and protected emergency reserve

This is a modeling policy, not a tax rule or an investment recommendation.
Cash and investments now remain separate. `retirementCashReserve` is protected
household cash from FI onward, in today's euros (default zero for older plans).
It remains part of total assets and the FIRE target, but cannot fund ordinary
spending or satisfy the spendable SWR capital floor. The target is shown as
spendable capital plus protected reserve. Emergency events are not simulated.

### Balances and transitions

- Keep accessible `cash` and `invested` balances separately for each person.
  `invested` initially retains the existing after-reserve valuation of investment
  accounts, brokerage and included crypto. Pension pots stay separate.
- Apply `cashRealReturn` only to cash and `realReturn` only to investments.
  Neither reaching FI nor a house purchase implicitly invests existing cash.
- Preserve the existing allocation of new investable surplus by `allocationShare`.
  New surplus continues to enter investments. This policy does not imply that
  existing cash should be invested too.
- For a house purchase, preserve the existing payer selection and fallback
  order. Calculate each person's assigned cost from their accessible balance,
  then pay from that person's cash first and sell investments for any remainder.
- The emergency reserve is a minimum cash requirement at house completion.
  Reclassify only enough remaining investments to cash to meet it; retain any
  cash already above it. This uses the existing spending-based reserve amount.
  It is not an additional expense or a second deduction from assets.
- During retirement, first offset spending by the pension income already
  counted under the chosen policy and trust settings. Fund the remaining need
  from household cash above the protected reserve, then investments. Split each bucket's withdrawal among
  its owners in proportion to their balances in that bucket; no negative balance
  or silent transfer of ownership is permitted.
- At FI, reclassify only enough investments to cash to establish the protected
  reserve. Cash retained after house completion counts toward it: the two reserves
  are not added together. No reserve is deducted from total assets as an expense.
- Refill the protected reserve from investments if a negative cash real return
  reduces its purchasing power. Keep the real reserve constant, so its nominal
  target rises with inflation. Cash interest above that target is spendable.
  If investments cannot restore the reserve, or ordinary spending cannot be
  funded without using protected principal, report infeasibility. Never borrow
  against the reserve or consume it to make a FIRE date appear feasible.
- Preserve existing treatment of pension income above spending in this slice;
  do not silently add reinvestment of that excess as part of a cash-return fix.

### Timing, returns and stress

Withdraw the net spending gap at the start of each month or partial month.
Apply spending growth at calendar-year boundaries to living expenses and health
cover. Rental income and ongoing other debt stay flat in real terms. Child costs
with no end date count in the capital floor. Surplus pension income in one
period cannot cover another period. The schedule sums these flows by year.
Apply the relevant return to each remaining bucket. Stop on an unfunded
withdrawal; do not let later returns repair a negative opening balance.

The day-one crash search stops at 95%. The results label this limit only when
the plan survives that exact shock. Smaller tolerances display rounded down
to the nearest tenth of a percentage point.

The pension comparison replays the same retirement date and starting balances
at full payment for the selected pension sources. `haircutBuffer` holds the
total closing balance of that replay. `pensionBalanceDifference` subtracts
the ordinary schedule's closing balance so existing savings are not counted
as a gain from higher pension payments.

An immediate market crash and bad investment-return years affect accessible
investments and counted Pillar II/III funds together, not cash. Cash retains its
entered return; spending and the modeled state pension stay unchanged. This is
a fully shared market-exposure assumption, not a claim that every pension fund
has the same asset allocation. No insurer contract is modeled.

Pension amounts are adjusted relative to the normal projection by
`(1 - crash) * ((1 + stressedReturn) / (1 + normalReturn))^exposedDuration`.
Duration is the overlap between FI, the pension valuation/receipt date, and the
stress periods measured from the retirement date. Each period spans 12 months.
If an anniversary falls within a month, compound the two rates for their
respective fractions without taking another withdrawal. Only complete historical
windows are shown. The whole-plan check includes any final partial year. After stressed periods end, normal growth
resumes from the reduced value; the loss is not reset at pension unlock.
Fund payments use the value at the start of each monthly or partial period and remain finite.
Lump-sum gross capital is shocked before calculating its tax and trusted net
receipt; no additional pension shock applies after transfer. Invested proceeds
then earn the accessible portfolio's scenario return, while cash proceeds do not.

For example, a €200,000 pension pot withdrawn at FI gives €180,000 after the
standard 10% tax. A 40% opening crash leaves €108,000 net, whether its proceeds
are allocated to cash or investments; reinvestment must not cause another 40%
loss at the same instant. Stress tests change neither the base FI solution nor
its displayed normal schedule. They are scenarios, not success probabilities.

### Worked examples (synthetic, one full year)

| Opening cash / investments | Net spending | Cash / investment return | Closing cash / investments |
|---|---:|---|---|
| €800,000 / €0 | €24,000 | 0% / 5% | €776,000 / €0 |
| €40,000 / €760,000 | €24,000 | 0% / 5% | €16,000 / €798,000 |
| €10,000 / €790,000 | €24,000 | 0% / 5% | €0 / €814,800 |
| €40,000 / €760,000 | €24,000 | −2% / 5% | €15,680 / €798,000 |

These four rows use zero protected reserve. With a €20,000 reserve, €40,000 cash
and €760,000 invested, the €24,000 spending draws €20,000 cash and €4,000 investments.
At 0% cash/5% investment returns the close is €20,000 cash / €793,800 investments.
With €20,000 cash, €100,000 investments, no spending, −2% cash and 0% investment
return, €400 is transferred back to cash: closing balances €20,000 / €99,600.
€20,000 cash alone cannot finance any ordinary spending with a €20,000 reserve.

For a €40,000 cash / €760,000 invested portfolio, a 30% immediate investment
crash leaves €40,000 cash and €532,000 invested, total €572,000, before spending.
It must not turn the €40,000 cash into €28,000.

At house completion, €100,000 cash plus €200,000 investments, a €60,000 cost,
and a €20,000 reserve leave €40,000 cash and €200,000 investments. No investment
of the excess €20,000 cash is implied. Starting with €10,000 cash instead leaves
€0 cash / €150,000 invested after payment, then €20,000 cash / €130,000 invested
after reserving cash. Total assets fall only by the €60,000 purchase cost.

### Integration and acceptance

Use one pure period-transition function (`retirementStep`) in feasibility checks, final schedules,
stress tests and independent reconciliation tests. Accumulation, house completion,
ownership and coast calculations must also retain the buckets. Remove scalar
fallback paths that reinterpret cash as investments. Do not publish corrected
schedule rows while the FI solver still uses the old scalar model.

The FI-date search must use the actual projected bucket balances. For a displayed
minimum-capital search at a specified date, scale that date's projected holdings
proportionally; disclose that the target depends on this cash/investment mix.
Do not use a pure-investment hypothetical target for a cash-only household.
If both buckets are zero, test zero-capital feasibility directly and report an
unavailable target when unmet spending has no specified funding mix.

Reconcile, per person and household: opening balance, new contributions,
withdrawals, explicit bucket transfers, returns and closing balance. Test the
examples above, insufficient funds, fractional years, two-person ownership,
house completion, pension income ending before the horizon, and cash-only
stress scenarios. Verify the FI boundary with an independent withdrawal walk.

The subsequent investment-account tax integration replaces its opening reserve
with dated withdrawal tax, including tax on transfers to external reserve cash.
Brokerage/crypto retain their approximate opening reserves and separate return.
The optional reserve field defaults to zero; existing cash amounts and returns
remain unchanged on load, so no saved-data conversion is needed. The published
model-change notice explains why old plans can produce different results.
For example, an €800,000 cash-only portfolio at 0% cash/5% investment return,
spending €24,000, previously closed year one at €814,800 due to the wrong return;
it now closes at €776,000. With a 20-year zero-return cash-only horizon, required
capital is €480,000 without protection or €500,000 with a €20,000 protected reserve.
No FI date is reported beyond the planning horizon, including an excessive
optional work buffer. Analytical tests use horizons long enough to contain
their expected retirement dates rather than accepting dates after plan end.

## Compatibility notes

### Mortgage payments and lifestyle growth

`spendingGrowth` increases recurring lifestyle costs after FI, but not the
contractual mortgage payment. For a €120,000 zero-interest, ten-year loan, the
payment is €12,000/year whether lifestyle growth is 0% or 2%. With €12,000/year
living expenses, year two costs €12,240 + €12,000 = €24,240, not €24,480.
Partial start/end years prorate the mortgage separately from living expenses.

Accumulation also stops deducting payments at purchase completion plus the loan
term. The former payment then becomes additional savings, allocated using the
existing household ownership shares and contribution timing. For example, a
€12,000 annual payment ending after ten years increases annual savings by
€12,000 thereafter; two further working years add €24,000 at zero return.
Purchase timing, fractional years and investment growth are retained in both
stages. This changes projections for households working beyond mortgage payoff.
Accumulation deficits are withdrawn from pooled cash first, then investments,
proportionally to ownership within each bucket. They are not negative investment
contributions. While working, returns accrue before month-end savings or
deficits. Savings are split by allocation share. A partial month pays in its
prorated amount at the end of that period. Pension contributions follow the same
convention. The retirement-only reserve is
not protected during accumulation. An unfunded expense makes later stop dates
infeasible even if subsequent savings could replenish assets; no borrowing is
assumed. The working-year surplus is dated like retirement spending: rent
until completion, then running costs and the mortgage payment until payoff,
and child costs until `childCostsEndYear`. An earlier end date can therefore
only bring FI forward. The depleting flag includes the surplus after mortgage
payoff and after child costs end; it no longer gates FI calculations. The UI likewise displays
funded plans without requiring positive income or savings. The date search
always probes chronologically at quarterly dates and exact purchase, loan-payoff,
pension and healthcare boundaries, then bisects the first sampled failing/passing
bracket. It does not discard earlier windows merely because the endpoint passes
or fails. This catches plans where working to the end exhausts assets but earlier
retirement is pension-funded, and sampled disjoint windows before a funded endpoint.
This is not an exhaustive global search: windows between samples can be missed;
local bisection retains a tested funded date but cannot prove it is the earliest
crossing within that bracket. Extra numerical precision is not a guarantee of
equally precise real-world retirement timing.
An added buffer is rechecked; later retirement is not automatically safer.
CoastFIRE stops positive accessible-portfolio saving but continues to fund any
working-year deficits cash-first. Configured income and pension contributions
continue until the target date. The target is a calendar year: the last
person's pension unlock, or the first person's 60th birthday for `coastTo60`;
the reported `age` is the first person's, like every headline age. Calendar-year mortgage deflation and
the exact payoff boundary remain active. Unfunded accumulation, an unfunded
house purchase, or a target at/beyond the planning horizon excludes the milestone.
Zero surplus alone does not exclude it. Coast dates use a three-month grid;
the configured salary break also applies to the CoastFIRE calculation.

Mortgage inputs (price, deposit, collateral and resulting loan/payment) are in
today's purchasing power at the planned completion date. They are not nominal
contract quotes. For a delayed purchase, the model implicitly scales the nominal
price and loan with inflation until completion, keeping the real purchase cost
unchanged. An optional `resetMonths` and `resetRate` pair recalculates the
nominal payment once after that many monthly instalments. It uses outstanding
principal and the original payoff date. Other resets and refinancing are excluded.
The optional first owner's `equityShare` affects the couple's wealth table only.

For completion at year `c`, the annual real payment in calendar year `y` is
`12 * mortgage.monthly / (1 + inflation)^max(0, y - c)`, prorated to the active
part of the year. This opening-year approximation is shared by accumulation
and retirement, including a midyear FI date. A €12,000 annual payment starting
now becomes €12,000 / 1.025 = €11,707.32 in year two at 2.5% inflation. A purchase
two years from now still starts with €12,000 in today's purchasing power; it is
not prematurely deflated. Outstanding principal is deflated at the actual FI
date using elapsed time since completion. The displayed initial payment and
affordability ratios remain completion-time estimates, not future-year amounts.

At nonzero inflation, accumulation is split at calendar-year boundaries and
payoff, retaining existing savings/withdrawal timing within each segment. At zero
inflation, the previous constant-flow calculation is retained. Tests reconcile
working-year assets, retirement spending, targets and real debt, including
fractional years and delayed purchases. Existing plans can produce earlier FI
dates because the real mortgage burden now declines. No stored inputs change.
Insurer-annuity modeling has been removed because future pricing and availability
cannot be established; no insurer income is inferred from projected pension pots.

Future qualifying pension service is estimated separately from pension units:
`elapsed working years × min(1, gross annual salary / annual minimum wage)`.
Entered accrued service remains authoritative; missing service remains unknown.
Net-income overrides do not establish contributions. This assumes pension
social tax on the entered salary, not employer minimum top-ups or state-paid
and special qualifying periods. Such cases need official records; the model
does not determine legal entitlement. The current minimum-wage assumption is
held constant in real terms. Healthcare uses the separate confirmed-route inputs above.
Low- and zero-salary plans counting state pension produce an explicit action-plan
warning. The employer minimum social-tax base is not automatically substituted
for salary: applicability and allocation cannot be established from these inputs.
Source: [SKA pension qualifying period](https://www.sotsiaalkindlustusamet.ee/en/pension-and-benefits/applying-pension/pension-qualifying-period),
checked 19 September 2026.

Early-pension choices are revalidated after solving both portfolio horizons.
An unsupported choice is downgraded and both dates are recomputed until stable.
Service is limited to the earlier of stopping work and starting the pension.
Choices only decrease, preventing cycles. Using the earlier horizon date and
excluding optional buffer years is conservative: the solver does not optimize
every pension-start combination or automatically upgrade a downgraded choice.
Source: [SKA flexible pension](https://sotsiaalkindlustusamet.ee/en/pension-and-benefits/types-pensions/flexible-pension),
service thresholds checked 19 September 2026.

Cost basis and unused contribution allowance are independent of market value;
losses must not reduce either on load. `investmentAccountContributions` keeps
its existing serialized key and numeric value, but its label now explicitly
means the unused allowance after prior reportable withdrawals, not lifetime
deposits. Investment-account withdrawals now use this allowance explicitly.

The [investment-account tax model](INVESTMENT-ACCOUNT-TAX.md) is enabled throughout
accumulation, purchase, retirement, coast and stress paths. `realReturn` is after
fees/inflation but before investment-account withdrawal tax (also used for pension
funds). `brokerageRealReturn` is after expected tax drag for ordinary investments.
`investmentDestination` selects future savings and invested pension receipts per
owner. All external cash is outside the wrapper; wrapper value is modeled invested.
Schema version 3 records the new inputs; no legacy model/upgrade mode is maintained
by product decision. Existing numeric inputs are interpreted under current rules.

Reference: [EMTA securities and investment-account guidance](https://www.emta.ee/en/private-client/taxes-and-payment/taxable-income/securities-and-investment-account),
contributions and payments section, checked 19 September 2026.

`version` identifies the current shape. Imports are sanitized under current model
semantics; old calculation behavior is not preserved, by product decision.
