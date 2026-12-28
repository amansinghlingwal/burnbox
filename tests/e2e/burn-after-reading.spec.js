import { test, expect } from '@playwright/test';
import { createPaste, createViaUi } from './helpers.js';

const SECRET = 'e2e secret: correct horse battery staple 🔥\n<script>window.__xss = 1</script>';

/** Open a share link in a page and click through to the decrypted content. */
async function openLink(page, link) {
  await page.goto(link);
  await page.getByRole('button', { name: 'Open paste' }).click();
}

/** Record every request a page makes, including POST bodies. */
function recordRequests(page) {
  const seen = [];
  page.on('request', (r) => seen.push({ url: r.url(), body: r.postData() ?? '' }));
  return seen;
}

test('create a paste in the UI, read it once, then it is already read', async ({ browser, baseURL }) => {
  // --- Sender creates the paste through the create page ---------------------
  const senderCtx = await browser.newContext();
  const sender = await senderCtx.newPage();
  const senderRequests = recordRequests(sender);

  const link = await createViaUi(sender, { text: SECRET, maxViews: 1, expires: '10 minutes' });
  const url = new URL(link);
  const fragment = url.hash.slice(1);
  expect(url.origin).toBe(new URL(baseURL).origin);
  expect(url.pathname).toMatch(/^\/p\/[A-Za-z0-9_-]{22}$/);
  expect(fragment).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256-bit key, base64url
  await expect(sender.getByText(/opened once and expires after 10 minutes/)).toBeVisible();
  // The form no longer holds the plaintext.
  await expect(sender.getByText('correct horse')).toHaveCount(0);

  // The upload contained only ciphertext: no plaintext, no key, nowhere else.
  const uploads = senderRequests.filter((r) => r.url.endsWith('/api/pastes'));
  expect(uploads).toHaveLength(1);
  const uploaded = JSON.parse(uploads[0].body);
  expect(Object.keys(uploaded).sort()).toEqual(['ciphertext', 'expires_in_seconds', 'has_password', 'iv', 'max_views']);
  expect(uploaded).toMatchObject({ max_views: 1, expires_in_seconds: 600, has_password: false });
  for (const r of senderRequests) {
    expect(r.url + r.body).not.toContain('correct horse');
    expect(r.url + r.body).not.toContain(fragment);
    expect(new URL(r.url).origin).toBe(new URL(baseURL).origin);
  }
  await senderCtx.close();

  // --- First reader, in a fresh browser context -----------------------------
  const first = await browser.newContext();
  const page = await first.newPage();
  const requests = recordRequests(page);

  await page.goto(link);
  // Key is removed from the address bar before anything is fetched.
  await expect(page).toHaveURL(`${baseURL}${url.pathname}`);
  expect(await page.evaluate(() => location.hash)).toBe('');
  expect(requests.some((r) => r.url.includes('/api/'))).toBe(false); // nothing fetched before the click

  await page.getByRole('button', { name: 'Open paste' }).click();
  await expect(page.getByRole('heading', { name: 'Decrypted paste' })).toBeVisible();
  await expect(page.getByLabel('Paste contents')).toHaveText(SECRET);
  // Rendered as text, not executed.
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();

  // The key never left the browser, and nothing went to another origin.
  for (const r of requests) {
    expect(r.url + r.body).not.toContain(fragment);
    expect(new URL(r.url).origin).toBe(new URL(baseURL).origin);
  }
  await first.close();

  // --- Second reader, separate context, same link ---------------------------
  const second = await browser.newContext();
  const page2 = await second.newPage();
  await openLink(page2, link);
  await expect(page2.getByRole('heading', { name: 'This paste is gone' })).toBeVisible();
  await expect(page2.getByText(/already opened, has expired or was removed\./)).toBeVisible();
  await expect(page2.getByText('correct horse')).toHaveCount(0);
  await second.close();
});

test('API-created paste: readable once, then already read', async ({ browser, request }) => {
  const paste = await createPaste(request, { text: 'via api', maxViews: 1 });
  expect(JSON.stringify(paste.body)).not.toContain(paste.fragment);
  for (const expected of [/Decrypted paste/, /This paste is gone/]) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await openLink(page, paste.link);
    await expect(page.getByRole('heading', { name: expected })).toBeVisible();
    await ctx.close();
  }
});

