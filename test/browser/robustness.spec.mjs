import { test, expect } from '@playwright/test';
import { blankState, encodeState, STORAGE_KEY, BACKUP_KEY } from '../../src/state.js';

const stored = page => page.evaluate(key => localStorage.getItem(key), STORAGE_KEY);
test('editing, clearing, undo and closing discard visible financial links', async ({page}) => {
  page.on('dialog', d => d.accept());
  await page.goto('/simulator.html');
  await page.fill('#sOther', '800');
  const share = () => page.click('#share');
  const cleared = async () => {
    await expect(page.locator('#shareUrl')).toHaveValue('');
    await expect(page.locator('#shareBox')).toBeHidden();
  };
  await share();
  await expect(page.locator('#shareBox')).toBeVisible();
  await page.fill('#sOther', '900');
  await cleared();
  await share();
  await page.click('#reset');
  await cleared();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#sOther')).toHaveValue('900');
  await share();
  await page.click('#shareClose');
  await cleared();
});

test('unsupported numbers and incomplete replacements preserve saved figures', async ({page}) => {
  await page.goto('/simulator.html');
  await page.fill('#sOther', '1234');
  await page.fill('#aPlanToAge', '75.5');
  await expect(page.locator('#aPlanToAge-error')).toContainText('uses 76');
  const saved = await stored(page);
  expect(JSON.parse(saved).assumptions.planToAge).toBe(76);
  await page.locator('#sOther').press('ControlOrMeta+a');
  await page.locator('#sOther').press('Minus');
  await expect(page.locator('#headline')).toContainText('incomplete');
  expect(await stored(page)).toBe(saved);
  await page.fill('#sOther', '1e100');
  await expect(page.locator('#headline')).toContainText('too large');
  await expect(page.locator('#share')).toBeDisabled();
  expect(await stored(page)).toBe(saved);
  await page.reload();
  await expect(page.locator('#sOther')).toHaveValue('1234');
  const invalid = { persons: [{}], household: {} };
  await page.locator('#importFile').setInputFiles({ name: 'broken.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(invalid)) });
  await expect(page.locator('#status')).toContainText('Could not read');
  await page.goto('/simulator.html#d=' + encodeState(invalid));
  await expect(page.locator('#status')).toContainText('existing plan has been kept');
  expect(await stored(page)).toBe(saved);
});

test('a stale tab cannot overwrite newer figures or resurrect deleted storage', async ({page, context}) => {
  await page.goto('/simulator.html');
  const second = await context.newPage();
  await second.goto('/simulator.html');
  await page.fill('#sOther','1400');
  await expect(second.locator('#storageWarning')).toContainText('Another tab');
  await second.fill('#sOther','1500');
  await second.locator('#sOther').blur();
  expect(JSON.parse(await stored(page)).household.spending.other).toBe(1400);
  page.on('dialog', d => d.accept());
  await page.click('#erasePlan');
  await second.click('#addPerson');
  expect(await stored(page)).toBeNull();
  expect(await page.evaluate(k => localStorage.getItem(k), BACKUP_KEY)).toBeNull();
});

test('a newer saved format is preserved until explicit deletion', async ({page}) => {
  const x = blankState();
  x.version = 999;
  await page.goto('/simulator.html');
  await page.evaluate(([k,v]) => localStorage.setItem(k,v), [STORAGE_KEY,JSON.stringify(x)]);
  await page.reload();
  await expect(page.locator('#storageWarning')).toContainText('paused');
  await page.fill('#sOther', '1000');
  await page.locator('#sOther').blur();
  expect(JSON.parse(await stored(page))).toEqual(x);
});

test('Pillar II and the house payment split match the assumptions', async ({page}) => {
  const x = blankState();
  x.persons[0].pillar2Rate = .06;
  await page.goto('/simulator.html#d=' + encodeState(x));
  await expect(page.getByText(/Pillar II employee rate.*6%/)).toBeAttached();
  await page.click('#addPerson');
  await expect(page.getByText(/Pillar II employee rate.*2%/)).toBeAttached();
  await expect(page.locator('#hPaidBy option').first()).toContainText('cash and investments');
});
