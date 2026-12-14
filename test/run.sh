#!/usr/bin/env bash
# Every suite, in the order that fails fastest.
#
#   arithmetic  - is this number right?
#   crosscheck  - does it match arithmetic computed OUTSIDE the engine?
#   monotonic   - does the answer move the right way when an input moves?
#   invariants  - do the numbers in one run agree with each other?
#   roundtrip   - does a plan survive storage, a file and a share link?
#   output      - does the built site match the engine?
#
# Crosscheck and reference-check use separate calculations. Run test/mutate.sh
# to check that the suites still detect deliberately introduced errors.
#
# output.mjs reads the built HTML, so build first.
set -e
cd "$(dirname "$0")/.."
node test/rule-year.mjs
node test/cash-opportunity.mjs
python3 build.py > /dev/null
for suite in fund-terms robustness reliability household couple-reference allocation monthly reference-check roadmap-regressions verify crosscheck audit-fixes review-fixes pillar3 pension-service health-coverage cash-reserve mortgage-spending pension-lump-sum pension-stress funded-fi coast solver-window investment-account-tax tax-integration monotonic invariants roundtrip ui-state-fixes output; do
  node "test/$suite.mjs"
done
echo "all suites passed"
