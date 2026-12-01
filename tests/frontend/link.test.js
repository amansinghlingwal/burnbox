import { describe, it, expect } from 'vitest';
import { parsePastePath, buildFragment, parseFragment } from '../../frontend/src/link.js';
import {
  generateKey,
  encrypt,
  decrypt,
  wrapContentKey,
  unwrapContentKey,
  base64urlEncode,
  textToBytes,
  bytesToText,
} from '../../frontend/src/crypto.js';

const ID = 'AbCdEfGhIjKlMnOpQrStUv'; // 22 chars

describe('parsePastePath', () => {
  it('extracts a valid id', () => {
    expect(parsePastePath(`/p/${ID}`)).toBe(ID);
    expect(parsePastePath(`/p/${ID}/`)).toBe(ID);
    expect(parsePastePath('/p/abc-_ABC123abc-_ABC123')).toBe('abc-_ABC123abc-_ABC123');
  });

  it.each(['/', '/p/', '/p/short', `/p/${ID}x`, `/x/${ID}`, `/p/${ID}/extra`, `/p/${ID.slice(0, 21)}!`])(
    'rejects %s',
    (path) => {
      expect(parsePastePath(path)).toBeNull();
    },
  );
});

describe('fragment format', () => {
  it('round-trips a plain content key', async () => {
    const key = await generateKey();
    const frag = buildFragment({ key });
    expect(frag).toBe(key);
    expect(parseFragment('#' + frag)).toEqual({ kind: 'key', key });
  });

  it('round-trips a password-wrapped key', async () => {
    const key = await generateKey();
    const { wrappedKey, iv } = await wrapContentKey(key, 'pw');
    const frag = buildFragment({ wrappedKey, wrapIv: iv });
    const parsed = parseFragment('#' + frag);
    expect(parsed.kind).toBe('wrapped');
    expect(parsed.wrappedKey).toEqual(wrappedKey);
    expect(parsed.wrapIv).toEqual(iv);
  }, 30_000);

  it.each([
    ['', 'empty'],
    ['#', 'just a hash'],
    ['#abc', 'too short'],
    ['#' + 'A'.repeat(43) + '!', 'bad characters'],
    ['#' + base64urlEncode(new Uint8Array(16)), '128-bit key'],
    ['#a.b.c', 'too many parts'],
    ['#' + base64urlEncode(new Uint8Array(48)) + '.' + base64urlEncode(new Uint8Array(8)), 'short wrap IV'],
    ['#' + base64urlEncode(new Uint8Array(32)) + '.' + base64urlEncode(new Uint8Array(12)), 'unwrapped key with IV'],
  ])('rejects %j (%s)', (hash) => {
    expect(parseFragment(hash)).toBeNull();
  });
});

describe('full share flow (what the create page will do + what the view page does)', () => {
  it('no password: key in fragment decrypts the content', async () => {
    const key = await generateKey();
    const { ciphertext, iv } = await encrypt(textToBytes('hi'), key);
    const parsed = parseFragment('#' + buildFragment({ key }));
    expect(bytesToText(await decrypt(ciphertext, iv, parsed.key))).toBe('hi');
  });

  it('password: fragment + salt + password recover the content key', async () => {
    const key = await generateKey();
    const { ciphertext, iv } = await encrypt(textToBytes('hi'), key);
    const { wrappedKey, iv: wrapIv, salt } = await wrapContentKey(key, 'hunter2');
    // The server stores ciphertext, iv and salt; the link carries the wrapped key.
    const parsed = parseFragment('#' + buildFragment({ wrappedKey, wrapIv }));
    const recovered = await unwrapContentKey(parsed.wrappedKey, parsed.wrapIv, salt, 'hunter2');
    expect(bytesToText(await decrypt(ciphertext, iv, recovered))).toBe('hi');
    await expect(unwrapContentKey(parsed.wrappedKey, parsed.wrapIv, salt, 'nope')).rejects.toThrow();
  }, 30_000);
});
