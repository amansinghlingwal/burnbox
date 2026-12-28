import { describe, it, expect } from 'vitest';
import { formatWait } from '../../frontend/src/dom.js';

describe('Retry-After in words (rate and bandwidth limits)', () => {
  it.each([
    [30, '30 seconds'],
    [89, '89 seconds'],
    [90, 'about 2 minutes'],
    [2400, 'about 40 minutes'],
    [3600, 'about 60 minutes'],
    [5399, 'about 90 minutes'],
    [5400, 'about 2 hours'],
    [82_800, 'about 23 hours'],
    [NaN, 'a minute'],
    [0, 'a minute'],
    [-5, 'a minute'],
  ])('%s -> %s', (s, words) => {
    expect(formatWait(s)).toBe(words);
  });
});
