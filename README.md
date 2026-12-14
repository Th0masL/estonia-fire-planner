# Estonia FIRE Planner

An open-source financial-independence and early-retirement simulator for Estonian tax residents. It models household cash flow, investment accounts, pension pillars, housing, healthcare and retirement bridges in euros.

👉 **Live:** [https://th0masl.github.io/estonia-fire-planner/](https://th0masl.github.io/estonia-fire-planner/)

The project is Estonia-specific because most FIRE material assumes US accounts and healthcare. Estonia instead has the `investeerimiskonto`, three pension pillars, tax on distributed company profits and health coverage that often depends on social-tax payments.

## What is included

- A household FIRE simulator with import, export and share-link support
- A two-person overview with per-owner forecasts, optional home equity and fixed monthly savings targets
- Unpaid breaks, individual investment returns and fees, one optional mortgage rate change and historical stress scenarios
- A separate pension projection calculator
- Estonia-specific tax, pension, health-insurance and investment-account rules
- Property, broker, portfolio and household-planning guides
- Local Nordic Utility design tokens in `tokens.css`, with no network dependency
- Centralised rates in `src/rates.js`, reused by both calculators and the prose build
- Regression, invariant, round-trip, monotonicity and rendered-output tests

Start with [simulator.html](simulator.html), or open [index.html](index.html) for the complete guide.

For each person, investment-account withdrawals use the remaining recorded
contributions first; withdrawals above that amount create a tax reserve in the
plan. Enter investment-account returns after fees and inflation, but before
withdrawal tax. Other brokerage investments and crypto use a simpler after-tax
return estimate. Future savings follow each person's selected investment
destination; existing holdings are not moved. See the
[tax model and limitations](src/INVESTMENT-ACCOUNT-TAX.md) for timing assumptions,
nominal contribution allowances, and unmodeled tax exceptions.

## Documentation

Reader-facing guide sources live in [`docs/guide/`](docs/guide/). Technical
documentation lives in `src/`, and research questions in `docs/contributing/`.
Edit the source documents, not the generated HTML.

New to FIRE? Read the fundamentals, tax overview and investment-account guide
first. Then check pensions and healthcare before building a retirement scenario.

Useful starting points:

- [FIRE fundamentals](docs/guide/fire-basics.md)
- [Estonian tax overview](docs/guide/tax-overview.md)
- [Investment account](docs/guide/investment-account.md)
- [Pension pillars](docs/guide/pensions.md)
- [Health insurance](docs/guide/health-insurance.md)
- [Building a portfolio](docs/guide/portfolio.md)
- [Parking cash: overnight ETFs, money-market funds and costs](docs/guide/brokers.md#market-products-for-temporary-cash)
- [Buying a home](docs/guide/property-purchase.md)
- [Sources and verification](docs/guide/verification.md)

## Build and test

Requirements: Python 3.12+, Node.js 22 (see `.nvmrc`; `nvm use` picks it up)
and the Python packages in `requirements.txt` (only a pinned `Markdown`).

```sh
python3 -m pip install -r requirements.txt
python3 build.py
bash test/run.sh
```

`build.py` generates `index.html`, the calculator bundles and `guide/*.html`,
and removes guide pages whose source is gone. Edit Markdown or files under
`src/`, then rebuild rather than editing generated HTML directly; CI fails if
the committed HTML differs from a fresh build. Figures in the guide come from
`src/rates.js` through `{{key|filter}}` placeholders, so do not type rates by
hand. Every page gets a Content-Security-Policy whose inline-script hashes are
computed at build time. Interface styles consume the local semantic tokens in
`tokens.css`.

The simulator credits savings at month-end and withdraws retirement spending
at the start of each month. It checks possible retirement dates quarterly and
at key events. A narrow window between checks can be missed.
The [guide to reading results](docs/guide/fire-basics.md#reading-your-result)
explains projected and required balances, shortfalls and extra working years.
[Stress scenarios](docs/guide/risks.md#sequence-of-returns-risk) use 12-month
periods starting at retirement. They do not estimate a probability of success.

`bash test/run.sh` includes 10,000 seeded comparisons with a separate
single-owner calculation in nominal euros. These cover cash, the investment
account, taxes and reserves. A second independent calculation checks 36 two-person
plans with separate allowances, deposits and finite pension payments.
`bash test/mutate.sh` checks whether deliberate errors are detected.

Browser security and sharing tests use Playwright as a development dependency;
the website itself still runs without JavaScript packages or network access:

```sh
npm ci
npx playwright install chromium firefox webkit
npm run test:browser
```

To use an existing Chrome installation, set `CHROME_PATH` to its executable
when running the browser tests. Tests use isolated browser contexts and synthetic
plans, including HTML-like names, and cover desktop/mobile in light/dark themes.
Theme regressions exercise OS preference changes, Light/System/Dark keyboard
selection, saved overrides, reloads, cross-page persistence, exclusion of closed
mobile navigation from keyboard focus, and Escape closing with focus restoration
on the landing page, both calculators and the source register. These
checks do not constitute a complete accessibility or cross-browser audit.
Focused Firefox and WebKit smoke projects cover both calculators, persistence,
validation, themes and navigation at 1440px/390px in light/dark. These are engine
tests, not certification of real Safari/iOS or Android devices. `CHROME_PATH`
only overrides Chromium; Firefox/WebKit use Playwright's installed browsers.
Automated [axe accessibility checks](https://playwright.dev/docs/accessibility-testing)
cover the landing page, both calculators and source register in both themes,
alongside 320px reflow and keyboard checks. This is not a complete WCAG or manual
screen-reader audit; automated checks cannot identify every accessibility issue.
Browser fallback tests simulate blocked/full storage and missing/denied clipboard
access, check manual export/share recovery, and verify that cancelling Reset or
Example preserves the current plan. These simulations do not replace testing in
every browser's privacy mode.
Pushes to `main` and pull requests run both suites without deploying. Releases
also run both suites before deployment.

## GitHub Pages

Browser regressions also serve the published pages under
`/estonia-fire-planner/` to check relative navigation and asset URLs. This is a
local deployment simulation, not evidence that the live GitHub workflow ran.

The workflow in [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) builds, tests and deploys only browser-facing files. The list of published files lives in `SITE_FILES` in `build.py`; `python3 build.py --site _site` copies exactly those files to `_site/`, which is both the Pages artifact and what the browser tests serve. The deploy job that holds the Pages permissions runs no project code. Actions are pinned by commit SHA and Dependabot proposes updates weekly. It runs when a GitHub release is published and can also be started manually from the Actions tab.

In the repository settings, configure Pages to use **GitHub Actions**. A failed build or test prevents deployment.

## Offline use

For offline use, keep the built site together: the three top-level HTML files,
`guide/`, `tokens.css`, `styles.css` and `src/nav.js`. Open `index.html` locally.
Tests load every published page with browser networking disabled and exercise
both calculators. A single downloaded HTML file does not include the shared
styles/navigation assets, and offline use does not refresh rules or source pages.

## Privacy

The calculators run entirely in the browser. No financial inputs are uploaded by this project. Saved plans remain in browser storage, URL fragments or files explicitly exported by the user.

A share link contains a snapshot of the figures. Editing or clearing the plan
hides the old link and removes it from the form. Anyone with a copy can still
read it. Clear keeps one Undo copy. Delete saved data removes both browser
copies, but cannot remove downloads, clipboard contents or links already sent.

If another tab changes the saved plan, automatic saving pauses in the stale
tab. Export any edits you need before reloading. The same precaution applies
if a saved plan is unreadable or comes from an unsupported version.

The `private/` directory is ignored by Git and excluded from the Pages artifact. Public examples and test fixtures are synthetic and must not contain real household data.

## Accuracy and limitations

Rules and rates can change. The guide records its verification date and marks uncertain or proposed rules. Before making a material financial, tax, pension, insurance or legal decision, confirm the current rule with the relevant Estonian authority or a qualified adviser.

This project is educational software and research, not personalised financial, tax or legal advice.

## License

[MIT](LICENSE)
