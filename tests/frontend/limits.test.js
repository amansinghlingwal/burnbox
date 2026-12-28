import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, it, expect } from 'vitest';
import { siteSettings } from '../../frontend/site-settings.js';
import { LIMITS, LIMIT_TEXTS, limitsFrom, limitTexts } from '../../frontend/src/limits.js';
import { base64urlDecode } from '../../frontend/src/crypto.js';
import { encodeFilePayload } from '../../frontend/src/payload.js';
import { sealPaste } from '../../frontend/src/share.js';

const MB = 1024 * 1024;
const PUBLIC = parseEnv(readFileSync(new URL('../../deploy/public-site.settings', import.meta.url), 'utf8'));
const labels = (limits) => limits.expiryOptions.map((o) => o.label);

describe('what the page says about its limits', () => {
  it('without settings: the defaults', () => {
    const limits = limitsFrom(siteSettings({}));
    expect(limits).toMatchObject({
      maxContentBytes: 7 * MB, maxViews: 100, defaultExpiry: 3600, reports: false, demo: false,
    });
    expect(limitTexts(limits)).toEqual({
      size: '7 MB', views: '1 to 100', expiry: '10 minutes to 1 day', longest: 'a day',
    });
  });

  it('this build has no settings', () => {
    expect(LIMITS).toEqual(limitsFrom({}));
    expect(LIMIT_TEXTS).toEqual(limitTexts(LIMITS));
  });

  it('on the public site', () => {
    const limits = limitsFrom(siteSettings(PUBLIC));
    expect(limits).toMatchObject({
      maxContentBytes: 2 * MB, maxViews: 5, defaultExpiry: 3600, reports: true, demo: true,
    });
    expect(labels(limits)).toEqual(['10 minutes', '1 hour']);
    expect(limitTexts(limits)).toEqual({
      size: '2 MB', views: '1 to 5', expiry: '10 minutes or 1 hour', longest: 'an hour',
    });
  });

  it('a limit between two lifetimes keeps the shorter ones', () => {
    const limits = limitsFrom({ maxExpirySeconds: 3599, maxViews: 1, maxContentBytes: 1.5 * MB });
    expect(labels(limits)).toEqual(['10 minutes']);
    expect(limits.defaultExpiry).toBe(600);
    expect(limitTexts(limits)).toEqual({ size: '1.5 MB', views: '1', expiry: '10 minutes', longest: '10 minutes' });
  });

  it.each([[500 * 1024, '500 KB'], [1000, '1000 bytes'], [2 * MB - 1, '1.9 MB']])(
    'a size of %i bytes reads "%s", never more than allowed', (maxContentBytes, size) => {
      expect(limitTexts(limitsFrom({ maxContentBytes })).size).toBe(size);
    });
});

describe('settings the server would refuse stop the build', () => {
  it.each([
    ['BURNBOX_MAX_CONTENT_BYTES', '0'],
    ['BURNBOX_MAX_CONTENT_BYTES', String(7 * MB + 1)],
    ['BURNBOX_MAX_EXPIRY_SECONDS', '599'],
    ['BURNBOX_MAX_EXPIRY_SECONDS', '86401'],
    ['BURNBOX_MAX_VIEWS', '101'],
    ['BURNBOX_MAX_VIEWS', '5x'],
    ['BURNBOX_MAX_VIEWS', '1.5'],
    ['BURNBOX_REPORTS', 'yes'],
    ['BURNBOX_DEMO', 'true'],
  ])('%s=%s', (name, value) => {
    expect(() => siteSettings({ [name]: value })).toThrow(name);
  });

  it('an empty value counts as not set', () => {
    expect(limitsFrom(siteSettings({ BURNBOX_MAX_VIEWS: ' ', BURNBOX_REPORTS: '' }))).toEqual(limitsFrom({}));
  });
});

describe('page and server agree on sizes', () => {
  const ENVELOPE_BYTES = 4117; // backend ENVELOPE_BYTES

  it('the longest name and type stay within what the server adds to the limit', async () => {
    const content = new Uint8Array(1000);
    const payload = encodeFilePayload(content, { name: '\u{1F512}'.repeat(300), mime: `application/${'x'.repeat(200)}` });
    const { body } = await sealPaste(payload);
    expect(base64urlDecode(body.ciphertext).length - content.length).toBeLessThanOrEqual(ENVELOPE_BYTES);
  });

  it('ten full-size files fit in the hourly allowance of the public site', () => {
    const file = Number(PUBLIC.BURNBOX_MAX_CONTENT_BYTES) + ENVELOPE_BYTES;
    expect(10 * file).toBeLessThanOrEqual(Number(PUBLIC.BURNBOX_CLIENT_UPLOAD_BYTES_PER_HOUR));
  });
});
