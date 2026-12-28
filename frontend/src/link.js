// Share-link format.
//
//   /p/<id>#<fragment>
//
// The fragment is never sent to the server by the browser. It holds:
//   - no password:   <content key>                      (32 bytes, base64url)
//   - with password: <wrapped key>.<wrap IV>            (48 + 12 bytes, base64url)
//
// With a password, the random content key is encrypted ("wrapped") with a key
// derived from the password and the salt stored on the server. Opening the
// paste then needs both the full link and the password, and the server alone
// holds neither.

import { base64urlDecode, base64urlEncode } from './crypto.js';

const ID_RE = /^\/p\/([A-Za-z0-9_-]{22})\/?$/;
const BARE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const KEY_BYTES = 32;
const WRAPPED_KEY_BYTES = 48; // 32-byte key + 16-byte GCM tag
const IV_BYTES = 12;

/** Return the paste id from a /p/<id> path, or null. */
export function parsePastePath(pathname) {
  const m = ID_RE.exec(pathname);
  return m ? m[1] : null;
}

/**
 * The paste id in something a person pasted: a link of this site, with or
 * without its key, or the bare id. The key is dropped here.
 * @returns {{id: string} | {problem: 'other-site' | 'not-a-link'}}
 */
export function pasteIdFromLink(text, host) {
  const link = text.replace(/\s/g, '').split(/[?#]/)[0];
  if (BARE_ID_RE.test(link)) return { id: link };
  const m = /^(?:https?:\/\/)?([^/]*)(\/.*)$/i.exec(link);
  const id = m && parsePastePath(m[2]);
  if (!id) return { problem: 'not-a-link' };
  return !m[1] || m[1].toLowerCase() === host.toLowerCase() ? { id } : { problem: 'other-site' };
}

export function buildFragment({ key, wrappedKey, wrapIv }) {
  if (key !== undefined) return key;
  return `${base64urlEncode(wrappedKey)}.${base64urlEncode(wrapIv)}`;
}

function decodeExact(part, bytes) {
  if (!B64URL_RE.test(part)) return null;
  try {
    const out = base64urlDecode(part);
    return out.length === bytes ? out : null;
  } catch {
    return null;
  }
}

/**
 * Parse a location.hash value (with or without the leading '#').
 * @returns {{kind: 'key', key: string} | {kind: 'wrapped', wrappedKey: Uint8Array, wrapIv: Uint8Array} | null}
 *   null when the fragment is missing or malformed.
 */
export function parseFragment(hash) {
  const frag = (hash || '').replace(/^#/, '');
  if (!frag) return null;
  const parts = frag.split('.');
  if (parts.length === 1) {
    return decodeExact(parts[0], KEY_BYTES) ? { kind: 'key', key: parts[0] } : null;
  }
  if (parts.length === 2) {
    const wrappedKey = decodeExact(parts[0], WRAPPED_KEY_BYTES);
    const wrapIv = decodeExact(parts[1], IV_BYTES);
    return wrappedKey && wrapIv ? { kind: 'wrapped', wrappedKey, wrapIv } : null;
  }
  return null;
}
