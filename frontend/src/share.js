// Seal content for upload: encrypt it in the browser and split the result into
// what goes to the server (ciphertext, IV, salt) and what goes in the link
// fragment (the key). Used by the create page and the end-to-end tests.

import { base64urlEncode, encrypt, generateKey, wrapContentKey } from './crypto.js';
import { buildFragment } from './link.js';

// The server accepts request bodies up to 10 MiB. Ciphertext is base64-encoded
// (4/3 larger) inside JSON, so cap the content at 7 MiB to stay safely under.
export const MAX_CONTENT_BYTES = 7 * 1024 * 1024;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_VIEWS = 100;

export const EXPIRY_OPTIONS = [
  { seconds: 600, label: '10 minutes' },
  { seconds: 3600, label: '1 hour' },
  { seconds: 86400, label: '1 day' },
];
export const DEFAULT_EXPIRY = 3600;

/**
 * Check user-chosen options. Returns an error message, or null if valid.
 * Messages never include the content or password.
 */
export function validateOptions({ contentBytes, password, expiresIn, maxViews }) {
  if (contentBytes === 0) return 'Add some text or choose a file first.';
  if (contentBytes > MAX_CONTENT_BYTES) {
    return `That is too large. The maximum is ${MAX_CONTENT_BYTES / (1024 * 1024)} MB.`;
  }
  if (!EXPIRY_OPTIONS.some((o) => o.seconds === expiresIn)) return 'Choose an expiry time.';
  if (!Number.isInteger(maxViews) || maxViews < 1 || maxViews > MAX_VIEWS) {
    return `Views must be a whole number from 1 to ${MAX_VIEWS}.`;
  }
  if (password && password.length < MIN_PASSWORD_LENGTH) {
    return `Use a password of at least ${MIN_PASSWORD_LENGTH} characters, or leave it empty.`;
  }
  return null;
}

/**
 * Encrypt an encoded payload (see payload.js) for upload.
 * @param {Uint8Array} payload plaintext envelope; zeroed after encryption
 * @returns {Promise<{body: object, fragment: string}>}
 *   `body` is the JSON to POST to /api/pastes (no key, no plaintext);
 *   `fragment` goes after '#' in the link and must never be sent to the server.
 */
export async function sealPaste(payload, { password = '', expiresIn = DEFAULT_EXPIRY, maxViews = 1 } = {}) {
  const key = await generateKey();
  let sealed;
  try {
    sealed = await encrypt(payload, key);
  } finally {
    payload.fill(0); // plaintext is no longer needed
  }

  const body = {
    ciphertext: base64urlEncode(sealed.ciphertext),
    iv: base64urlEncode(sealed.iv),
    has_password: Boolean(password),
    expires_in_seconds: expiresIn,
    max_views: maxViews,
  };
  if (!password) return { body, fragment: buildFragment({ key }) };

  const wrapped = await wrapContentKey(key, password);
  body.salt = base64urlEncode(wrapped.salt);
  return { body, fragment: buildFragment({ wrappedKey: wrapped.wrappedKey, wrapIv: wrapped.iv }) };
}

/** Full share link for a paste id and fragment. */
export function shareLink(origin, id, fragment) {
  return `${origin}/p/${id}#${fragment}`;
}
