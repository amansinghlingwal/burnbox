import { describe, it, expect } from 'vitest';
import {
  encodeTextPayload,
  encodeFilePayload,
  decodePayload,
  sanitizeFilename,
  sanitizeMime,
} from '../../frontend/src/payload.js';
import { generateKey, encrypt, decrypt, textToBytes, bytesToText } from '../../frontend/src/crypto.js';

describe('payload envelope', () => {
  it('round-trips text', () => {
    const text = 'line 1\nline 2 — ünïcødé 🔥';
    expect(decodePayload(encodeTextPayload(text))).toEqual({ type: 'text', text });
  });

  it('round-trips empty text', () => {
    expect(decodePayload(encodeTextPayload(''))).toEqual({ type: 'text', text: '' });
  });

  it('round-trips a file with its name and MIME type', () => {
    const bytes = new Uint8Array(5000).map((_, i) => i & 0xff);
    const out = decodePayload(encodeFilePayload(bytes, { name: 'report.pdf', mime: 'application/pdf' }));
    expect(out.type).toBe('file');
    expect(out.name).toBe('report.pdf');
    expect(out.mime).toBe('application/pdf');
    expect(out.bytes).toEqual(bytes);
  });

  it('accepts an ArrayBuffer for file bytes', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(decodePayload(encodeFilePayload(bytes.buffer, { name: 'a', mime: 'x/y' })).bytes).toEqual(bytes);
  });

  it('keeps the file name and MIME type inside the ciphertext', async () => {
    const key = await generateKey();
    const payload = encodeFilePayload(textToBytes('hello'), {
      name: 'very-secret-name.txt',
      mime: 'text/plain',
    });
    const { ciphertext, iv } = await encrypt(payload, key);
    const asLatin1 = String.fromCharCode(...ciphertext);
    expect(asLatin1).not.toContain('very-secret-name');
    expect(asLatin1).not.toContain('text/plain');
    const out = decodePayload(await decrypt(ciphertext, iv, key));
    expect(out.name).toBe('very-secret-name.txt');
    expect(bytesToText(out.bytes)).toBe('hello');
  });

  it('rejects malformed payloads', () => {
    expect(() => decodePayload(new Uint8Array(0))).toThrow('Unrecognized paste format');
    expect(() => decodePayload(new Uint8Array([2, 0, 0, 0, 0]))).toThrow('version');
    // Header length larger than the data.
    expect(() => decodePayload(new Uint8Array([1, 0, 0, 0, 50, 123]))).toThrow('Unrecognized');
    // Header that is not JSON.
    const bad = new Uint8Array([1, 0, 0, 0, 3, 0x6e, 0x6f, 0x21]);
    expect(() => decodePayload(bad)).toThrow('Unrecognized');
    // Unknown type.
    const unknown = textToBytes('{"type":"video"}');
    const msg = new Uint8Array([1, 0, 0, 0, unknown.length, ...unknown]);
    expect(() => decodePayload(msg)).toThrow('Unrecognized');
  });

  it('rejects text that is not valid UTF-8', () => {
    const header = textToBytes('{"type":"text"}');
    const msg = new Uint8Array([1, 0, 0, 0, header.length, ...header, 0xff, 0xfe]);
    expect(() => decodePayload(msg)).toThrow('not valid UTF-8');
  });

  it('sanitizes file metadata from a malicious payload on decode', () => {
    const header = textToBytes(JSON.stringify({ type: 'file', name: '../../etc/passwd', mime: 'text/html; x=<script>' }));
    const msg = new Uint8Array([1, 0, 0, 0, header.length, ...header, 1]);
    const out = decodePayload(msg);
    expect(out.name).toBe('passwd');
    expect(out.mime).toBe('application/octet-stream');
  });
});

describe('sanitizeFilename', () => {
  it.each([
    ['report.pdf', 'report.pdf'],
    ['C:\\Users\\me\\secret.txt', 'secret.txt'],
    ['../../etc/passwd', 'passwd'],
    ['a<b>c:d"e|f?g*h.txt', 'a_b_c_d_e_f_g_h.txt'],
    ['bad\u0000name\n.txt', 'bad_name_.txt'],
    ['.hidden', 'hidden'],
    ['name. ', 'name'],
    ['', 'download'],
    ['...', 'download'],
    [null, 'download'],
    [42, 'download'],
  ])('%j -> %j', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });

  it.each([
    ['invoice‮fdp.exe', 'invoicefdp.exe'],        // RIGHT-TO-LEFT OVERRIDE
    ['photo⁧gpj.scr⁩', 'photogpj.scr'],       // RLI ... PDI
    ['a​b‌c‍d.txt', 'abcd.txt'],         // zero-width chars
    ['﻿report.pdf', 'report.pdf'],                  // BOM
    ['x‎‏؜.txt', 'x.txt'],                // LRM, RLM, ALM
    ['soft­hyphen.txt', 'softhyphen.txt'],
    ['‮‭', 'download'],                        // nothing visible left
  ])('strips bidi/invisible characters: %j -> %j', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });

  it('keeps legitimate non-Latin names', () => {
    expect(sanitizeFilename('отчёт.pdf')).toBe('отчёт.pdf');
    expect(sanitizeFilename('تقرير.pdf')).toBe('تقرير.pdf');
    expect(sanitizeFilename('報告書.pdf')).toBe('報告書.pdf');
  });

  it('strips bidi characters on decode too (malicious sender)', () => {
    const header = textToBytes(JSON.stringify({ type: 'file', name: 'invoice‮fdp.exe', mime: 'x/y' }));
    const msg = new Uint8Array([1, 0, 0, 0, header.length, ...header, 1]);
    expect(decodePayload(msg).name).toBe('invoicefdp.exe');
  });

  it('limits length but keeps a short extension', () => {
    const out = sanitizeFilename('x'.repeat(400) + '.tar.gz');
    expect(out.length).toBe(255);
    expect(out.endsWith('.gz')).toBe(true);
  });
});

describe('sanitizeMime', () => {
  it.each([
    ['image/png', 'image/png'],
    ['Application/PDF', 'application/pdf'],
    ['application/vnd.ms-excel', 'application/vnd.ms-excel'],
    ['text/html; charset=utf-8', 'application/octet-stream'],
    ['', 'application/octet-stream'],
    ['nonsense', 'application/octet-stream'],
    [undefined, 'application/octet-stream'],
  ])('%j -> %j', (input, expected) => {
    expect(sanitizeMime(input)).toBe(expected);
  });
});
