import { test, expect } from '@playwright/test';
import { STORAGE_KEY, BACKUP_KEY } from '../../src/state.js';

test('decimal rates, automatic valuation and dated debt survive edits', async ({ page }) => {
  await page.goto('/simulator.html');
  await page.check('#buying');
  for (const [id, value] of Object.entries({ hPrice: 200000, hDeposit: 20000,
    aReturn: 4.75, aBrokerageReturn: 3.25, hRate: 3.85, hOtherDebt: 500, hDebtMonths: 18 })) {
    await page.fill('#' + id, String(value));
  }
  await page.locator('#hDebtMonths').blur();
  await page.reload();
  await expect(page.locator('#aReturn')).toHaveValue('4.75');
  await expect(page.locator('#hCollateral')).toHaveValue('');
  await page.fill('#sOther', '800');
  await page.locator('#sOther').blur();
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
  await expect.poll(async () => (await saved()).household.spending.other).toBe(800);
  const state = await saved();
  expect(state.assumptions.realReturn).toBe(.0475);
  expect(state.assumptions.brokerageRealReturn).toBe(.0325);
  expect(state.household.property.purchase).toMatchObject({ rate: .0385, otherDebtMonths: 18 });
  expect(state.household.property.purchase.collateralValue).toBeUndefined();
});

test('clear retains Undo and deletion removes both copies', async ({ page }) => {
  await page.goto('/simulator.html');
  page.on('dialog', dialog => dialog.accept());
  await page.fill('#sOther', '1000');
  await page.click('#reset');
  const stored = key => page.evaluate(k => localStorage.getItem(k), key);
  expect(await stored(BACKUP_KEY)).toContain('1000');
  await page.click('#erasePlan');
  await page.reload();
  expect(await stored(BACKUP_KEY)).toBeNull();
  expect(await stored(STORAGE_KEY)).toBeNull();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('storage failure leaves a visible export reminder', async ({ page }) => {
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new Error('full'); }; });
  await page.goto('/simulator.html');
  await page.fill('#sOther', '500');
  await expect(page.locator('#storageWarning')).toBeVisible();
});
