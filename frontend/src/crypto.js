// burnbox client-side crypto.
//
// Rules (see CLAUDE.md):
// - Web Crypto (crypto.subtle) only, no third-party crypto libraries.
// - AES-256-GCM with a fresh 96-bit random IV for every encryption.
// - Keys never leave the browser; error messages never contain key material
//   or user data.
//
// `globalThis.crypto` is `window.crypto` in the browser; using globalThis lets
// the same module run under Node's identical WebCrypto implementation in tests.

const webcrypto = globalThis.crypto;
if (!webcrypto || !webcrypto.subtle) {
  throw new Error('Web Crypto API (crypto.subtle) is not available in this context');
}
const subtle = webcrypto.subtle;

const AES_ALGO = 'AES-GCM';
const KEY_BYTES = 32; // 256-bit
const IV_BYTES = 12; // 96-bit
const MIN_SALT_BYTES = 16;
export const PBKDF2_ITERATIONS = 600_000;

// ---------------------------------------------------------------------------
// Byte / text / base64url helpers (pure and synchronous)
// ---------------------------------------------------------------------------

function toBytes(data, what) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  throw new TypeError(`${what} must be a Uint8Array, ArrayBuffer, or typed array`);
}

/** Encode bytes as unpadded base64url (RFC 4648 §5). */
export function base64urlEncode(data) {
  const bytes = toBytes(data, 'Data to encode');
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decode unpadded (or padded) base64url to bytes. Never echoes the input in errors. */
export function base64urlDecode(str) {
  if (typeof str !== 'string') throw new TypeError('base64url input must be a string');
  const trimmed = str.replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]*$/.test(trimmed) || trimmed.length % 4 === 1) {
    throw new Error('Invalid base64url string');
  }
  const b64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Encode text to UTF-8 bytes for encryption. */
export function textToBytes(text) {
  if (typeof text !== 'string') throw new TypeError('Text must be a string');
  return new TextEncoder().encode(text);
}

/** Decode decrypted UTF-8 bytes to text. Throws on invalid UTF-8. */
export function bytesToText(data) {
  return new TextDecoder('utf-8', { fatal: true }).decode(toBytes(data, 'Bytes'));
}

/** Read a File/Blob as bytes for encryption. */
export async function fileToBytes(file) {
  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new TypeError('Expected a File or Blob');
  }
  return new Uint8Array(await file.arrayBuffer());
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Generate a random 256-bit AES-GCM content key, returned as base64url. */
export async function generateKey() {
  const key = await subtle.generateKey({ name: AES_ALGO, length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const raw = await subtle.exportKey('raw', key);
  return base64urlEncode(raw);
}

/** Import a base64url content key as a non-extractable AES-GCM CryptoKey. */
async function importContentKey(keyB64) {
  const raw = base64urlDecodeKey(keyB64);
  return subtle.importKey('raw', raw, { name: AES_ALGO }, false, ['encrypt', 'decrypt']);
}

/** Accept either a base64url content key or an AES-GCM CryptoKey (e.g. from PBKDF2). */
async function resolveKey(key) {
  if (typeof key === 'string') return importContentKey(key);
  if (typeof CryptoKey !== 'undefined' && key instanceof CryptoKey) {
    if (key.algorithm?.name !== AES_ALGO) throw new Error('Invalid key: expected an AES-GCM key');
    return key;
  }
  throw new TypeError('Key must be a base64url string or an AES-GCM CryptoKey');
}

/**
 * Derive an AES-256-GCM key from a password with PBKDF2-SHA-256 (600,000 iterations).
 * The derived key is non-extractable. `salt` must be at least 16 random bytes.
 */
export async function deriveKeyFromPassword(password, salt) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password must be a non-empty string');
  }
  const saltBytes = toBytes(salt, 'Salt');
  if (saltBytes.length < MIN_SALT_BYTES) {
    throw new Error(`Salt must be at least ${MIN_SALT_BYTES} bytes`);
  }
  const baseKey = await subtle.importKey('raw', textToBytes(password), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: PBKDF2_ITERATIONS },
    baseKey,
    { name: AES_ALGO, length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

// ---------------------------------------------------------------------------
// Encrypt / decrypt
// ---------------------------------------------------------------------------

/**
 * Encrypt bytes with AES-256-GCM. A fresh random 12-byte IV is generated for
 * every call, so IVs are never reused.
 * @param plaintextBytes Uint8Array | ArrayBuffer (use textToBytes / fileToBytes)
 * @param key base64url content key, or an AES-GCM CryptoKey
 * @returns {Promise<{ciphertext: Uint8Array, iv: Uint8Array}>}
 */
export async function encrypt(plaintextBytes, key) {
  const plaintext = toBytes(plaintextBytes, 'Plaintext');
  const cryptoKey = await resolveKey(key);
  const iv = webcrypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await subtle.encrypt({ name: AES_ALGO, iv }, cryptoKey, plaintext);
  return { ciphertext: new Uint8Array(ciphertext), iv };
}

/**
 * Decrypt AES-256-GCM ciphertext. Throws if the key is wrong or the data
 * (ciphertext, tag, or IV) was tampered with.
 * @returns {Promise<Uint8Array>} plaintext bytes
 */
export async function decrypt(ciphertext, iv, key) {
  const ct = toBytes(ciphertext, 'Ciphertext');
  const ivBytes = toBytes(iv, 'IV');
  if (ivBytes.length !== IV_BYTES) throw new Error('Invalid IV: expected 12 bytes');
  const cryptoKey = await resolveKey(key);
  try {
    const plaintext = await subtle.decrypt({ name: AES_ALGO, iv: ivBytes }, cryptoKey, ct);
    return new Uint8Array(plaintext);
  } catch {
    // Deliberately generic: never include key, IV, or data in the message.
    throw new Error('Decryption failed: wrong key or data has been tampered with');
  }
}

// ---------------------------------------------------------------------------
// Password protection: wrap the random content key with a password-derived key
// ---------------------------------------------------------------------------

/**
 * Wrap (encrypt) a base64url content key with a password.
 * @returns {Promise<{wrappedKey: Uint8Array, iv: Uint8Array, salt: Uint8Array}>}
 */
export async function wrapContentKey(contentKeyB64, password) {
  const raw = base64urlDecodeKey(contentKeyB64);
  const salt = webcrypto.getRandomValues(new Uint8Array(MIN_SALT_BYTES));
  const kek = await deriveKeyFromPassword(password, salt);
  const { ciphertext, iv } = await encrypt(raw, kek);
  return { wrappedKey: ciphertext, iv, salt };
}

/** Unwrap a content key with a password. Throws on a wrong password or tampering. */
export async function unwrapContentKey(wrappedKey, iv, salt, password) {
  const kek = await deriveKeyFromPassword(password, salt);
  let raw;
  try {
    raw = await decrypt(wrappedKey, iv, kek);
  } catch {
    throw new Error('Unlock failed: wrong password or data has been tampered with');
  }
  if (raw.length !== KEY_BYTES) throw new Error('Unlock failed: unexpected key length');
  return base64urlEncode(raw);
}

function base64urlDecodeKey(keyB64) {
  let raw;
  try {
    raw = base64urlDecode(keyB64);
  } catch {
    throw new Error('Invalid key: not valid base64url');
  }
  if (raw.length !== KEY_BYTES) throw new Error('Invalid key: expected a 256-bit key');
  return raw;
}