// A failed request must not lose the paste. Reloading can't help, because the
// key is already gone from the address bar.
for (const [problem, answer, message] of [
  ['the connection drops', (route) => route.abort(), 'Check your connection and try again.'],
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

test('password paste created in the UI needs the password; a wrong one can be retried', async ({ browser }) => {
  const senderCtx = await browser.newContext();
  const sender = await senderCtx.newPage();
  const link = await createViaUi(sender, { text: 'locked e2e secret', password: 'hunter2hunter2', maxViews: 2 });
  await expect(sender.getByText(/Send the password separately/)).toBeVisible();
  expect(new URL(link).hash).toMatch(/^#[A-Za-z0-9_-]{64}\.[A-Za-z0-9_-]{16}$/); // wrapped key . IV
  await senderCtx.close();

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await openLink(page, link);
  const field = page.getByLabel('Password');
  await field.fill('wrong-password');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText(/Wrong password/)).toBeVisible();

  await field.fill('hunter2hunter2');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByLabel('Paste contents')).toHaveText('locked e2e secret');
  await ctx.close();
});

test('create page rejects a short password and empty content without uploading', async ({ page }) => {
  const requests = recordRequests(page);
  await page.goto('/new');
  await page.getByRole('button', { name: 'Create secure link' }).click();
  await expect(page.getByText('Add some text or choose a file first.')).toBeVisible();

  await page.getByLabel('Text to share').fill('something');
  await page.getByLabel('Password (optional)').fill('short');
  await page.getByRole('button', { name: 'Create secure link' }).click();
  await expect(page.getByRole('status')).toHaveText(/Use a password of at least 8 characters/);
  expect(requests.some((r) => r.url.includes('/api/pastes'))).toBe(false);
});

test('file uploaded in the UI downloads with its original name', async ({ browser }) => {
  const senderCtx = await browser.newContext();
  const sender = await senderCtx.newPage();
  const senderRequests = recordRequests(sender);
  const link = await createViaUi(sender, {
    file: { name: 'quarterly-report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fake') },
  });
  // Neither the content nor the file name was uploaded in the clear.
  for (const r of senderRequests) expect(r.body).not.toMatch(/quarterly-report|%PDF/);
  await senderCtx.close();

  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  await openLink(page, link);
  await expect(page.getByRole('heading', { name: 'Decrypted file' })).toBeVisible();
  await expect(page.getByText('quarterly-report.pdf')).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download file' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('quarterly-report.pdf');
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  expect(Buffer.concat(chunks).toString()).toBe('%PDF-1.4 fake');
  await ctx.close();
});

test('API-created file paste downloads with its original name', async ({ browser, request }) => {
  const bytes = new TextEncoder().encode('%PDF-1.4 fake');
  const paste = await createPaste(request, {
    file: { bytes, name: 'report.pdf', mime: 'application/pdf' },
  });
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  await openLink(page, paste.link);
  await expect(page.getByRole('heading', { name: 'Decrypted file' })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download file' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('report.pdf');
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  expect(Buffer.concat(chunks).toString()).toBe('%PDF-1.4 fake');
  await ctx.close();
});

test('link without a key does not consume the paste', async ({ browser, request }) => {
  const paste = await createPaste(request, { text: 'still here', maxViews: 1 });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  await page.goto(paste.path); // key missing
  await expect(page.getByRole('heading', { name: 'This link is incomplete' })).toBeVisible();

  await openLink(page, paste.link); // full link still works afterwards
  await expect(page.getByLabel('Paste contents')).toHaveText('still here');
  await ctx.close();
});

test('page is served with security headers and cannot be framed', async ({ request }) => {
  const res = await request.get('/p/AAAAAAAAAAAAAAAAAAAAAA');
  const h = res.headers();
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['content-security-policy']).toContain("script-src 'self'");
  expect(h['x-frame-options']).toBe('DENY');
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBe('no-referrer');
  expect(h['cache-control']).toBe('no-store');
});
