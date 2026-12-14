import { test, expect } from '@playwright/test';
import { blankPerson, blankState, encodeState, STORAGE_KEY, BACKUP_KEY } from '../../src/state.js';

function couple() {
  const x = blankState();
  x.persons.push(blankPerson('Person2'));
  for (const p of x.persons) Object.assign(p, { birthYear: 1960, healthCoveredAfterFi: true });
  Object.assign(x.persons[0], { name: 'Person1', assets: { cash: 400000, pillar3: 120000 },
    pillar3FirstContributionYear: 2005, pillar3PayoutYears: 20 });
  x.household.spending.other = 1000;
  Object.assign(x.assumptions, { realReturn: 0, cashRealReturn: 0, spendingGrowth: 0,
    potsCountedShare: 1, bufferYears: 0, planToAge: 95, portfolioEnd: 'drawdown', pensionPolicy: 'ownPots' });
  return x;
}
const load = async (page, x) => {
  await page.clock.install({ time: new Date('2026-09-20T12:00:00Z') });
  await page.goto('/simulator.html#d=' + encodeState(x));
};
const saved = page => page.evaluate(k => JSON.parse(localStorage.getItem(k)), STORAGE_KEY);

test('the only funded pillar controls income and the portfolio handover', async ({page}) => {
  await load(page, couple());
  await expect(page.locator('#headline .stat b').first()).toHaveText('€228,000');
  await expect(page.locator('#headline')).toContainText('Portfolio carries it again');
  await expect(page.locator('#plan')).not.toContainText('pension income cannot be verified');
  await page.fill('[data-i="0"][data-k="assets.pillar2"]', '20000');
  await expect(page.locator('#pensionEffectHint')).toContainText('Person1 (Pillar II)');
  await expect(page.locator('#pensionEffectHint')).not.toContainText('Person2');
  await expect(page.locator('#headline')).toContainText('Portfolio carries it again');
});

