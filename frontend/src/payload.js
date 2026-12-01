// Plaintext envelope that gets encrypted as a whole.
//
// File name and MIME type live INSIDE the encrypted payload, so the server
// never learns them. Layout (all inside the ciphertext):
//
//   byte 0      format version (1)
//   bytes 1-4   header length N, uint32 big-endian
//   bytes 5..   N bytes of UTF-8 JSON header: {"type":"text"} or
//               {"type":"file","name":"...","mime":"..."}
//   rest        body: UTF-8 text, or raw file bytes

import { bytesToText, textToBytes } from './crypto.js';

const VERSION = 1;
const PREFIX_BYTES = 5;
const MAX_HEADER_BYTES = 4096;
const MAX_NAME_CHARS = 255;
const DEFAULT_MIME = 'application/octet-stream';

// Bidi controls (ALM, LRM/RLM, LRE..RLO, LRI..PDI), zero-width and other
// invisible format characters, and BOM.
const INVISIBLE_RE =
  /[­؜ᅟᅠ឴឵᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ￹-￻]/g;

function build(header, body) {
  const headerBytes = textToBytes(JSON.stringify(header));
  if (headerBytes.length > MAX_HEADER_BYTES) throw new Error('Payload header is too large');
  const out = new Uint8Array(PREFIX_BYTES + headerBytes.length + body.length);
  out[0] = VERSION;
  new DataView(out.buffer).setUint32(1, headerBytes.length, false);
  out.set(headerBytes, PREFIX_BYTES);
  out.set(body, PREFIX_BYTES + headerBytes.length);
  return out;
}

/** Wrap text for encryption. */
export function encodeTextPayload(text) {
  return build({ type: 'text' }, textToBytes(text));
}

/** Wrap file bytes plus name and MIME type for encryption. */
export function encodeFilePayload(bytes, { name, mime }) {
  const body = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return build(
    { type: 'file', name: sanitizeFilename(name), mime: sanitizeMime(mime) },
    body,
  );
}

/**
 * Parse a decrypted payload.
 * @returns {{type: 'text', text: string} | {type: 'file', name: string, mime: string, bytes: Uint8Array}}
 */
export function decodePayload(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < PREFIX_BYTES) throw new Error('Unrecognized paste format');
  if (data[0] !== VERSION) throw new Error('Unsupported paste format version');
  const headerLen = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, false);
  if (headerLen > MAX_HEADER_BYTES || PREFIX_BYTES + headerLen > data.length) {
    throw new Error('Unrecognized paste format');
  }

  let header;
  try {
    header = JSON.parse(bytesToText(data.subarray(PREFIX_BYTES, PREFIX_BYTES + headerLen)));
  } catch {
    throw new Error('Unrecognized paste format');
  }
  const body = data.subarray(PREFIX_BYTES + headerLen);

  if (header?.type === 'text') {
    let text;
    try {
      text = bytesToText(body);
    } catch {
      throw new Error('Paste text is not valid UTF-8');
    }
    return { type: 'text', text };
  }
  if (header?.type === 'file') {
    return {
      type: 'file',
      name: sanitizeFilename(header.name),
      mime: sanitizeMime(header.mime),
      bytes: body,
    };
  }
  throw new Error('Unrecognized paste format');
}

/**
 * Make a file name safe to offer as a download: no path parts, control
 * characters, or reserved characters, and never empty or absurdly long.
 */
export function sanitizeFilename(name) {
  let s = typeof name === 'string' ? name : '';
  s = s.normalize('NFC');
  // Remove bidi controls and invisible characters. A right-to-left override can
  // make "invoice‮fdp.exe" display as "invoiceexe.pdf", hiding the real
  // extension. Removed (not replaced) so the visible name stays readable.
  s = s.replace(INVISIBLE_RE, '');
  s = s.split(/[\\/]/).pop();                       // drop any path
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_'); // control + Windows-reserved chars
  s = s.replace(/^[.\s]+|[.\s]+$/g, '');           // no leading/trailing dots or spaces
  if (s.length > MAX_NAME_CHARS) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 16 ? s.slice(dot) : '';
    s = s.slice(0, MAX_NAME_CHARS - ext.length) + ext;
  }
  return s || 'download';
}

/** Accept only a plain type/subtype token; anything else becomes octet-stream. */
export function sanitizeMime(mime) {
  return typeof mime === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(mime) && mime.length <= 127
    ? mime.toLowerCase()
    : DEFAULT_MIME;
}
