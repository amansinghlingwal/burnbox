import { test, expect } from '@playwright/test';
import { webglRenderer } from './render.js';

test('home page: hero, live demo, sections, and the create button', async ({ page, baseURL }) => {
  const requests = [];
  page.on('request', (r) => requests.push({ url: r.url(), body: r.postData() ?? '' }));
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Share secrets that burn after reading');
  await expect(page.getByRole('heading', { name: 'How it works' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What the server can see' })).toBeAttached();

  // The live demo really encrypts: typing changes the ciphertext and the IV,
  // while the key in the link stays put.
  const cipher = page.locator('.demo-cipher');
  const iv = page.locator('.demo-value');
  const key = page.locator('.demo-key');
  await expect(cipher).not.toHaveText('');
  const before = { cipher: await cipher.textContent(), iv: await iv.textContent(), key: await key.textContent() };
  expect(before.key).toMatch(/^[A-Za-z0-9_-]{43}$/);

  await page.getByLabel('Type a secret').fill('a different secret entirely');
  await expect(cipher).not.toHaveText(before.cipher);
  await expect(iv).not.toHaveText(before.iv);
  await expect(key).toHaveText(before.key);

  // The server panel mirrors the demo: ciphertext stored, plaintext and key kept.
  await expect(page.locator('.keep-text')).toHaveText('a different secret entirely');
  await expect(page.locator('.row-ui')).toContainText('ciphertext');
  await expect(page.locator('.row-ui')).toContainText('expires_at');
  await expect(page.locator('.row-ui')).not.toContainText('a different secret');

  // The demo never touches the network: no API calls, nothing to other origins.
  expect(requests.filter((r) => r.url.includes('/api/'))).toEqual([]);
  for (const r of requests) expect(new URL(r.url).origin).toBe(new URL(baseURL).origin);
  expect(errors).toEqual([]);

  await page.getByRole('main').getByRole('link', { name: 'Create a link' }).click();
  await expect(page).toHaveURL(`${baseURL}/new`);
  await expect(page.getByLabel('Text to share')).toBeVisible();
});

test('fonts are self-hosted and load under the CSP', async ({ page, baseURL }) => {
  const fontRequests = [];
  page.on('request', (r) => r.resourceType() === 'font' && fontRequests.push(r.url()));
  const cspErrors = [];
  page.on('console', (m) => /Content Security Policy/.test(m.text()) && cspErrors.push(m.text()));
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() =>
    [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')),
  );
  expect(loaded).toEqual(expect.arrayContaining(['League Spartan', 'Figtree']));
  expect(fontRequests.length).toBeGreaterThan(0);
  for (const u of fontRequests) expect(new URL(u).origin).toBe(new URL(baseURL).origin);
  expect(cspErrors).toEqual([]);
});

test('footer links to the threat model, rendered from the README', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('contentinfo').getByRole('link', { name: /Threat model/ }).click();
  await expect(page).toHaveURL(/\/threat-model$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Threat model' })).toBeVisible();
  await expect(page.getByText('The server can see:')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Known limitations' })).toBeVisible();
  await expect(page.getByText(/Anyone with the link can read the content/)).toBeVisible();
  await expect(page.getByRole('table')).toBeVisible();
});

test('a private copy shows nothing of the public demo', async ({ page }) => {
  await page.goto('/new');
  await expect(page.getByRole('heading', { name: 'Share a secret' })).toBeVisible();
  await expect(page.getByText(/public demo/)).toHaveCount(0);
  await expect(page.getByRole('contentinfo').getByRole('link', { name: /Report/ })).toHaveCount(0);
  await page.goto('/report');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Share secrets that burn after reading');
});

test('home page fits a 360px-wide phone without sideways scrolling', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const page = await ctx.newPage();
  for (const path of ['/', '/new', '/threat-model']) {
    await page.goto(path);
    const { scrollW, clientW } = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
    }));
    expect(scrollW, path).toBeLessThanOrEqual(clientW);
  }
  await page.goto('/');
  const h1Lines = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    return Math.round(h1.getBoundingClientRect().height / parseFloat(getComputedStyle(h1).lineHeight));
  });
  expect(h1Lines).toBeLessThanOrEqual(2);
  await expect(page.getByRole('main').getByRole('link', { name: 'Create a link' })).toBeInViewport();
  await ctx.close();
});

test('reduced motion: content is visible without animation', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto('/');
  const states = await page.evaluate(() =>
    ['.hero-title .line > span', '.hero-sub', '.demo', '.how-card', '.row-ui', '.key-link', '.burn-facts'].map((sel) => {
      const cs = getComputedStyle(document.querySelector(sel));
      return { sel, opacity: cs.opacity, animation: cs.animationName };
    }),
  );
  for (const s of states) {
    expect(s.opacity, s.sel).toBe('1');
    expect(s.animation, s.sel).toBe('none');
  }
  await ctx.close();
});

