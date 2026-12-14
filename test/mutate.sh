#!/usr/bin/env bash
# Mutation testing: break the engine on purpose and check the suites notice.
#
# A suite that passes is not evidence of anything until you know it can fail.
# Each mutation below is a defect that could plausibly be written by accident;
# any that survives is a gap, and every gap found this way has produced a real
# test - twice it produced a real bug fix as well.
#
# A mutation whose target text is no longer in the source counts as a failure:
# a stale target tests nothing, and reporting success over it hides the gap.
# Suites run fastest first and stop at the first one that notices.
#
#   ./test/mutate.sh
set -u
cd "$(dirname "$0")/.."
# Keep deliberate errors out of concurrent builds and the working tree.
ROOT=$PWD
WORK=$(mktemp -d) || exit 1
trap 'rm -rf "$WORK"' EXIT
cp -R src test package.json "$WORK/" || exit 1
cd "$WORK" || exit 1

SUITES="monthly investment-account-tax roadmap-regressions verify crosscheck review-fixes audit-fixes pillar3 health-coverage
  cash-reserve mortgage-spending pension-lump-sum pension-stress funded-fi coast
  solver-window tax-integration reference-check monotonic roundtrip pension-service invariants"

apply() {
  cp "$ROOT/$1" "$1" || exit 1
  python3 - "$1" "$2" "$3" <<'PY'
import sys
p, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
s = open(p, encoding='utf-8').read()
if old not in s:
    sys.exit('  !! mutation target no longer in ' + p + ': ' + old[:60])
open(p, 'w', encoding='utf-8').write(s.replace(old, new, 1))
PY
}

survived=0
stale=0
check() {
  local name="$1"; shift
  if ! apply "$1" "$2" "$3"; then
    printf '  STALE     %s\n' "$name"
    stale=$((stale + 1))
    return
  fi
  local suite first
  case "$name" in
    *health\ cover*) first=health-coverage ;;
    *tax*|*nominal*) first=investment-account-tax ;;
    *CoastFIRE*|*child\ costs*|*pots\ mixes*|*allowance\ never\ reported*) first=review-fixes ;;
    *mortgage*) first=roadmap-regressions ;;
    *unemployment*) first=verify ;;
    *Pillar\ II\ share*|*solidarity*|*draw\ taken*) first=crosscheck ;;
    *) first=monthly ;;
  esac
  for suite in "$first" $SUITES; do
    if ! node "test/$suite.mjs" >/dev/null 2>&1; then
      cp "$ROOT/$1" "$1" || exit 1
      printf '  caught    %s (by %s)\n' "$name" "$suite"
      return
    fi
  done
  cp "$ROOT/$1" "$1" || exit 1
  printf '  SURVIVED  %s\n' "$name"
  survived=$((survived + 1))
}

echo
# ---- calc.js
check "draw taken after growth instead of before" src/calc.js \
  'let shortfall = reserveCash(balances, reserve);
  const spent = spendPortfolio(balances, withdrawal, reserve);
  shortfall += spent.shortfall;
  const cashBeforeReturn = bucketTotal(balances, '"'"'cash'"'"');
  const investedBeforeReturn = bucketTotal(balances, '"'"'invested'"'"');
  growBalances(balances, duration, cashReturn, investmentReturn);' \
  'const cashBeforeReturn = bucketTotal(balances, '"'"'cash'"'"');
  const investedBeforeReturn = bucketTotal(balances, '"'"'invested'"'"');
  growBalances(balances, duration, cashReturn, investmentReturn);
  let shortfall = reserveCash(balances, reserve);
  const spent = spendPortfolio(balances, withdrawal, reserve);
  shortfall += spent.shortfall;'

check "spending growth added to the withdrawal rate" src/calc.js \
  'return Math.max(0, spend / (a.swr - g) + (fixedNet - permanent) / a.swr);' \
  'return Math.max(0, spend / (a.swr + g) + (fixedNet - permanent) / a.swr);'

check "the state's Pillar II share dropped" src/calc.js \
  'const rate = (p.pillar2Rate ?? 0.02) + RATES.pillar2.stateRate;' \
  'const rate = (p.pillar2Rate ?? 0.02);'

check "unemployment insurance not deducted" src/calc.js \
  'const ui = pensionAge ? 0 : grossAnnual * RATES.unemploymentInsuranceEmployee;' \
  'const ui = 0;'

