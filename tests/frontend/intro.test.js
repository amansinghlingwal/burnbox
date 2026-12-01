import { describe, it, expect } from 'vitest';
import { shouldShowIntro, readIntroFlags, rememberIntroSeen, SESSION_KEY, PREF_KEY } from '../../frontend/src/intro/should-show.js';
import { coverageOf, interpolate, brushRadius } from '../../frontend/src/intro/mask.js';
import {
  REVEAL_AT,
  BRUSH_FRACTION,
  BRUSH_MIN_RADIUS,
  BRUSH_STOPS,
  BRUSH_SPACING,
  TIMINGS,
  secondsFromRevealToHeadline,
} from '../../frontend/src/intro/timings.js';
import { FRAGMENT, VERTEX } from '../../frontend/src/intro/shaders.js';
import { introEyeGeometry, traceFront } from '../../frontend/src/intro/eye-geometry.js';

const base = { pathname: '/', search: '', reducedMotion: false, webgl: true, sessionSeen: false, prefOff: false };

describe('shouldShowIntro', () => {
  it('shows on the home page for a first visit in this session', () => {
    expect(shouldShowIntro(base)).toBe(true);
  });

  it.each(['/new', '/dashboard', '/threat-model', '/p/AbCdEfGhIjKlMnOpQrStUv'])('never shows on %s', (pathname) => {
    expect(shouldShowIntro({ ...base, pathname })).toBe(false);
    expect(shouldShowIntro({ ...base, pathname, search: '?intro=1' })).toBe(false);
  });

  it('respects reduced motion and missing WebGL, even when forced', () => {
    expect(shouldShowIntro({ ...base, reducedMotion: true })).toBe(false);
    expect(shouldShowIntro({ ...base, webgl: false })).toBe(false);
    expect(shouldShowIntro({ ...base, reducedMotion: true, search: '?intro=1' })).toBe(false);
  });

  it('shows once per session and never after "don\'t show again"', () => {
    expect(shouldShowIntro({ ...base, sessionSeen: true })).toBe(false);
    expect(shouldShowIntro({ ...base, prefOff: true })).toBe(false);
  });

  it('?intro=1 forces it, ?intro=0 suppresses it', () => {
    expect(shouldShowIntro({ ...base, sessionSeen: true, prefOff: true, search: '?intro=1' })).toBe(true);
    expect(shouldShowIntro({ ...base, search: '?intro=0' })).toBe(false);
  });
});

describe('intro flags in storage', () => {
  const mem = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
  };

  it('remembers "seen" for the session and "never" in localStorage', () => {
    const win = { sessionStorage: mem(), localStorage: mem() };
    expect(readIntroFlags(win)).toEqual({ sessionSeen: false, prefOff: false });
    rememberIntroSeen(win);
    expect(readIntroFlags(win)).toEqual({ sessionSeen: true, prefOff: false });
    rememberIntroSeen(win, { never: true });
    expect(win.localStorage.m.get(PREF_KEY)).toBe('off');
    expect(win.sessionStorage.m.get(SESSION_KEY)).toBe('1');
    expect(readIntroFlags(win).prefOff).toBe(true);
  });

  it('survives blocked storage', () => {
    const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    const win = { sessionStorage: throwing, localStorage: throwing };
    expect(readIntroFlags(win)).toEqual({ sessionSeen: false, prefOff: false });
    expect(() => rememberIntroSeen(win, { never: true })).not.toThrow();
  });
});

describe('draw-to-decrypt mask helpers', () => {
  it('measures coverage from the red channel', () => {
    const px = (r) => [r, 0, 0, 255];
    expect(coverageOf(new Uint8ClampedArray([...px(255), ...px(0), ...px(200), ...px(10)]))).toBe(0.5);
    expect(coverageOf(new Uint8ClampedArray([]))).toBe(0);
    expect(coverageOf(new Uint8ClampedArray(px(127)), 128)).toBe(0);
  });

  it('interpolates pointer jumps so fast strokes leave no gaps', () => {
    const pts = interpolate(0, 0, 100, 0, 10);
    expect(pts).toHaveLength(10);
    expect(pts.at(-1)).toEqual([100, 0]);
    for (let i = 1; i < pts.length; i++) expect(pts[i][0] - pts[i - 1][0]).toBeLessThanOrEqual(10);
    expect(interpolate(5, 5, 5, 5, 10)).toEqual([[5, 5]]);
  });
});

