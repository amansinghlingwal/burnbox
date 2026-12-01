import { describe, it, expect } from 'vitest';
import {
  generateKey,
  encrypt,
  decrypt,
  deriveKeyFromPassword,
  wrapContentKey,
  unwrapContentKey,
  base64urlEncode,
  base64urlDecode,
  textToBytes,
  bytesToText,
} from '../../frontend/src/crypto.js';

// PBKDF2 at 600k iterations is deliberately slow.
const SLOW = 30_000;

const salt = (fill) => new Uint8Array(16).fill(fill);

describe('base64url helpers', () => {
  it('round-trips arbitrary bytes, including all byte values', () => {
    const bytes = new Uint8Array(256).map((_, i) => i);
    const encoded = base64urlEncode(bytes);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/); // no +, /, or = padding
    expect(base64urlDecode(encoded)).toEqual(bytes);
  });

  it('round-trips every length remainder', () => {
    for (let n = 0; n < 8; n++) {
      const bytes = crypto.getRandomValues(new Uint8Array(n));
      expect(base64urlDecode(base64urlEncode(bytes))).toEqual(bytes);
    }
  });

  it('rejects invalid input without echoing it', () => {
    const bad = 'secret+value/with=bad*chars';
    expect(() => base64urlDecode(bad)).toThrow('Invalid base64url string');
    try {
      base64urlDecode(bad);
    } catch (e) {
      expect(e.message).not.toContain(bad);
    }
  });
});

describe('generateKey', () => {
  it('returns a base64url-encoded 256-bit key', async () => {
    const key = await generateKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(base64urlDecode(key)).toHaveLength(32);
  });

  it('returns a different key each time', async () => {
    expect(await generateKey()).not.toBe(await generateKey());
  });
});

describe('encrypt / decrypt', () => {
  it('round-trips text', async () => {
    const key = await generateKey();
    const message = 'hello burnbox — ünïcødé 🔥';
    const { ciphertext, iv } = await encrypt(textToBytes(message), key);
    expect(iv).toHaveLength(12);
    expect(ciphertext.length).toBe(textToBytes(message).length + 16); // + GCM tag
    expect(bytesToText(await decrypt(ciphertext, iv, key))).toBe(message);
  });

  it('round-trips binary file data (ArrayBuffer input)', async () => {
    const key = await generateKey();
    // getRandomValues caps at 64 KiB per call, so fill a larger buffer with a pattern.
    const data = new Uint8Array(100_000).map((_, i) => (i * 31 + 7) & 0xff);
    const { ciphertext, iv } = await encrypt(data.buffer, key);
    expect(await decrypt(ciphertext, iv, key)).toEqual(data);
  });

  it('round-trips empty plaintext', async () => {
    const key = await generateKey();
    const { ciphertext, iv } = await encrypt(new Uint8Array(0), key);
    expect(await decrypt(ciphertext, iv, key)).toEqual(new Uint8Array(0));
  });

  it('fails when the ciphertext body is tampered with', async () => {
    const key = await generateKey();
    const { ciphertext, iv } = await encrypt(textToBytes('top secret'), key);
    const tampered = ciphertext.slice();
    tampered[0] ^= 0x01;
    await expect(decrypt(tampered, iv, key)).rejects.toThrow(/Decryption failed/);
  });

  it('fails when the auth tag is tampered with', async () => {
    const key = await generateKey();
    const { ciphertext, iv } = await encrypt(textToBytes('top secret'), key);
    const tampered = ciphertext.slice();
    tampered[tampered.length - 1] ^= 0x80;
    await expect(decrypt(tampered, iv, key)).rejects.toThrow(/Decryption failed/);
  });

  it('fails when the IV is tampered with', async () => {
    const key = await generateKey();
    const { ciphertext, iv } = await encrypt(textToBytes('top secret'), key);
    const badIv = iv.slice();
    badIv[0] ^= 0x01;
    await expect(decrypt(ciphertext, badIv, key)).rejects.toThrow(/Decryption failed/);
  });

  it('fails with the wrong key', async () => {
    const key = await generateKey();
    const wrongKey = await generateKey();
    const { ciphertext, iv } = await encrypt(textToBytes('top secret'), key);
    await expect(decrypt(ciphertext, iv, wrongKey)).rejects.toThrow(/Decryption failed/);
  });

  it('generates a unique IV for each of 1,000 encryptions with the same key', async () => {
    const key = await generateKey();
    const plaintext = textToBytes('same message every time');
    const ivs = new Set();
    for (let i = 0; i < 1000; i++) {
      const { iv } = await encrypt(plaintext, key);
      expect(iv).toHaveLength(12);
      ivs.add(base64urlEncode(iv));
    }
    expect(ivs.size).toBe(1000);
  });

  it('never puts key material or plaintext in error messages', async () => {
    const key = await generateKey();
    const wrongKey = await generateKey();
    const secret = 'my-very-secret-plaintext';
    const { ciphertext, iv } = await encrypt(textToBytes(secret), key);
    const err = await decrypt(ciphertext, iv, wrongKey).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    for (const s of [key, wrongKey, secret, base64urlEncode(iv), base64urlEncode(ciphertext)]) {
      expect(err.message).not.toContain(s);
      expect(String(err.stack)).not.toContain(s);
    }
  });

  it('rejects malformed keys and IVs with clear errors', async () => {
    const key = await generateKey();
    const shortKey = base64urlEncode(new Uint8Array(16));
    await expect(encrypt(textToBytes('x'), shortKey)).rejects.toThrow('expected a 256-bit key');
    await expect(encrypt(textToBytes('x'), 'not*base64')).rejects.toThrow('not valid base64url');
    const { ciphertext } = await encrypt(textToBytes('x'), key);
    await expect(decrypt(ciphertext, new Uint8Array(8), key)).rejects.toThrow('Invalid IV');
  });
});