check "mortgage term read as months" src/calc.js \
  'const months = termYears * 12;' \
  'const months = termYears;'

check "rental income not netted off" src/calc.js \
  'const fixedNet = (debtEnd === Infinity ? debtAnnual : 0) - rentalNet;' \
  'const fixedNet = (debtEnd === Infinity ? debtAnnual : 0);'

check "Pillar I solidarity half ignored" src/calc.js \
  'return solidarity * p1.solidarityWeight + insurance * (1 - p1.solidarityWeight);' \
  'return insurance;'

check "health cover charged past its confirmed start" src/calc.js \
  'return x + healthPerPerson * overlapYears(from, to, -Infinity, healthEndFor(p));' \
  'return x + healthPerPerson * (to - from);'

check "fund payments ignore market returns" src/calc.js \
  'income += base * active * (1 + a.realReturn) ** Math.max(0, from - draw) *' \
  'income += base * active *'

check "pension haircut not applied" src/calc.js \
  'const base = potAtDraw(p, yearsToFi, kind) / duration * share;' \
  'const base = potAtDraw(p, yearsToFi, kind) / duration;'

check "child costs charged for the whole working life" src/calc.js \
  '(date < childCostsEndYear ? 12 * (s.childCosts || 0) : 0)' \
  '12 * (s.childCosts || 0)'

check "partial pension contribution omitted" src/calc.js \
  'const fraction = n - months / 12;' \
  'const fraction = 0;'

check "haircut replay keeps the haircut" src/calc.js \
  'const shares = full ?' \
  'const shares = false ?'

check "CoastFIRE target taken from the first person" src/calc.js \
  'const coastToPensionUnlock = coastAt(Math.max(...people.map(p => p.pensionUnlockYear)));' \
  'const coastToPensionUnlock = coastAt(people[0].pensionUnlockYear);'

check "real rental income grows with spending" src/calc.js \
  'return base * (1 + g) ** Math.max(0, Math.floor(from) - fiYear) - rentalNet * duration' \
  'return (base - rentalNet * duration) * (1 + g) ** Math.max(0, Math.floor(from) - fiYear)'

check "ongoing child expenses omitted from capital floor" src/calc.js \
  '(recurringExpenses + ongoingHealthAnnual)' \
  '(discretionaryAnnual + housingRunningAnnual + ongoingHealthAnnual)'

check "later fund income covers earlier spending" src/calc.js \
  'const end = Math.min(limit, events[event]?.date ?? Infinity);' \
  'const end = year + 1; boundaries.length = 0;'

check "savings only deposited at year end" src/calc.js \
  '(Math.floor(t * 12 + 1e-8) + 1) / 12' \
  'Math.floor(t) + 1'

# ---- rules.js
check "years after the pots mixes people" src/rules.js \
  'const alone = Math.max(0, sim.timeline.planEndYear - last.pillarIncomeEndYear);' \
  'const alone = Math.max(0, sim.assumptions.planToAge - sim.fi.pillarIncomeEndsAge);'

check "a voluntary contract ignored as health cover" src/rules.js \
  'const insured = p.employed || p.healthInsurance;' \
  'const insured = p.employed;'

check "unused Pillar III allowance never reported" src/rules.js \
  'if (p3.unclaimed > 1) {' \
  'if (p3.unclaimed > 1e9) {'

# ---- investment-account-tax.js
check "withdrawal not grossed up for tax" src/investment-account-tax.js \
  'const requiredGross = taxFree + (requestedNet - taxFree) / (1 - taxRate);' \
  'const requiredGross = requestedNet;'

check "tax-free allowance never used up" src/investment-account-tax.js \
  'allowance: Math.max(0, account.allowance - gross) },' \
  'allowance: account.allowance },'

check "real withdrawal not converted to nominal" src/investment-account-tax.js \
  'const result = withdrawInvestmentAccount(nominal, requestedNetReal * priceLevel, taxRate);' \
  'const result = withdrawInvestmentAccount(nominal, requestedNetReal, taxRate);'

echo
if [ "$stale" -gt 0 ]; then
  echo "$stale mutation target(s) no longer exist - update them to the current code"
fi
if [ "$survived" -gt 0 ]; then
  echo "$survived mutation(s) survived - the suites have a gap there"
fi
if [ "$stale" -gt 0 ] || [ "$survived" -gt 0 ]; then exit 1; fi
echo "every mutation was caught"
