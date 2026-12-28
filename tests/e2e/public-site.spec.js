// The public site: built and run with deploy/public-site.settings, which lowers
// the limits and turns on the report page.

import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';
import { createPaste, createViaUi } from './helpers.js';

const MB = 1024 * 1024;

// Its API trusts one proxy, as on the host. Every test comes from an address of
// its own, so that they don't use up each other's limits.
test.use({
  extraHTTPHeaders: async ({}, use, { line, retry }) => {
    await use({ 'X-Forwarded-For': `10.${retry}.${line >> 8}.${line & 255}` });
  },
});

/** Open a share link and click through to its content. */
async function openLink(page, link) {
  await page.goto(link);
  await page.getByRole('button', { name: 'Open paste' }).click();
}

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
  await openLink(reader, link);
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

// ---- a paste that could not be opened ---------------------------------------------------

/** Sends the start of an answer, then drops the connection. */
async function breakOff(route) {
  const server = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 1000, 'Access-Control-Allow-Origin': '*' });
    res.write('{"ciphertext":"AAAA', () => res.destroy());
    server.close();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  await route.continue({ url: `http://127.0.0.1:${server.address().port}/` });
}

// A failed request must not lose the paste. Reloading can't help, because the
// key is already gone from the address bar.
for (const [problem, answer, message] of [
  ['the connection drops', (route) => route.abort(), 'Check your connection and try again.'],
  [
    'the connection drops halfway through the paste',
    breakOff,
    'The connection may have dropped on the way. That can use up a view. If the link allows more, you can try again.',
  ],
  [
    'a limit is reached',
    (route) => route.fulfill({ status: 429, headers: { 'Retry-After': '30' }, json: {} }),
    'Please wait 30 seconds and try again. The paste has not been opened.',
  ],
  [
    'the site is busy for a long time',
    (route) => route.fulfill({ status: 503, headers: { 'Retry-After': '2400' }, json: {} }),
    'Please wait about 40 minutes and try again. The paste has not been opened, but it may expire before then.',
  ],
  [
    'the server has a problem',
    (route) => route.fulfill({ status: 502, body: 'Bad gateway' }),
    'The server returned an error (502). Please try again in a moment.',
  ],
]) {
  test(`when ${problem}, the paste can be opened again in the same tab`, async ({ page, request }) => {
    const paste = await createPaste(request, { text: 'still there', maxViews: 1 });
    await page.route('**/api/pastes/*', answer, { times: 1 });
    await openLink(page, paste.link);
    await expect(page.getByText(message)).toBeVisible();
    // The key is held in memory only.
    expect(page.url()).not.toContain('#');
    const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]));
    expect(stored).not.toContain(paste.fragment);

    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByLabel('Paste contents')).toHaveText('still there');
    expect(page.url()).not.toContain('#');
  });
}

// ---- the report page -------------------------------------------------------------------

const deleteIt = (page) => page.getByRole('button', { name: 'Delete what it holds' });
const confirmIt = (page) => page.getByRole('button', { name: 'Yes, delete it' });
const THANKS = 'Thank you. If that link still worked, it is deleted now.';

test('a reported link is deleted for everyone, and its key never leaves the browser', async ({ page, request, baseURL }) => {
  const paste = await createPaste(request, { text: 'something bad', maxViews: 5 });
  const requests = [];
  page.on('request', (r) => requests.push(`${r.url()} ${r.postData() ?? ''}`));
  await page.goto('/report');
  await expect(page.getByText(
    'Did a burnbox link bring you something harmful or illegal? Paste it here to delete what it holds. ' +
      'It is deleted for everyone right away and cannot be restored. ' +
      'The part after the # is the key. It stays in your browser.',
  )).toBeVisible();
  await page.getByLabel('Link').fill(`  ${baseURL}${paste.link}\n`);
  await deleteIt(page).click();

  // The page keeps the id only, and nothing is sent before the second click.
  await expect(page.getByText(paste.path)).toBeVisible();
  const kept = await page.evaluate(() =>
    document.documentElement.outerHTML + [...document.querySelectorAll('input')].map((i) => i.value).join());
  expect(kept).not.toContain(paste.fragment);
  expect(requests.filter((r) => r.includes('/api/'))).toEqual([]);

  await confirmIt(page).click();
  await expect(page.getByText(THANKS)).toBeVisible();
  expect(requests.filter((r) => r.includes('/api/'))).toEqual([`${baseURL}/api/reports {"id":"${paste.id}"}`]);
  expect(requests.join('\n')).not.toContain(paste.fragment);

  await openLink(page, paste.link);
  await expect(page.getByText(/already opened, has expired or was removed\./)).toBeVisible();
});

