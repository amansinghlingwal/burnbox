import { test, expect } from '@playwright/test';
import { webglRenderer } from './render.js';

// These tests start with empty storage, so the intro plays like a first visit.
test.use({ storageState: { cookies: [], origins: [] } });

const intro = (page) => page.locator('.intro');
const state = (page) => intro(page).getAttribute('data-state');

/** Sweep the pointer across the viewport, one row about a brush-width below
 *  the last (like a person wiping a window), until it snaps open.
 *  Returns how many sweeps it took. */
async function drawUntilRevealed(page) {
  const { width: W, height: H } = page.viewportSize();
  for (let row = 0; row < 40; row++) {
    const y = 60 + ((row * 130) % (H - 80));
    const [x0, x1] = row % 2 ? [W - 20, 20] : [20, W - 20];
    for (let i = 0; i <= 24; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 24, y + (i % 2) * 18);
    if ((await state(page)) !== 'encrypted') return row + 1;
    // Coverage is sampled every 120 ms; give it a beat before the next sweep.
    await page.waitForTimeout(130);
    if ((await state(page)) !== 'encrypted') return row + 1;
  }
  throw new Error('never revealed');
}

test('first visit: intro covers the page, which is inert behind it', async ({ page }) => {
  await page.goto('/');
  await expect(intro(page)).toBeVisible();
  await expect(intro(page)).toHaveAttribute('role', 'dialog');
  await expect(intro(page)).toHaveAttribute('aria-modal', 'true');
  expect(await state(page)).toBe('encrypted');
  for (const sel of ['.site-header', '#app', '.site-footer', '.dock']) {
    await expect(page.locator(sel)).toHaveAttribute('inert', '');
  }
  await expect(page.getByRole('button', { name: 'Skip intro' })).toBeVisible();
  await expect(page.getByRole('button', { name: /press Enter to decrypt/ })).toBeFocused();
});

test('draw to decrypt, hold to burn, then the home page is revealed and focused', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(intro(page)).toBeVisible();

  // Partial wiping does not open it; coverage climbs.
  await page.mouse.move(40, 40);
  await page.mouse.move(400, 60);
  expect(await state(page)).toBe('encrypted');
  const sweeps = await drawUntilRevealed(page);
  expect(sweeps).toBeLessThanOrEqual(5); // bigger brush: a few sweeps, not a dozen
  expect(Number(await intro(page).getAttribute('data-coverage'))).toBeGreaterThanOrEqual(0.6);
  expect(await state(page)).toBe('revealed');

  const ring = page.getByRole('button', { name: 'Hold to burn' });
  await expect(ring).toBeVisible();
  await expect(ring).toBeFocused();

  // A short hold that is released early does not burn; progress drains.
  const box = await ring.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(250); // the ring now fills in 0.9 s
  await page.mouse.up();
  const partial = Number(await ring.getAttribute('data-progress'));
  expect(partial).toBeGreaterThan(0);
  expect(partial).toBeLessThan(1);
  await expect.poll(async () => Number(await ring.getAttribute('data-progress'))).toBe(0);
  expect(await state(page)).toBe('revealed');

  // A full hold burns.
  await page.mouse.down();
  await expect.poll(() => state(page), { timeout: 5000 }).toBe('burning');
  await page.mouse.up();
  await expect(intro(page)).toHaveCount(0, { timeout: 8000 });

  await expect(page.locator('#app')).not.toHaveAttribute('inert', '');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(page.locator('.dock')).toBeVisible();
  expect(errors).toEqual([]);

  // Seen for this session: a reload goes straight to the page.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(intro(page)).toHaveCount(0);
});