describe('shaders', () => {
  it('declare the uniforms the intro drives', () => {
    for (const u of ['uRes', 'uTime', 'uDpr', 'uMask', 'uText', 'uReveal', 'uBurn', 'uHold', 'uPointer']) {
      expect(FRAGMENT).toContain(`uniform`);
      expect(FRAGMENT).toMatch(new RegExp(`uniform \\w+ ${u};`));
    }
    expect(VERTEX).toContain('attribute vec2 aPos;');
  });

  it('burn uses a noise threshold with a smoothstep ember edge, moving inward from the edges', () => {
    expect(FRAGMENT).toMatch(/float edge = min\(min\(uv\.x, 1\.0 - uv\.x\), min\(uv\.y, 1\.0 - uv\.y\)\)/);
    expect(FRAGMENT).toMatch(/snoise\(/);
    expect(FRAGMENT).toMatch(/smoothstep\(/);
  });
});


// ---- faster intro: brush and timings ------------------------------------------------

/** Radius fraction at which a single dab is still >= 50% white (what coverage counts). */
function clearRadiusFraction(stops, level = 0.5) {
  for (let i = 1; i < stops.length; i++) {
    const [o0, a0] = stops[i - 1];
    const [o1, a1] = stops[i];
    if (a0 >= level && a1 < level) return o0 + ((o1 - o0) * (a0 - level)) / (a0 - a1);
  }
  return stops.at(-1)[1] >= level ? 1 : 0;
}

/** Swipes along the screen's long axis, laid side by side, needed to clear
 *  REVEAL_AT of the mask. Conservative: ignores extra coverage where dabs overlap. */
function strokesToReveal(maskW, maskH, { fraction = BRUSH_FRACTION, min = BRUSH_MIN_RADIUS, stops = BRUSH_STOPS } = {}) {
  const r = Math.max(min, Math.min(maskW, maskH) * fraction);
  const band = 2 * r * clearRadiusFraction(stops);
  return Math.ceil((REVEAL_AT * Math.min(maskW, maskH)) / band);
}

// The previous brush (before shortening the intro), for comparison.
const OLD = { fraction: 0.09, min: 12, stops: [[0, 0.95], [0.55, 0.55], [1, 0]] };

describe('faster draw-to-decrypt (threshold unchanged)', () => {
  it('still snaps open at exactly 60% cleared', () => {
    expect(REVEAL_AT).toBe(0.6);
  });

  it('uses a bigger brush with a solid core', () => {
    expect(BRUSH_FRACTION).toBeGreaterThanOrEqual(0.15);
    expect(brushRadius(320, 180)).toBeCloseTo(27, 0); // 1280x720 screen -> 320x180 mask
    expect(brushRadius(40, 40)).toBe(BRUSH_MIN_RADIUS); // never tiny
    expect(BRUSH_MIN_RADIUS).toBeGreaterThanOrEqual(18);
    expect(clearRadiusFraction(BRUSH_STOPS)).toBeGreaterThan(0.75);
    expect(clearRadiusFraction(BRUSH_STOPS)).toBeGreaterThan(clearRadiusFraction(OLD.stops) + 0.15);
    expect(BRUSH_SPACING).toBeLessThanOrEqual(0.35);  // dabs still overlap: no gaps
  });

  it.each([
    ['desktop 1280x720', 320, 180, 3],
    ['laptop 1440x900', 360, 225, 3],
    ['phone 360x780', 90, 195, 2],
  ])('%s: about half the strokes it used to take, at most %i', (_, w, h, max) => {
    const now = strokesToReveal(w, h);
    const before = strokesToReveal(w, h, OLD);
    expect(now).toBeLessThanOrEqual(max);
    expect(now).toBeLessThanOrEqual(Math.ceil(before / 2));
  });
});

describe('faster hold and dissolve', () => {
  it('fills the ring and burns faster than before', () => {
    expect(TIMINGS.hold).toBeLessThanOrEqual(1.0);   // was 1.6
    expect(TIMINGS.burn).toBeLessThanOrEqual(1.2);   // was 1.9
    expect(TIMINGS.reveal).toBeLessThan(1.1);        // was 1.1
    expect(TIMINGS.ringDelay).toBeLessThan(0.5);     // was 0.5
    expect(TIMINGS.hold).toBeGreaterThanOrEqual(0.6); // still a deliberate hold, not a tap
  });

  it('leaves most of an 8-second budget for drawing', () => {
    const fixed = secondsFromRevealToHeadline();
    expect(fixed).toBeCloseTo(TIMINGS.ringDelay + TIMINGS.hold + TIMINGS.burn, 5);
    expect(fixed).toBeLessThanOrEqual(2.5);
    // ~1 s to load the page and the intro chunk, the rest is drawing time.
    expect(8 - 1 - fixed).toBeGreaterThanOrEqual(4.5);
  });
});

// ---- "it gets stuck": adaptive resolution ----------------------------------------------
import { nextQuality, createFrameMeter, SLOW_FRAME_MS, MIN_QUALITY, SAMPLE_FRAMES } from '../../frontend/src/intro/quality.js';

describe('adaptive render resolution', () => {
  it('keeps full resolution when frames are fast', () => {
    expect(nextQuality(16, 1)).toBe(1);
    expect(nextQuality(SLOW_FRAME_MS, 1)).toBe(1);
  });

  it('steps down when frames are slow, never below the floor', () => {
    let q = 1;
    const seen = [];
    for (let i = 0; i < 10; i++) {
      q = nextQuality(90, q); // ~11 fps, like software WebGL
      seen.push(q);
    }
    expect(seen[0]).toBeLessThan(1);
    expect(Math.min(...seen)).toBe(MIN_QUALITY);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeLessThanOrEqual(seen[i - 1]);
  });

  it('averages frame times over a sample and ignores long pauses (hidden tab)', () => {
    const meter = createFrameMeter();
    let t = 0;
    const results = [];
    for (let i = 0; i <= SAMPLE_FRAMES + 1; i++) {
      results.push(meter.tick(t));
      t += i === 5 ? 60_000 : 20; // one huge gap: tab was in the background
    }
    const avg = results.filter((r) => r !== null);
    expect(avg).toHaveLength(1);
    expect(avg[0]).toBe(20); // the 60 s pause is skipped, not counted as a slow frame
    expect(nextQuality(avg[0], 1)).toBe(1);
  });
});

describe('the intro eye (replaces the hold ring)', () => {
  it('sits in the middle of the screen and fits phones and desktops', () => {
    const desk = introEyeGeometry(1440, 900);
    expect(desk).toEqual({ cx: 720, cy: 450, half: 306 });
    const phone = introEyeGeometry(390, 844);
    expect(phone.half).toBeCloseTo(117, 5);
    expect(phone.half * 2).toBeLessThan(390); // never wider than the screen
  });

  it('the hold trace runs along the upper lid, then back along the lower lid', () => {
    const g = introEyeGeometry(1000, 800);
    const start = traceFront(0, g);
    const top = traceFront(0.25, g);
    const corner = traceFront(0.5, g);
    const bottom = traceFront(0.75, g);
    const end = traceFront(1, g);
    expect(start.x).toBeCloseTo(g.cx - g.half, 5);  // left corner
    expect(corner.x).toBeCloseTo(g.cx + g.half, 5); // right corner
    expect(end.x).toBeCloseTo(g.cx - g.half, 5);    // back to the left
    expect(top.y).toBeLessThan(g.cy);               // upper lid is above the centre
    expect(bottom.y).toBeGreaterThan(g.cy);         // lower lid below it
    expect(top.x).toBeCloseTo(g.cx, 5);
  });

  it('the shader draws the shared 3D eye with the hold trace', () => {
    expect(FRAGMENT).toMatch(/void eyeComposite\(/);
    expect(FRAGMENT).toMatch(/eyeComposite\(col, q, e,[\s\S]*uHold\);/);
    expect(FRAGMENT).toMatch(/uniform vec2 uShake;/);
    expect(FRAGMENT).not.toMatch(/\bfloat half\b/); // reserved word in GLSL ES
  });
});
