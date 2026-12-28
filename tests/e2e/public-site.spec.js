// The public site: built and run with deploy/public-site.settings, which lowers
// the limits and turns on the report page.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { createViaUi } from './helpers.js';

const MB = 1024 * 1024;

// Its API trusts one proxy, as on the host. Every test comes from an address of
// its own, so that they don't use up each other's limits.
test.use({
  extraHTTPHeaders: async ({}, use, { line, retry }) => {
    await use({ 'X-Forwarded-For': `10.${retry}.${line >> 8}.${line & 255}` });
  },
});

test('the home page states the limits of this site', async ({ page }) => {
  await page.goto('/');
  for (const facts of ['.hero-facts', '.burn-facts']) {
    await expect(page.locator(facts)).toContainText('1 to 5');
    await expect(page.locator(facts)).toContainText('10 minutes or 1 hour');
  }
  await expect(page.locator('.hero-facts')).toContainText('Up to 2 MB, name encrypted too');
});

test('the create page says it is a demo and offers only what the server accepts', async ({ page }) => {
  await page.goto('/new');
  await expect(page.getByText(
    'This is a small public demo. Files can be up to 2 MB, links last an hour at most, ' +
      'and the site may go offline without notice.',
  )).toBeVisible();
  await expect(page.getByLabel('Expires after').locator('option')).toHaveText(['10 minutes', '1 hour']);
  await page.getByLabel('Text to share').fill('x');
  await page.getByLabel('Views allowed').fill('6');
  await page.getByRole('button', { name: 'Create secure link' }).click();
  await expect(page.getByText('Views must be a whole number from 1 to 5.')).toBeVisible();
});

test('a file over the limit is refused before anything is uploaded', async ({ page }) => {
  const uploads = [];
  page.on('request', (r) => r.method() === 'POST' && uploads.push(r.url()));
  await page.goto('/new');
  await page.getByText('File', { exact: true }).click();
  await expect(page.getByText('Up to 2 MB. The file name is encrypted too.')).toBeVisible();
  await page.getByLabel('File to share').setInputFiles({
    name: 'big.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2 * MB + 1),
  });
  await page.getByRole('button', { name: 'Create secure link' }).click();
  await expect(page.getByText('That is too large. The maximum is 2 MB.')).toBeVisible();
  expect(uploads).toEqual([]);
});

test('a file of exactly the maximum size with a password arrives intact', async ({ page, browser }) => {
  const buffer = randomBytes(2 * MB);
  const name = `${'ü'.repeat(100)}.bin`;
  const link = await createViaUi(page, {
    file: { name, mimeType: 'application/octet-stream', buffer }, password: 'long enough', maxViews: 5, expires: '1 hour',
  });
  const reader = await (await browser.newContext()).newPage();
  await reader.goto(link);
  await reader.getByRole('button', { name: 'Open paste' }).click();
  await reader.getByLabel('Password').fill('long enough');
  await reader.getByRole('button', { name: 'Unlock' }).click();
  const [download] = await Promise.all([
    reader.waitForEvent('download'),
    reader.getByRole('button', { name: 'Download file' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(name);
  expect(readFileSync(await download.path()).equals(buffer)).toBe(true);
});

for (const [status, retryAfter, message] of [
  [429, '1500', 'Upload limit reached for now. Please wait about 25 minutes and try again.'],
  [503, '7200', 'burnbox is at its limit right now. Please wait about 2 hours and try again.'],
]) {
  test(`an upload answered with ${status} says how long to wait and keeps the text`, async ({ page }) => {
    await page.route('**/api/pastes', (route) =>
      route.fulfill({ status, headers: { 'Retry-After': retryAfter }, json: { detail: 'x' } }));
    await page.goto('/new');
    await page.getByLabel('Text to share').fill('still here');
    await page.getByRole('button', { name: 'Create secure link' }).click();
    await expect(page.getByText(message)).toBeVisible();
    await expect(page.getByLabel('Text to share')).toHaveValue('still here');
  });
}
