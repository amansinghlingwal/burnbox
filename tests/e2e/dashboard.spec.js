import { test, expect } from '@playwright/test';
import { createViaUi } from './helpers.js';

test('empty dashboard shows a call to action and the storage note', async ({ page, baseURL }) => {
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Your links' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No links from this browser yet' })).toBeVisible();
  await expect(page.getByText(/Clearing your browser data/)).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Create a link' }).click();
  await expect(page).toHaveURL(`${baseURL}/new`);
});

test('links created here show on the dashboard and can be burned early', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const requests = [];
  page.on('request', (r) => requests.push({ url: r.url(), headers: r.headers() }));

  const link = await createViaUi(page, { text: 'dashboard secret', maxViews: 3 });
  const id = new URL(link).pathname.split('/').pop();
  const fragment = new URL(link).hash.slice(1);

  // Only the owner token was stored: no link, no key.
  const all = await page.evaluate(() => ({ ...localStorage }));
  const stored = Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('burnbox:owner:')));
  expect(Object.keys(stored)).toEqual([`burnbox:owner:${id}`]);
  // The only other key is the intro preference, never a link or key.
  expect(Object.keys(all).filter((k) => !k.startsWith('burnbox:owner:'))).toEqual(['burnbox:intro']);
  const saved = JSON.parse(stored[`burnbox:owner:${id}`]);
  expect(saved.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(JSON.stringify(stored)).not.toContain(fragment);

  // A reader opens it once in another context.
  const readerCtx = await browser.newContext();
  const reader = await readerCtx.newPage();
  await reader.goto(link);
  await reader.getByRole('button', { name: 'Open paste' }).click();
  await expect(reader.getByLabel('Paste contents')).toHaveText('dashboard secret');
  await readerCtx.close();

  // The owner sees it on the dashboard with its views and countdown.
  await page.goto('/dashboard');
  const card = page.locator(`.link-card[data-id="${id}"]`);
  await expect(card.locator('.badge')).toHaveText('Active');
  await expect(card).toContainText('1 of 3 views used');
  await expect(card.locator('progress')).toHaveAttribute('max', '3');
  await expect(card.locator('.time-left')).toHaveText(/^Expires in \d+m \d{2}s$/);
  const first = await card.locator('.time-left').textContent();
  await expect(card.locator('.time-left')).not.toHaveText(first); // counting down

  // The owner token went only in the Authorization header, to our own API.
  const ownerCalls = requests.filter((r) => r.url.includes('/api/owner/'));
  expect(ownerCalls.length).toBeGreaterThan(0);
  for (const r of ownerCalls) {
    expect(r.url).not.toContain(saved.token);
    expect(r.headers.authorization).toBe(`Bearer ${saved.token}`);
    expect(new URL(r.url).origin).toBe(new URL(baseURL).origin);
  }

  // Burn now, with a confirmation step.
  await card.getByRole('button', { name: 'Burn now' }).click();
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card.locator('.badge')).toHaveText('Active');
  await card.getByRole('button', { name: 'Burn now' }).click();
  await card.getByRole('button', { name: 'Yes, burn it' }).click();
  await expect(card.locator('.badge')).toHaveText('Burned');
  await expect(card.getByRole('button', { name: 'Burn now' })).toBeHidden();

  // The link is dead for everyone.
  const lateCtx = await browser.newContext();
  const late = await lateCtx.newPage();
  await late.goto(link);
  await late.getByRole('button', { name: 'Open paste' }).click();
  await expect(late.getByRole('heading', { name: 'This paste is gone' })).toBeVisible();
  await lateCtx.close();

  // Another browser (no tokens) sees nothing.
  const otherCtx = await browser.newContext();
  const other = await otherCtx.newPage();
  await other.goto('/dashboard');
  await expect(other.getByRole('heading', { name: 'No links from this browser yet' })).toBeVisible();
  await otherCtx.close();
  await ctx.close();
});

test('clearing browser data removes the links from the dashboard', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await createViaUi(page, { text: 'forget me' });
  await page.goto('/dashboard');
  await expect(page.locator('.link-card')).toHaveCount(1);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'No links from this browser yet' })).toBeVisible();
  await ctx.close();
});

test('home page → create → dashboard → burn → the link reports already read or expired', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  // Start on the home page and follow its call to action.
  await page.goto('/');
  await page.getByRole('main').getByRole('link', { name: 'Create a link' }).click();
  await expect(page).toHaveURL(`${baseURL}/new`);

  await page.getByLabel('Text to share').fill('burn me from the dashboard');
  await page.getByLabel('Views allowed').fill('2');
  await page.getByRole('button', { name: 'Create secure link' }).click();
  const link = await page.getByLabel('Share link').inputValue();
  const id = new URL(link).pathname.split('/').pop();

  // The result page leads to the dashboard, where the new link is listed.
  await page.getByRole('main').getByRole('link', { name: 'Your links', exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}/dashboard`);
  const card = page.locator(`.link-card[data-id="${id}"]`);
  await expect(card.locator('.badge')).toHaveText('Active');
  await expect(card).toContainText('0 of 2 views used');

  // Burn it.
  await card.getByRole('button', { name: 'Burn now' }).click();
  await card.getByRole('button', { name: 'Yes, burn it' }).click();
  await expect(card.locator('.badge')).toHaveText('Burned');

  // The recipient opens the link in a separate browser and finds it gone.
  const recipientCtx = await browser.newContext();
  const recipient = await recipientCtx.newPage();
  await recipient.goto(link);
  await recipient.getByRole('button', { name: 'Open paste' }).click();
  await expect(recipient.getByRole('heading', { name: 'This paste is gone' })).toBeVisible();
  await expect(recipient.getByText(/already opened, has expired or was removed\./)).toBeVisible();
  await expect(recipient.getByText('burn me from the dashboard')).toHaveCount(0);

  await recipientCtx.close();
  await ctx.close();
});
