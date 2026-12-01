import { describe, it, expect } from 'vitest';
import {
  sealPaste,
  shareLink,
  validateOptions,
  MAX_CONTENT_BYTES,
  MIN_PASSWORD_LENGTH,
  EXPIRY_OPTIONS,
  DEFAULT_EXPIRY,
} from '../../frontend/src/share.js';
import { encodeTextPayload, encodeFilePayload, decodePayload } from '../../frontend/src/payload.js';
import { parseFragment, parsePastePath } from '../../frontend/src/link.js';
import { decrypt, unwrapContentKey, base64urlDecode } from '../../frontend/src/crypto.js';

const SERVER_MAX_BODY = 10 * 1024 * 1024; // backend MAX_BODY_BYTES

describe('sealPaste', () => {
  it('produces an upload body without key or plaintext, and a fragment that decrypts it', async () => {
    const secret = 'top secret text ✓';
    const { body, fragment } = await sealPaste(encodeTextPayload(secret), { expiresIn: 600, maxViews: 3 });

    expect(Object.keys(body).sort()).toEqual(['ciphertext', 'expires_in_seconds', 'has_password', 'iv', 'max_views']);
    expect(body).toMatchObject({ has_password: false, expires_in_seconds: 600, max_views: 3 });
    const json = JSON.stringify(body);
    expect(json).not.toContain('top secret');
    expect(json).not.toContain(fragment);

    const parsed = parseFragment('#' + fragment);
    expect(parsed.kind).toBe('key');
    const plain = await decrypt(base64urlDecode(body.ciphertext), base64urlDecode(body.iv), parsed.key);
    expect(decodePayload(plain)).toEqual({ type: 'text', text: secret });
  });

  it('with a password, the link holds only the wrapped key and the server gets the salt', async () => {
    const { body, fragment } = await sealPaste(encodeTextPayload('pw secret'), { password: 'correct horse' });
    expect(body.has_password).toBe(true);
    expect(base64urlDecode(body.salt)).toHaveLength(16);
    expect(JSON.stringify(body)).not.toContain('correct horse');

    const parsed = parseFragment('#' + fragment);
    expect(parsed.kind).toBe('wrapped');
    const key = await unwrapContentKey(parsed.wrappedKey, parsed.wrapIv, base64urlDecode(body.salt), 'correct horse');
    const plain = await decrypt(base64urlDecode(body.ciphertext), base64urlDecode(body.iv), key);
    expect(decodePayload(plain).text).toBe('pw secret');
    await expect(
      unwrapContentKey(parsed.wrappedKey, parsed.wrapIv, base64urlDecode(body.salt), 'wrong horse'),
    ).rejects.toThrow();
  }, 30_000);

  it('keeps the file name inside the ciphertext', async () => {
    const payload = encodeFilePayload(new Uint8Array([1, 2, 3]), { name: 'payroll-2026.xlsx', mime: 'application/vnd.ms-excel' });
    const { body } = await sealPaste(payload);
    expect(JSON.stringify(body)).not.toContain('payroll');
  });

  it('zeroes the plaintext payload after encrypting', async () => {
    const payload = encodeTextPayload('wipe me');
    await sealPaste(payload);
    expect(payload.every((b) => b === 0)).toBe(true);
  });

  it('uses a new key and IV every time', async () => {
    const a = await sealPaste(encodeTextPayload('same'));
    const b = await sealPaste(encodeTextPayload('same'));
    expect(a.fragment).not.toBe(b.fragment);
    expect(a.body.iv).not.toBe(b.body.iv);
    expect(a.body.ciphertext).not.toBe(b.body.ciphertext);
  });

  it('defaults to one view and the default expiry', async () => {
    const { body } = await sealPaste(encodeTextPayload('x'));
    expect(body.max_views).toBe(1);
    expect(body.expires_in_seconds).toBe(DEFAULT_EXPIRY);
  });

  it('the largest allowed file still fits in the server body limit', async () => {
    const payload = encodeFilePayload(new Uint8Array(MAX_CONTENT_BYTES), {
      name: 'x'.repeat(255),
      mime: 'application/octet-stream',
    });
    const { body } = await sealPaste(payload, { password: 'long enough password', maxViews: 100, expiresIn: 86400 });
    expect(new TextEncoder().encode(JSON.stringify(body)).length).toBeLessThan(SERVER_MAX_BODY);
  }, 60_000);
});

describe('validateOptions', () => {
  const ok = { contentBytes: 10, password: '', expiresIn: DEFAULT_EXPIRY, maxViews: 1 };

  it('accepts valid options', () => {
    expect(validateOptions(ok)).toBeNull();
    expect(validateOptions({ ...ok, password: 'x'.repeat(MIN_PASSWORD_LENGTH), maxViews: 100 })).toBeNull();
    expect(validateOptions({ ...ok, contentBytes: MAX_CONTENT_BYTES })).toBeNull();
  });

  it.each([
    [{ contentBytes: 0 }, /Add some text/],
    [{ contentBytes: MAX_CONTENT_BYTES + 1 }, /too large/],
    [{ expiresIn: 5 }, /expiry/],
    [{ expiresIn: 86401 }, /expiry/],
    [{ maxViews: 0 }, /1 to 100/],
    [{ maxViews: 101 }, /1 to 100/],
    [{ maxViews: 1.5 }, /1 to 100/],
    [{ maxViews: NaN }, /1 to 100/],
    [{ password: 'short' }, /at least 8/],
  ])('rejects %j', (override, message) => {
    expect(validateOptions({ ...ok, ...override })).toMatch(message);
  });

  it('never includes the password in its message', () => {
    expect(validateOptions({ ...ok, password: 'abc123' })).not.toContain('abc123');
  });

  it('only offers expiry times the server accepts (1 s to 24 h)', () => {
    for (const o of EXPIRY_OPTIONS) {
      expect(o.seconds).toBeGreaterThanOrEqual(1);
      expect(o.seconds).toBeLessThanOrEqual(86400);
    }
  });
});

describe('shareLink', () => {
  it('builds a /p/<id>#<fragment> link the view page understands', () => {
    const link = shareLink('https://burnbox.example', 'AbCdEfGhIjKlMnOpQrStUv', 'frag');
    expect(link).toBe('https://burnbox.example/p/AbCdEfGhIjKlMnOpQrStUv#frag');
    const url = new URL(link);
    expect(parsePastePath(url.pathname)).toBe('AbCdEfGhIjKlMnOpQrStUv');
    expect(url.hash).toBe('#frag');
    expect(url.search).toBe(''); // key never in a query string
  });
});
