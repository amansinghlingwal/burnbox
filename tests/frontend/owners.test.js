import { describe, it, expect } from 'vitest';
import { saveOwnerToken, loadOwnerTokens, forgetOwnerToken, storageAvailable } from '../../frontend/src/owners.js';
import { formatRemaining, effectiveStatus, viewsLabel } from '../../frontend/src/dashboard.js';

/** In-memory stand-in for localStorage. */
function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}

const ID1 = 'AbCdEfGhIjKlMnOpQrStUv';
const ID2 = 'ZyXwVuTsRqPoNmLkJiHgFe';
const TOKEN1 = 'a'.repeat(43);
const TOKEN2 = 'B'.repeat(42) + '_';

describe('owner token storage', () => {
  it('saves tokens keyed by paste id and loads them newest first', () => {
    const storage = memoryStorage();
    expect(saveOwnerToken(ID1, TOKEN1, { storage, now: 1000 })).toBe(true);
    expect(saveOwnerToken(ID2, TOKEN2, { storage, now: 2000 })).toBe(true);
    expect(Object.keys(storage.dump())).toEqual([`burnbox:owner:${ID1}`, `burnbox:owner:${ID2}`]);
    expect(loadOwnerTokens({ storage })).toEqual([
      { id: ID2, token: TOKEN2, savedAt: 2000 },
      { id: ID1, token: TOKEN1, savedAt: 1000 },
    ]);
  });

  it('stores only the id and the owner token, never a link or key', () => {
    const storage = memoryStorage();
    saveOwnerToken(ID1, TOKEN1, { storage, now: 5 });
    expect(JSON.parse(storage.getItem(`burnbox:owner:${ID1}`))).toEqual({ token: TOKEN1, savedAt: 5 });
  });

  it('refuses malformed ids and tokens', () => {
    const storage = memoryStorage();
    expect(saveOwnerToken('short', TOKEN1, { storage })).toBe(false);
    expect(saveOwnerToken(ID1, 'not a token', { storage })).toBe(false);
    expect(storage.length).toBe(0);
  });

  it('skips corrupted entries and other keys', () => {
    const storage = memoryStorage();
    storage.setItem('unrelated', 'x');
    storage.setItem(`burnbox:owner:${ID1}`, '{not json');
    storage.setItem(`burnbox:owner:${ID2}`, JSON.stringify({ token: 'bad' }));
    storage.setItem('burnbox:owner:bad-id', JSON.stringify({ token: TOKEN1 }));
    expect(loadOwnerTokens({ storage })).toEqual([]);
  });

  it('forgets a token', () => {
    const storage = memoryStorage();
    saveOwnerToken(ID1, TOKEN1, { storage });
    forgetOwnerToken(ID1, { storage });
    expect(loadOwnerTokens({ storage })).toEqual([]);
  });

  it('copes with storage that is missing or throws', () => {
    const throwing = {
      get length() { throw new Error('blocked'); },
      key() { throw new Error('blocked'); },
      getItem() { throw new Error('blocked'); },
      setItem() { throw new Error('QuotaExceededError'); },
      removeItem() { throw new Error('blocked'); },
    };
    expect(saveOwnerToken(ID1, TOKEN1, { storage: throwing })).toBe(false);
    expect(loadOwnerTokens({ storage: throwing })).toEqual([]);
    expect(() => forgetOwnerToken(ID1, { storage: throwing })).not.toThrow();
    expect(storageAvailable({ storage: throwing })).toBe(false);
    expect(storageAvailable({ storage: null })).toBe(false);
    expect(saveOwnerToken(ID1, TOKEN1, { storage: null })).toBe(false);
    expect(storageAvailable({ storage: memoryStorage() })).toBe(true);
  });
});

describe('dashboard helpers', () => {
  it.each([
    [0, '0s'],
    [-5000, '0s'],
    [12_000, '12s'],
    [65_000, '1m 05s'],
    [3_600_000 + 4 * 60_000, '1h 04m'],
    [2 * 86_400_000 + 3 * 3_600_000, '2d 3h'],
  ])('formatRemaining(%i) = %s', (ms, expected) => {
    expect(formatRemaining(ms)).toBe(expected);
  });

  it('treats an active paste past its expiry as expired', () => {
    const p = { status: 'active', expires_at: '2026-01-01T00:00:00Z' };
    expect(effectiveStatus(p, Date.parse('2025-12-31T23:59:59Z'))).toBe('active');
    expect(effectiveStatus(p, Date.parse('2026-01-01T00:00:00Z'))).toBe('expired');
    expect(effectiveStatus({ ...p, status: 'burned' }, 0)).toBe('burned');
  });

  it('labels views used', () => {
    expect(viewsLabel({ views: 0, max_views: 1 })).toBe('0 of 1 view used');
    expect(viewsLabel({ views: 2, max_views: 5 })).toBe('2 of 5 views used');
  });
});
