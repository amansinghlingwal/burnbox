// When does the intro play? Pure, so it can be unit-tested.
//
// - Only on the home page (never on paste links, the create page, etc.).
// - Never with prefers-reduced-motion, or without WebGL.
// - `?intro=1` forces it (for demos), `?intro=0` suppresses it.
// - Otherwise once per browser session, unless the visitor ticked
//   "Don't show this again" (remembered in localStorage).

export const SESSION_KEY = 'burnbox:intro-seen';
export const PREF_KEY = 'burnbox:intro';

export function shouldShowIntro({ pathname, search = '', reducedMotion, webgl, sessionSeen, prefOff }) {
  if (pathname !== '/' && pathname !== '/index.html') return false;
  if (reducedMotion || !webgl) return false;
  const param = new URLSearchParams(search).get('intro');
  if (param === '0') return false;
  if (param === '1') return true;
  return !sessionSeen && !prefOff;
}

function safeGet(storage, key) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(storage, key, value) {
  try {
    storage?.setItem(key, value);
  } catch {
    /* storage blocked: the intro just shows again next time */
  }
}

export function readIntroFlags(win = window) {
  return {
    sessionSeen: safeGet(win.sessionStorage, SESSION_KEY) === '1',
    prefOff: safeGet(win.localStorage, PREF_KEY) === 'off',
  };
}

export function rememberIntroSeen(win = window, { never = false } = {}) {
  safeSet(win.sessionStorage, SESSION_KEY, '1');
  if (never) safeSet(win.localStorage, PREF_KEY, 'off');
}
