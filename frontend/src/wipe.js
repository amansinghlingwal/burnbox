// Clear decrypted content when the user leaves the page.
//
// Browsers may keep a page in the back/forward cache (bfcache) and restore it,
// DOM and memory included, when someone presses Back. For a page showing
// decrypted secrets that means a later user of the same device could see them.
// On `pagehide` we remove the decrypted DOM and zero the plaintext buffers; if
// the page is restored from bfcache anyway, we show a notice instead.

export function createWiper(root) {
  const buffers = new Set();
  let wiped = false;
  return {
    /** Register a Uint8Array holding plaintext so wipe() zeroes it. Returns it. */
    track(buffer) {
      if (buffer instanceof Uint8Array) buffers.add(buffer);
      return buffer;
    },
    wipe() {
      for (const b of buffers) b.fill(0);
      buffers.clear();
      root.replaceChildren();
      wiped = true;
    },
    get wiped() {
      return wiped;
    },
  };
}

/** Wipe on pagehide; call onRestore if the wiped page comes back from bfcache. */
export function wipeOnPageHide(win, wiper, onRestore) {
  const onHide = () => wiper.wipe();
  const onShow = (event) => {
    if (event.persisted && wiper.wiped) onRestore();
  };
  win.addEventListener('pagehide', onHide);
  win.addEventListener('pageshow', onShow);
  return () => {
    win.removeEventListener('pagehide', onHide);
    win.removeEventListener('pageshow', onShow);
  };
}
