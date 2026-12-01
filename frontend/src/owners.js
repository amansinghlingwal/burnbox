// Owner tokens, remembered in this browser's localStorage, keyed by paste id.
//
// An owner token lets its holder see a paste's metadata (status, views,
// expiry) and burn it early. It is NOT an encryption key: it cannot decrypt
// anything, and the links themselves (with their #keys) are never stored here.
// Clearing site data removes the tokens, and with them the dashboard entries.

const PREFIX = 'burnbox:owner:';
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // access can throw when storage is blocked
  }
}

/** Remember the owner token for a paste. Returns false if storage is unavailable. */
export function saveOwnerToken(id, token, { storage = defaultStorage(), now = Date.now() } = {}) {
  if (!storage || !ID_RE.test(id) || !TOKEN_RE.test(token)) return false;
  try {
    storage.setItem(PREFIX + id, JSON.stringify({ token, savedAt: now }));
    return true;
  } catch {
    return false; // quota exceeded, private mode, blocked
  }
}

/** All remembered tokens, newest first. Malformed entries are skipped. */
export function loadOwnerTokens({ storage = defaultStorage() } = {}) {
  if (!storage) return [];
  const out = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !key.startsWith(PREFIX)) continue;
      const id = key.slice(PREFIX.length);
      let entry;
      try {
        entry = JSON.parse(storage.getItem(key));
      } catch {
        continue;
      }
      if (ID_RE.test(id) && entry && TOKEN_RE.test(entry.token)) {
        out.push({ id, token: entry.token, savedAt: Number(entry.savedAt) || 0 });
      }
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

/** Forget a paste's token (e.g. once the server no longer knows the paste). */
export function forgetOwnerToken(id, { storage = defaultStorage() } = {}) {
  try {
    storage?.removeItem(PREFIX + id);
  } catch {
    /* ignore */
  }
}

/** Is localStorage usable here? */
export function storageAvailable({ storage = defaultStorage() } = {}) {
  if (!storage) return false;
  try {
    const k = `${PREFIX}__probe__`;
    storage.setItem(k, '1');
    storage.removeItem(k);
    return true;
  } catch {
    return false;
  }
}