test('a report can be cancelled', async ({ page, request, baseURL }) => {
  const paste = await createPaste(request, { text: 'fine after all' });
  await page.goto('/report');
  await page.getByLabel('Link').fill(baseURL + paste.link);
  await deleteIt(page).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Link')).toHaveValue('');
  await openLink(page, paste.link);
  await expect(page.getByLabel('Paste contents')).toHaveText('fine after all');
});

test('a link\'s own page opens the report page with the link filled in', async ({ page, request, baseURL }) => {
  const paste = await createPaste(request, { text: 'x' });
  await page.goto(paste.link);
  await page.getByRole('contentinfo').getByRole('link', { name: 'Report this link' }).click();
  await expect(page.getByLabel('Link')).toHaveValue(baseURL + paste.path);
  // Another link in the same tab only changes the part after the #.
  await page.evaluate(() => { window.location.hash = 'B'.repeat(22); });
  await expect(page.getByLabel('Link')).toHaveValue(`${baseURL}/p/${'B'.repeat(22)}`);
  await page.goBack();
  await expect(page.getByLabel('Link')).toHaveValue(baseURL + paste.path);
  await deleteIt(page).click();
  await confirmIt(page).click();
  await expect(page.getByText(THANKS)).toBeVisible();
});

test('only links of this site can be reported', async ({ page }) => {
  await page.goto('/report');
  for (const [text, message] of [
    ['', /not a link from this site/],
    ['some words', /not a link from this site/],
    [`https://other.example/p/${'A'.repeat(22)}`, /belongs to another site/],
  ]) {
    await page.getByLabel('Link').fill(text);
    await deleteIt(page).click();
    await expect(page.getByRole('status')).toHaveText(message);
    await expect(confirmIt(page)).toBeHidden();
  }
});

for (const [problem, answer, message] of [
  ['refused', (route) => route.fulfill({ status: 429, headers: { 'Retry-After': '42' }, json: {} }),
    'Too many reports for now. Please wait 42 seconds and try again.'],
  ['lost', (route) => route.abort(), 'Could not reach the server. Check your connection and try again.'],
]) {
  test(`a report that was ${problem} can be sent again`, async ({ page }) => {
    await page.route('**/api/reports', answer, { times: 1 });
    await page.goto(`/report#${'A'.repeat(22)}`);
    await deleteIt(page).click();
    await confirmIt(page).click();
    await expect(page.getByText(message)).toBeVisible();
    await confirmIt(page).click();
    await expect(page.getByText(THANKS)).toBeVisible();
  });
}

test('the sender sees that a report can be the reason', async ({ page, request }) => {
  const link = await createViaUi(page, { text: 'x', maxViews: 3 });
  const id = new URL(link).pathname.split('/').pop();
  expect((await request.post('/api/reports', { data: { id } })).status()).toBe(202);
  await page.goto('/dashboard');
  const card = page.locator(`.link-card[data-id="${id}"]`);
  await expect(card.locator('.badge')).toHaveText('Burned');
  await expect(card).toContainText('Burned early, by you or after a report. Its content has been deleted.');
  await expect(page.getByText(/keep working until they are read, expire or are reported/)).toBeVisible();
});

test('every page links to the report page, fits a narrow phone and breaks no CSP rule', async ({ page }) => {
  const violations = [];
  page.on('console', (m) => /Content Security Policy/.test(m.text()) && violations.push(m.text()));
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of ['/', '/new', '/dashboard', '/threat-model', '/report', `/p/${'A'.repeat(22)}#x`]) {
    await page.goto(path);
    const name = path.startsWith('/p/') ? 'Report this link' : 'Report a link';
    await expect(page.getByRole('contentinfo').getByRole('link', { name })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
  await page.goto(`/report#${'A'.repeat(22)}`);
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Report a link' })).toHaveAttribute('aria-current', 'page');
  await deleteIt(page).click();
  await expect(confirmIt(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(violations).toEqual([]);
});