// ---- scroll performance: the "stuck" scrolling regression ------------------------------
// A blurred, fixed dock re-rendered everything scrolling under it each frame,
// stalling scrolling (133 ms hitches here, multi-second freezes on weaker GPUs).

test('no live blur on fixed or flat-backed elements', async ({ page }) => {
  await page.goto('/');
  const styles = await page.evaluate(() => {
    const bf = (sel) => getComputedStyle(document.querySelector(sel)).backdropFilter;
    const willChange = [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).willChange !== 'auto').map((el) => el.className);
    return { dock: bf('.dock'), howCard: bf('.how-card'), demo: bf('.demo'), willChange };
  });
  expect(styles.dock).toBe('none');        // fixed: would re-blur on every scroll frame
  expect(styles.howCard).toBe('none');     // flat colour behind it: blur shows nothing
  expect(styles.demo).toBe('none');        // over the moving eye a blur would re-render every frame
  expect(styles.willChange).toEqual([]);   // no permanently promoted layers
});

test('wheel scrolling the home page has no long frames', async ({ page }) => {
  await page.goto('/');
  await page.waitForTimeout(1000);
  await page.mouse.move(700, 300);
  await page.evaluate(() => {
    window.__ft = [];
    let last = performance.now();
    const f = (t) => {
      window.__ft.push(t - last);
      last = t;
      if (!window.__stop) requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(16);
  }
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(16);
  }
  const ft = await page.evaluate(() => {
    window.__stop = true;
    return window.__ft.slice(2);
  });
  const sorted = [...ft].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const worst = sorted.at(-1);
  const { renderer, software } = await webglRenderer(page);
  test.info().annotations.push({ type: 'scroll frames', description: `median ${median.toFixed(1)} ms, worst ${worst.toFixed(0)} ms on ${renderer}` });
  if (!software) {
    expect(worst).toBeLessThan(100); // GPU rendering: scrolling must not stall
  } else {
    test.info().annotations.push({ type: 'not asserted', description: 'software rendering (SwiftShader); frame times are not meaningful' });
  }
});

// ---- the scroll eye and the chapter reveals -----------------------------------------
// The home page is a scroll film: tall chapters with sticky copy over one fixed
// WebGL eye that opens, reads, scrambles, glints, burns and closes as you scroll.

// Copy and panels that reveal on scroll. (How-it-works steps and cards
// crossfade by design and are checked by the step test instead.)
const REVEALED = ['.ch-title', '.ch-lead', '.how-clause', '.row-ui', '.server-lead', '.server-note', '.server-title span', '.keep-list > div', '.key-link', '.burn-facts > div', '.ch-actions'];

/** Wheel down to the very bottom like a person, then let reveals finish. */
async function scrollToBottom(page) {
  await page.mouse.move(700, 400);
  for (let i = 0; i < 120; i++) {
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(25);
    const done = await page.evaluate(() => innerHeight + scrollY >= document.documentElement.scrollHeight - 2);
    if (done) break;
  }
  await page.waitForTimeout(1500);
}

/** Jump to a fraction of the chapter with this id (measured at the viewport middle). */
async function scrollToChapter(page, id, fraction = 0.5) {
  await page.evaluate(([id, f]) => {
    const s = document.getElementById(id);
    scrollTo(0, Math.max(0, s.offsetTop + s.offsetHeight * f - innerHeight / 2));
  }, [id, fraction]);
}

async function revealState(page) {
  return page.evaluate((sels) => sels.map((s) => {
    const els = [...document.querySelectorAll(s)];
    return {
      s,
      count: els.length,
      minOpacity: Math.min(...els.map((e) => Number(getComputedStyle(e).opacity))),
      // Leftover reveal offset = vertical translation. (Cards may also carry the
      // tilt effect's perspective/rotation, which is decorative and intended.)
      shifted: els.some((e) => {
        const t = getComputedStyle(e).transform;
        return t !== 'none' && Math.abs(new DOMMatrix(t).m42) > 0.5;
      }),
    };
  }), REVEALED);
}

const eyeNumber = (canvas, attr) => canvas.getAttribute(attr).then(Number);

test('the eye opens, reads and closes as you scroll through the chapters', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-bg', 'webgl');
  const canvas = page.locator('canvas.eye-gl');
  await expect(canvas).toHaveCount(1);
  await expect(page.locator('section[data-chapter]')).toHaveCount(7);

  // Hero: the eye is shut.
  await expect.poll(() => eyeNumber(canvas, 'data-eye-chapter')).toBeLessThan(0.6);
  expect(await eyeNumber(canvas, 'data-open')).toBeLessThan(0.15);

  // How it works: wide open. (Blinks dip briefly, so poll.)
  await scrollToChapter(page, 'how', 0.5);
  await expect.poll(() => eyeNumber(canvas, 'data-eye-chapter')).toBeGreaterThan(2.3);
  await expect.poll(() => eyeNumber(canvas, 'data-open')).toBeGreaterThan(0.9);

  // The last chapter: burned and closed again.
  await scrollToBottom(page);
  await expect.poll(() => eyeNumber(canvas, 'data-eye-chapter')).toBeGreaterThan(6.3);
  await expect.poll(() => eyeNumber(canvas, 'data-open')).toBeLessThan(0.05);

  // Every chapter's copy has revealed and sits where it belongs.
  for (const r of await revealState(page)) {
    expect(r.count, r.s).toBeGreaterThan(0);
    expect(r.minOpacity, r.s).toBe(1);
    expect(r.shifted, r.s).toBe(false);
  }
  await expect(page.getByRole('heading', { name: 'Ready to share a secret?' })).toBeVisible();

  // Canvas stays behind the content and never takes the pointer.
  expect(await canvas.evaluate((c) => [getComputedStyle(c).zIndex, getComputedStyle(c).pointerEvents])).toEqual(['-1', 'none']);
  // Resolution is capped: never more than 1.5 device pixels per CSS pixel.
  expect(await canvas.evaluate((c) => c.width / innerWidth)).toBeLessThanOrEqual(1.5);
  expect(errors).toEqual([]);
});