test('bad fund durations never replace the saved plan', async ({page}) => {
  const x = couple();
  await load(page, x);
  const original = await saved(page);
  const field = page.locator('[data-i="0"][data-k="pillar3PayoutYears"]');
  for (const bad of ['0','20.5','61']) {
    await field.fill(bad);
    await field.blur();
    await expect(field).toHaveAttribute('aria-invalid','true');
    await expect(page.locator('#share')).toBeDisabled();
    expect(await saved(page)).toEqual(original);
  }
  await field.fill('20');
  await expect(page.locator('#share')).toBeEnabled();
  x.persons[0].fundPensionYears = 'invalid';
  await page.locator('#importFile').setInputFiles({ name: 'bad.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(x)) });
  await expect(page.locator('#status')).toContainText('Could not read');
  expect(await saved(page)).toEqual(original);
});

test('an unfinished pension edit preserves the last valid plan for Undo', async ({page}) => {
  await load(page, couple());
  const original = await saved(page);
  const field = page.locator('[data-i="0"][data-k="pillar3PayoutYears"]');
  await field.fill('61');
  await expect(page.locator('#export')).toBeDisabled();
  await page.locator('#importFile').setInputFiles({ name: 'other.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(blankState())) });
  const undo = page.locator('#status button');
  await expect(undo).toBeVisible();
  expect(await page.evaluate(k => JSON.parse(localStorage.getItem(k)), BACKUP_KEY)).toEqual(original);
  await undo.click();
  await expect(field).toHaveValue('20');
  expect(await saved(page)).toEqual(original);
});

test('a malformed pension record cannot replace the last valid plan', async ({page}) => {
  const x = couple();
  await load(page, x);
  const original = await saved(page);
  x.persons[0].pillar1Units = 'unknown';
  await page.locator('#importFile').setInputFiles({ name: 'bad.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(x)) });
  await expect(page.locator('#status')).toContainText('Could not read');
  const field = page.locator('[data-i="0"][data-k="pillar3FirstContributionYear"]');
  await field.fill('2020.5');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#export')).toBeDisabled();
  expect(await saved(page)).toEqual(original);
  await field.fill('2005');
  await expect(page.locator('#export')).toBeEnabled();
});

test('the allocation slider, label and ownership table agree after reload', async ({page}) => {
  const x = couple();
  x.persons[0].allocationShare = .333;
  x.persons[1].allocationShare = .667;
  await load(page, x);
  await page.reload();
  await expect(page.locator('#alloc')).toHaveValue('33.3');
  await expect(page.locator('#allocOut')).toHaveText('33.3% Person1 / 66.7% Person2');
  await expect(page.locator('#headline')).toContainText('33.3% of new savings');
  await expect(page.locator('#headline')).toContainText('66.7% of new savings');
  await page.locator('#alloc').press('ArrowRight');
  await expect(page.locator('#allocOut')).toHaveText('34.3% Person1 / 65.7% Person2');
});

test('unrelated edits preserve original percentages across reload', async ({page}) => {
  const x = couple();
  const rates = { swr: .03545, potsCountedShare: .755, stateCountedShare: .8575,
    inflation: .022345678912345678, cashRealReturn: -.00345, spendingGrowth: .00123,
    transactionCostRate: .013567, pensionLumpSumInvestedShare: .34567 };
  Object.assign(x.assumptions, rates);
  await load(page, x);
  await page.reload();
  await expect(page.locator('#aPotsShare')).toHaveValue('75.5');
  await expect(page.locator('#aSwr')).toHaveValue('3.545');
  await page.fill('#sOther','1100');
  await page.locator('#sOther').blur();
  expect((await saved(page)).assumptions).toMatchObject(rates);
  await page.fill('#aSwr','3.125');
  await page.locator('#aSwr').blur();
  expect((await saved(page)).assumptions).toMatchObject({...rates, swr: .03125});
});

test('switching pension policies isolates early claims and keeps individual warnings', async ({page}) => {
  const x = couple();
  Object.assign(x.assumptions, { pensionPolicy: 'all', pillarDrawAge: 'statePension',
    statePensionEarlyYears: 5, planToAge: 75, stateCountedShare: 1 });
  for (const [i, p] of x.persons.entries()) {
    Object.assign(p, { birthYear: 1966, yearsWorkedEstonia: i ? 15 : 40, pillar1Units: 15 });
  }
  x.persons[0].assets = { cash: 400000, pillar2: 120000 };
  x.persons[0].fundPensionYears = 20;
  await load(page, x);
  const warning = 'Person2: early state pension request reduced';
  await expect(page.locator('#plan')).toContainText(warning);
  await expect(page.locator('#plan')).not.toContainText('Person1: early state pension request reduced');
  await page.selectOption('#aPensionPolicy', 'ownPots');
  await expect(page.locator('#aStateEarly')).toBeHidden();
  await expect(page.locator('#plan')).not.toContainText(warning);
  await expect(page.locator('#headline .stat b').first()).toHaveText('€123,500');
  await page.reload();
  await expect(page.locator('#headline .stat b').first()).toHaveText('€123,500');
  await page.selectOption('#aPensionPolicy', 'all');
  await expect(page.locator('#aStateEarly')).toHaveValue('5');
  await expect(page.locator('#plan')).toContainText(warning);
});

test('crash results round down and label the tested limit', async ({page}) => {
  const x = couple();
  x.assumptions.planToAge = 75;
  x.persons[0].assets.cash = 82000;
  await load(page, x);
  const crash = page.locator('tr').filter({ hasText: 'Single investment crash on day one' }).locator('td');
  await expect(crash).toHaveText('51.8%');
  await page.fill('[data-i="0"][data-k="assets.cash"]', '200000');
  await expect(crash).toHaveText('95% (maximum tested)');
});

test('pension confidence compares the same retirement and ignores hidden settings', async ({page}) => {
  const x = couple();
  Object.assign(x.assumptions, { planToAge: 75, stateCountedShare: .999 });
  x.persons[0].assets.cash = 81000;
  await load(page, x);
  const row = label => page.locator('tr').filter({hasText: label}).locator('td');
  await expect(page.locator('#headline')).not.toContainText('Difference in final balance');
  await page.fill('#aPotsShare', '75.5');
  await expect(row('Single investment crash on day one')).toHaveText('33.7%');
  await expect(row('Final balance at your selected percentages')).toHaveText('€13,770');
  await expect(row('Final balance if selected pensions pay in full')).toHaveText('€27,000');
  await expect(row('Difference in final balance')).toHaveText('€13,230');
  await page.selectOption('#aPensionPolicy', 'all');
  await expect(page.locator('.scenario-card.selected')).toContainText('Pillars II & III at 75.5% · Pillar I at 99.9%');
  await expect(row('Counting Pillars II & III at')).toHaveText('75.5%, the state pension at 99.9%');
});
