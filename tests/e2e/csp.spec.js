import { test, expect } from '@playwright/test';

// Runs against the production build (vite preview) with the deployment headers.
// Each probe tries something the CSP must refuse and records the violation.

const PAGES = ['/', '/new', '/dashboard', '/threat-model', '/p/AAAAAAAAAAAAAAAAAAAAAA'];

for (const path of PAGES) {
  test(`CSP blocks inline code and external origins on ${path}`, async ({ page }) => {
    const res = await page.goto(path);
    const csp = res.headers()['content-security-policy'];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|https?:|\*/);

    const result = await page.evaluate(async () => {
      const violations = [];
      document.addEventListener('securitypolicyviolation', (e) => violations.push(e.effectiveDirective));
      const settle = () => new Promise((r) => setTimeout(r, 300));

      // 1. Inline script element.
      const s = document.createElement('script');
      s.textContent = 'window.__inlineRan = true';
      document.body.append(s);

      // 2. Inline event handler attribute.
      const img = document.createElement('img');
      img.setAttribute('src', '/does-not-exist.png');
      img.setAttribute('onerror', 'window.__handlerRan = true');
      document.body.append(img);

      // 3. String evaluation (eval-family). Not `eval` itself: DevTools-driven
      //    evaluation (page.evaluate) is exempt from unsafe-eval checks, but a
      //    string timer runs later in the page's own context and must be refused.
      setTimeout('window.__stringTimerRan = true', 0);

      // 4. External script, image, fetch and font.
      const ext = document.createElement('script');
      ext.src = 'https://cdn.example.invalid/x.js';
      document.body.append(ext);
      const extImg = new Image();
      extImg.src = 'https://images.example.invalid/pixel.gif';
      let fetchBlocked = false;
      try {
        await fetch('https://api.example.invalid/collect', { method: 'POST', body: 'x' });
      } catch {
        fetchBlocked = true;
      }
      let fontBlocked = false;
      try {
        await new FontFace('Ext', 'url(https://fonts.example.invalid/x.woff2)').load();
      } catch {
        fontBlocked = true;
      }

      // 5. Inline <style> element and style attribute.
      const st = document.createElement('style');
      st.textContent = 'body { outline: 9px solid red !important }';
      document.head.append(st);
      const div = document.createElement('div');
      div.setAttribute('style', 'outline: 9px solid red');
      document.body.append(div);

      await settle();
      return {
        inlineRan: window.__inlineRan === true,
        handlerRan: window.__handlerRan === true,
        stringTimerRan: window.__stringTimerRan === true,
        fetchBlocked,
        fontBlocked,
        bodyOutline: getComputedStyle(document.body).outlineWidth,
        divOutline: getComputedStyle(div).outlineWidth,
        directives: [...new Set(violations)].sort(),
      };
    });

    expect(result.inlineRan).toBe(false);
    expect(result.handlerRan).toBe(false);
    expect(result.stringTimerRan).toBe(false);
    expect(result.fetchBlocked).toBe(true);
    expect(result.fontBlocked).toBe(true);
    expect(result.bodyOutline).not.toBe('9px');
    expect(result.divOutline).not.toBe('9px');
    expect(result.directives).toEqual(
      expect.arrayContaining([
        'connect-src',
        'font-src',
        'img-src',
        'script-src-attr',
        'script-src-elem',
        'style-src-attr',
        'style-src-elem',
      ]),
    );
  });
}

test('the app itself causes no CSP violations', async ({ page }) => {
  const violations = [];
  page.on('console', (m) => /Content Security Policy/.test(m.text()) && violations.push(m.text()));
  for (const path of [...PAGES.slice(0, -1), '/p/AAAAAAAAAAAAAAAAAAAAAA#x']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }
  expect(violations).toEqual([]);
});