test('"How it works" lights up one step at a time as you scroll', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-bg', 'webgl');
  const how = page.locator('#how');
  for (const [fraction, step] of [[0.15, '0'], [0.5, '1'], [0.85, '2']]) {
    await scrollToChapter(page, 'how', fraction);
    await expect(how).toHaveAttribute('data-step', step);
    const current = how.locator('.how-step[aria-current="step"]');
    await expect(current).toHaveCount(1);
    await expect(how.locator('.how-card').nth(Number(step))).toBeVisible();
  }
});

test('copy tilts up from depth as it decrypts, then settles completely flat', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-bg', 'webgl');
  const lead = page.locator('#encrypt .ch-lead');
  // Not reached yet: tilted back, ready to rise.
  expect(await lead.evaluate((e) => e.style.transform)).toMatch(/rotateX\(-\d/);
  await scrollToChapter(page, 'encrypt', 0.6);
  // Arrived: no transform or opacity left behind on the text.
  await expect.poll(() => lead.evaluate((e) => e.style.transform + '|' + e.style.opacity)).toBe('|');
});

test('the hero plays its entrance: headline rises and decrypts, then everything is in place', async ({ page }) => {
  await page.goto('/');
  const title = page.locator('.hero-title');
  await expect(title).toHaveText('Share secrets that burn after reading');
  await expect(page.locator('.hero-title .dc[data-s]')).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator('.hero-sub .dc[data-s]')).toHaveCount(0);
  // The button and facts land just after the last letter does, so retry until they have.
  await expect(async () => {
    const states = await page.evaluate(() => ['.hero-title .line > span', '.hero-action', '.hero-facts > div'].map((sel) => {
      const cs = getComputedStyle(document.querySelector(sel));
      return { sel, opacity: cs.opacity, transform: cs.transform };
    }));
    for (const s of states) {
      expect(s.opacity, s.sel).toBe('1');
      expect(['none', 'matrix(1, 0, 0, 1, 0, 0)'], s.sel).toContain(s.transform);
    }
  }).toPass({ timeout: 10_000 });
  await expect(page.locator('body')).not.toHaveClass(/hero-await/);
});

