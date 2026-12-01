import { describe, it, expect, vi } from 'vitest';
import { createWiper, wipeOnPageHide } from '../../frontend/src/wipe.js';
import { encodeFilePayload, decodePayload } from '../../frontend/src/payload.js';

const fakeRoot = () => ({ replaceChildren: vi.fn() });

describe('createWiper', () => {
  it('zeroes tracked plaintext buffers and clears the root', () => {
    const root = fakeRoot();
    const wiper = createWiper(root);
    const a = wiper.track(new Uint8Array([1, 2, 3]));
    const b = wiper.track(new Uint8Array([9, 9]));
    expect(wiper.wiped).toBe(false);
    wiper.wipe();
    expect(a).toEqual(new Uint8Array([0, 0, 0]));
    expect(b).toEqual(new Uint8Array([0, 0]));
    expect(root.replaceChildren).toHaveBeenCalledWith();
    expect(wiper.wiped).toBe(true);
  });

  it('zeroing the decrypted buffer also zeroes file bytes decoded from it', () => {
    const wiper = createWiper(fakeRoot());
    const plaintext = wiper.track(encodeFilePayload(new Uint8Array([7, 7, 7, 7]), { name: 'a', mime: 'x/y' }));
    const file = decodePayload(plaintext);
    expect(file.bytes).toEqual(new Uint8Array([7, 7, 7, 7]));
    wiper.wipe();
    expect(file.bytes).toEqual(new Uint8Array([0, 0, 0, 0])); // a view, not a copy
  });

  it('ignores non-buffer values passed to track', () => {
    const wiper = createWiper(fakeRoot());
    expect(wiper.track('text')).toBe('text');
    expect(() => wiper.wipe()).not.toThrow();
  });
});

describe('wipeOnPageHide', () => {
  function fakeWindow() {
    const target = new EventTarget();
    return target;
  }
  const pageEvent = (type, persisted) => Object.assign(new Event(type), { persisted });

  it('wipes on pagehide', () => {
    const win = fakeWindow();
    const root = fakeRoot();
    const wiper = createWiper(root);
    const buf = wiper.track(new Uint8Array([5]));
    wipeOnPageHide(win, wiper, vi.fn());
    win.dispatchEvent(pageEvent('pagehide', true));
    expect(buf[0]).toBe(0);
    expect(root.replaceChildren).toHaveBeenCalled();
  });

  it('shows the restore notice only when a wiped page returns from bfcache', () => {
    const win = fakeWindow();
    const wiper = createWiper(fakeRoot());
    const onRestore = vi.fn();
    wipeOnPageHide(win, wiper, onRestore);

    win.dispatchEvent(pageEvent('pageshow', false)); // first load
    expect(onRestore).not.toHaveBeenCalled();

    win.dispatchEvent(pageEvent('pagehide', true));
    win.dispatchEvent(pageEvent('pageshow', true)); // restored from bfcache
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it('returns an unsubscribe function', () => {
    const win = fakeWindow();
    const wiper = createWiper(fakeRoot());
    const off = wipeOnPageHide(win, wiper, vi.fn());
    off();
    win.dispatchEvent(pageEvent('pagehide', true));
    expect(wiper.wiped).toBe(false);
  });
});