describe('deriveKeyFromPassword (PBKDF2-SHA-256, 600k iterations)', () => {
  it(
    'is deterministic for the same password and salt',
    async () => {
      const k1 = await deriveKeyFromPassword('correct horse battery staple', salt(7));
      const k2 = await deriveKeyFromPassword('correct horse battery staple', salt(7));
      // Derived keys are non-extractable, so prove equality functionally.
      const { ciphertext, iv } = await encrypt(textToBytes('payload'), k1);
      expect(bytesToText(await decrypt(ciphertext, iv, k2))).toBe('payload');
    },
    SLOW,
  );

  it(
    'produces a different key for a different salt or password',
    async () => {
      const base = await deriveKeyFromPassword('pw-one', salt(1));
      const otherSalt = await deriveKeyFromPassword('pw-one', salt(2));
      const otherPw = await deriveKeyFromPassword('pw-two', salt(1));
      const { ciphertext, iv } = await encrypt(textToBytes('payload'), base);
      await expect(decrypt(ciphertext, iv, otherSalt)).rejects.toThrow(/Decryption failed/);
      await expect(decrypt(ciphertext, iv, otherPw)).rejects.toThrow(/Decryption failed/);
    },
    SLOW,
  );

  it('returns a non-extractable AES-GCM key', async () => {
    const k = await deriveKeyFromPassword('pw', salt(3));
    expect(k.algorithm.name).toBe('AES-GCM');
    expect(k.algorithm.length).toBe(256);
    expect(k.extractable).toBe(false);
  }, SLOW);

  it('rejects empty passwords and short salts', async () => {
    await expect(deriveKeyFromPassword('', salt(1))).rejects.toThrow('non-empty');
    await expect(deriveKeyFromPassword('pw', new Uint8Array(8))).rejects.toThrow('at least 16');
  });
});

describe('password wrapping of the content key', () => {
  it(
    'wraps and unwraps the content key with the right password',
    async () => {
      const contentKey = await generateKey();
      const { wrappedKey, iv, salt: s } = await wrapContentKey(contentKey, 'hunter2!');
      expect(s).toHaveLength(16);
      expect(await unwrapContentKey(wrappedKey, iv, s, 'hunter2!')).toBe(contentKey);
    },
    SLOW,
  );

  it(
    'fails to unwrap with the wrong password, without leaking it',
    async () => {
      const contentKey = await generateKey();
      const { wrappedKey, iv, salt: s } = await wrapContentKey(contentKey, 'hunter2!');
      const err = await unwrapContentKey(wrappedKey, iv, s, 'wrong-pass').catch((e) => e);
      expect(err.message).toMatch(/Unlock failed/);
      expect(err.message).not.toContain('wrong-pass');
      expect(err.message).not.toContain(contentKey);
    },
    SLOW,
  );
});