test('reaches the fully visible headline within about 8 seconds of page load', async ({ page }) => {
  // The 8 s budget is about real devices. Headless Chromium renders this
  // full-screen shader in software (SwiftShader), often at ~12 fps, which slows
  // every simulated mouse move. Count frames over the whole run (injected by
  // Playwright, not affected by the CSP) and only assert wall-clock time when
  // the run averaged a real frame rate.
  await page.addInitScript(() => {
    window.__frames = 0;
    const tick = () => {
      window.__frames++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const start = Date.now();
  await page.goto('/');
  await expect(intro(page)).toBeVisible();

  const sweeps = await drawUntilRevealed(page);
  expect(sweeps).toBeLessThanOrEqual(5);

  const ring = page.getByRole('button', { name: 'Hold to burn' });
  await expect(ring).toBeVisible();
  const box = await ring.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const holdStart = Date.now();
  await page.mouse.down();
  await expect.poll(() => state(page), { timeout: 5000, intervals: [50] }).toBe('burning');
  const holdMs = Date.now() - holdStart;
  await page.mouse.up();

  await expect(intro(page)).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const total = Date.now() - start;
  const fps = Math.round(await page.evaluate(() => (window.__frames * 1000) / performance.now()));

  expect(holdMs).toBeLessThan(1600); // was 1.6 s; now 0.9 s plus polling slack
  test.info().annotations.push({ type: 'intro timing', description: `${(total / 1000).toFixed(2)} s at ${fps} fps, ${sweeps} sweeps` });
  if (fps >= 30) {
    expect(total).toBeLessThan(8000);
  } else {
    test.info().annotations.push({
      type: 'budget not asserted',
      description: `software rendering at ${fps} fps; the 8 s wall-clock budget needs a real GPU`,
    });
  }
});

// ---- "it gets stuck" regressions --------------------------------------------------------

test('a click on the ring explains it needs holding instead of doing nothing', async ({ page }) => {
  await page.goto('/');
  await expect(intro(page)).toBeVisible();
  await page.keyboard.press('Enter');
  const ring = page.getByRole('button', { name: 'Hold to burn' });
  await expect(ring).toBeVisible();
  await page.waitForTimeout(500);
  await ring.click();
  await expect(page.locator('#burn-help')).toHaveText(/Keep holding/);
  await expect(page.locator('#burn-help')).toHaveClass(/is-nudged/);
  expect(await state(page)).toBe('revealed'); // still a hold, not a click
  // A quick key press on the ring nudges too.
  await ring.focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#burn-help')).toHaveText(/Keep holding/);
  expect(await state(page)).toBe('revealed');
});

test('coverage is measured again after the pointer stops moving', async ({ page }) => {
  await page.goto('/');
  await expect(intro(page)).toBeVisible();
  await page.mouse.move(40, 360);
  await page.waitForTimeout(200);
  const checksBefore = Number((await intro(page).getAttribute('data-checks')) || 0);
  // A quick burst: most of these moves fall inside the 120 ms throttle.
  for (let x = 60; x <= 1240; x += 140) await page.mouse.move(x, 360);
  const coverageDuringBurst = Number((await intro(page).getAttribute('data-coverage')) || 0);
  await page.waitForTimeout(400); // pointer stopped
  const checksAfter = Number(await intro(page).getAttribute('data-checks'));
  const coverageAfter = Number(await intro(page).getAttribute('data-coverage'));
  expect(checksAfter).toBeGreaterThan(checksBefore);
  expect(coverageAfter).toBeGreaterThanOrEqual(coverageDuringBurst);
  expect(coverageAfter).toBeGreaterThan(0.1); // the whole stroke was counted
});

test('slow frames lower the render resolution instead of freezing input', async ({ page }) => {
  await page.goto('/');
  await expect(intro(page)).toBeVisible();
  const { renderer, software } = await webglRenderer(page);
  if (software) {
    // Software WebGL is slow: within a few seconds the intro must step down
    // its resolution (it decides every 20 frames).
    await expect
      .poll(async () => Number(await intro(page).getAttribute('data-quality')), { timeout: 10_000 })
      .toBeLessThan(1);
  } else {
    await page.waitForTimeout(2500);
    expect(Number(await intro(page).getAttribute('data-quality'))).toBeGreaterThan(0);
  }
  test.info().annotations.push({ type: 'render', description: `${renderer}, quality ${await intro(page).getAttribute('data-quality')}` });
  const canvasWidth = await page.locator('.intro-gl').evaluate((c) => c.width);
  expect(canvasWidth).toBeGreaterThan(0);
});

test('keyboard only: Enter decrypts, holding Space burns', async ({ page }) => {
  await page.goto('/');
  await expect(intro(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect.poll(() => state(page)).toBe('revealed');
  await expect(page.getByRole('button', { name: 'Hold to burn' })).toBeFocused();
  await page.keyboard.down('Space');
  await expect.poll(() => state(page), { timeout: 5000 }).toBe('burning');
  await page.keyboard.up('Space');
  await expect(intro(page)).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

test('Tab stays inside the intro dialog', async ({ page }) => {
  await page.goto('/');
  await expect(intro(page)).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('.intro'))).toBe(true);
  }
});

test('Skip and Escape leave immediately; "Don\'t show again" is remembered', async ({ page, context }) => {
  await page.goto('/');
  await expect(intro(page)).toBeVisible(); // its code loads lazily; wait for it
  await page.keyboard.press('Escape');
  await expect(intro(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // New tab (new session storage) shows it again...
  const second = await context.newPage();
  await second.goto('/');
  await expect(intro(second)).toBeVisible();
  // ...until the visitor opts out.
  await second.getByLabel("Don't show again").check();
  await second.getByRole('button', { name: 'Skip intro' }).click();
  await expect(intro(second)).toHaveCount(0);
  expect(await second.evaluate(() => localStorage.getItem('burnbox:intro'))).toBe('off');

  const third = await context.newPage();
  await third.goto('/');
  await expect(third.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(intro(third)).toHaveCount(0);
  // ?intro=1 replays it on demand.
  await third.goto('/?intro=1');
  await expect(intro(third)).toBeVisible();
});

test('never shown on paste links or other pages', async ({ page }) => {
  for (const path of ['/new', '/dashboard', '/threat-model', '/p/AAAAAAAAAAAAAAAAAAAAAA#x']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(intro(page)).toHaveCount(0);
  }
});

test('reduced motion: no intro at all', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(intro(page)).toHaveCount(0);
  await ctx.close();
});

test('the intro stays within the CSP and makes no network requests of its own', async ({ page, baseURL }) => {
  const violations = [];
  page.on('console', (m) => /Content Security Policy/.test(m.text()) && violations.push(m.text()));
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.goto('/');
  await expect(intro(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  await expect(intro(page)).toHaveCount(0);
  expect(violations).toEqual([]);
  for (const u of requests) expect(new URL(u).origin).toBe(new URL(baseURL).origin);
  expect(requests.filter((u) => u.includes('/api/'))).toEqual([]);
});