test('renders with WebGL disabled: a static eye, no canvas, content intact', async ({ page }) => {
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      return /webgl/i.test(type) ? null : orig.call(this, type, ...rest);
    };
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-bg', 'static');
  await expect(page.locator('canvas.eye-gl')).toHaveCount(0);
  await expect(page.locator('svg.eye-static')).toHaveCount(1);
  await expect(page.locator('svg.eye-static')).toHaveAttribute('aria-hidden', 'true');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Share secrets that burn after reading');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(20, 18, 16)');
  await scrollToBottom(page);
  for (const r of await revealState(page)) expect(r.minOpacity, r.s).toBe(1);
  await expect(page.getByRole('heading', { name: 'Ready to share a secret?' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('renders with reduced motion: static eye, no reveals, nothing hidden', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const requested = [];
  page.on('request', (r) => requested.push(r.url()));
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-bg', 'static');
  await expect(page.locator('canvas.eye-gl')).toHaveCount(0);
  await expect(page.locator('svg.eye-static')).toHaveCount(1);
  // Everything is visible immediately, without scrolling, and never animated.
  for (const r of await revealState(page)) {
    expect(r.minOpacity, r.s).toBe(1);
    expect(r.shifted, r.s).toBe(false);
  }
  const inlineAnimated = await page.evaluate((sels) => sels.flatMap((s) => [...document.querySelectorAll(s)].filter((e) => /opacity|transform/.test(e.getAttribute('style') || '')).map(() => s)), REVEALED);
  expect(inlineAnimated).toEqual([]);
  // Chapters collapse to their content: no long sticky scroll to sit through.
  const tall = await page.evaluate(() => [...document.querySelectorAll('section[data-chapter]')].filter((s) => getComputedStyle(s.querySelector('.ch-sticky')).position === 'sticky').length);
  expect(tall).toBe(0);
  // The motion code is not even downloaded.
  expect(requested.some((u) => u.includes('home-motion'))).toBe(false);
  await ctx.close();
});

test('the eye stops rendering while the tab is hidden', async ({ page }) => {
  await page.goto('/');
  const canvas = page.locator('canvas.eye-gl');
  await expect(canvas).toHaveAttribute('data-running', 'true');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(canvas).toHaveAttribute('data-running', 'false');
  const framesBefore = Number(await canvas.getAttribute('data-frames'));
  await page.mouse.move(700, 400);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 150);
  await page.waitForTimeout(800);
  expect(Number(await canvas.getAttribute('data-frames'))).toBe(framesBefore); // no frames while hidden
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(canvas).toHaveAttribute('data-running', 'true');
  await expect.poll(async () => Number(await canvas.getAttribute('data-frames'))).toBeGreaterThan(framesBefore);
});

test('an idle page draws nothing', async ({ page }) => {
  await page.goto('/');
  const canvas = page.locator('canvas.eye-gl');
  await expect(canvas).toHaveAttribute('data-running', 'true');
  await page.waitForTimeout(800); // let the opening settle
  const a = Number(await canvas.getAttribute('data-frames'));
  await page.waitForTimeout(1000); // closed on the hero: no blinks either
  expect(Number(await canvas.getAttribute('data-frames'))).toBe(a);
});

test('chapter copy decrypts as you scroll down and re-encrypts going back up', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-bg', 'webgl');
  const title = page.locator('#how .ch-title');

  // Not reached yet: shown as ciphertext, but the real words are still the
  // text and the accessible name (glyphs are decoration only).
  await expect(title.locator('.dc[data-s="c"]').first()).toBeAttached();
  await expect(title).toHaveText('How it works');
  await expect(page.getByRole('heading', { name: 'How it works' })).toBeAttached();
  const lead = page.locator('#encrypt .ch-lead');
  // Layout size, not the drawn box: the copy is in 3D perspective as it arrives.
  const layoutSize = () => lead.evaluate((e) => [e.offsetWidth, e.offsetHeight]);
  const boxBefore = await layoutSize();

  // At the bottom, every chapter is plain text, with no layout change.
  await scrollToBottom(page);
  await expect(page.locator('.dc[data-s]')).toHaveCount(0);
  await scrollToChapter(page, 'encrypt', 0.3);
  await page.waitForTimeout(200);
  expect(await layoutSize()).toEqual(boxBefore);

  // Back at the top, the later chapters are ciphertext again.
  await page.evaluate(() => scrollTo(0, 0));
  await expect(title.locator('.dc[data-s="c"]').first()).toBeAttached();
  expect(errors).toEqual([]);
});

test('reduced motion: copy is plain text, never split into letters', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-bg', 'static');
  await expect(page.locator('.dc')).toHaveCount(0);
  await ctx.close();
});

test('3D: the copy settles flat once its chapter has arrived', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-bg', 'webgl');
  const copy = page.locator('#how .ch-copy');
  // Not reached yet: turned away in depth.
  expect(await copy.evaluate((e) => getComputedStyle(e).transform)).toMatch(/^matrix3d/);
  await scrollToChapter(page, 'how', 0.6);
  await expect.poll(() => copy.evaluate((e) => {
    const m = new DOMMatrix(getComputedStyle(e).transform);
    return Math.abs(m.m13) + Math.abs(m.m23) + Math.abs(m.m43); // depth terms
  })).toBeLessThan(0.01);
});
