import { describe, it, expect } from 'vitest';
import {
  CHAPTERS,
  HOLD,
  NUMERIC,
  chapterAt,
  eyeStateAt,
  layoutFor,
  gazeToward,
  blinkAmount,
} from '../../frontend/src/eye/eye-state.js';
import { startEye } from '../../frontend/src/eye/eye.js';
import { EYE_FRAGMENT, EYE_VERTEX } from '../../frontend/src/eye/eye-shader.js';

const index = (id) => CHAPTERS.findIndex((c) => c.id === id);
/** State in the settled part of a chapter (just before it travels on). */
const settled = (id) => eyeStateAt(index(id) + HOLD);

describe('chapter number from scroll', () => {
  const sections = [
    { top: 0, height: 1000 },
    { top: 1000, height: 2000 },
    { top: 3000, height: 500 },
  ];

  it.each([
    [0, 0],
    [500, 0.5],
    [1000, 1],
    [2000, 1.5],
    [3250, 2.5],
    [3500, 3],   // the very end
    [9999, 3],   // past the end
    [-50, 0],    // overscroll at the top
  ])('middle %d -> chapter %d', (middle, expected) => {
    expect(chapterAt(middle, sections)).toBeCloseTo(expected, 10);
  });

  it('is 0 with no sections or bad input', () => {
    expect(chapterAt(100, [])).toBe(0);
    expect(chapterAt(NaN, sections)).toBe(0);
  });
});

describe('the eye story', () => {
  it('has the chapters the page is built from, in order', () => {
    expect(CHAPTERS.map((c) => c.id)).toEqual(['hero', 'encrypt', 'how', 'server', 'key', 'burn', 'cta']);
    for (const c of CHAPTERS) {
      expect(c.length).toBeGreaterThanOrEqual(1);
      expect(c.keys).toHaveLength(2);
    }
  });

  it('starts closed on the hero', () => {
    expect(eyeStateAt(0).open).toBe(0);
    expect(settled('hero').open).toBeLessThan(0.1);
  });

  it('wakes while your text is sealed, and is wide open for "How it works"', () => {
    expect(settled('encrypt').open).toBeGreaterThan(0.5);
    expect(settled('encrypt').open).toBeLessThan(0.9);
    expect(settled('how').open).toBeCloseTo(1, 5);
  });

  it('opening increases steadily from hero to "How it works"', () => {
    let prev = -1;
    for (let c = 0; c <= index('how') + HOLD; c += 0.05) {
      const o = eyeStateAt(c).open;
      expect(o).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = o;
    }
  });

  it('sees only scrambled glyphs in the server chapter', () => {
    expect(eyeStateAt(index('server')).scramble).toBeLessThan(0.3);
    expect(settled('server').scramble).toBeCloseTo(1, 5);
  });

  it('shows the # glint in the key chapter', () => {
    expect(settled('key').glint).toBeCloseTo(1, 5);
    expect(settled('how').glint).toBe(0);
  });

  it('burns in the burn chapter, then closes over the ashes', () => {
    expect(eyeStateAt(index('burn')).burn).toBe(0);
    expect(settled('burn').burn).toBeCloseTo(1, 5);
    expect(settled('burn').open).toBeGreaterThan(0.5); // you watch it burn
    const end = eyeStateAt(CHAPTERS.length);
    expect(end.open).toBe(0);
    expect(end.burn).toBe(1);
  });

  it('burned stays burned: never un-burns on the way to the end', () => {
    for (let c = index('burn') + HOLD; c <= CHAPTERS.length; c += 0.02) {
      expect(eyeStateAt(c).burn).toBeCloseTo(1, 5);
    }
  });

  it('is continuous: no jumps anywhere along the scroll', () => {
    let prev = eyeStateAt(0);
    for (let c = 0.005; c <= CHAPTERS.length; c += 0.005) {
      const s = eyeStateAt(c);
      for (const k of NUMERIC) expect(Math.abs(s[k] - prev[k]), `${k} at ${c.toFixed(3)}`).toBeLessThan(0.05);
      prev = s;
    }
  });

  it('keeps every value in range, and survives bad input', () => {
    for (let c = -1; c <= CHAPTERS.length + 1; c += 0.1) {
      const s = eyeStateAt(c);
      for (const k of ['open', 'pupil', 'scramble', 'glint', 'burn', 'x', 'y']) {
        expect(s[k]).toBeGreaterThanOrEqual(0);
        expect(s[k]).toBeLessThanOrEqual(1);
      }
    }
    expect(eyeStateAt(NaN)).toEqual(eyeStateAt(0));
  });
});

describe('3D: the eyeball turns to read the copy beside it', () => {
  it('looks right at copy on the right, left at copy on the left, down at copy below', () => {
    expect(settled('encrypt').lookX).toBeGreaterThan(0.5); // eye on the left, copy on the right
    expect(settled('how').lookX).toBeLessThan(-0.5);       // eye on the right, copy on the left
    expect(settled('server').lookX).toBeGreaterThan(0.5);
    expect(settled('key').lookY).toBeLessThan(-0.2);       // copy below the eye
    expect(settled('burn').lookY).toBeLessThan(-0.2);
  });

  it('looks straight ahead while shut', () => {
    expect(eyeStateAt(0).lookX).toBe(0);
    expect(eyeStateAt(CHAPTERS.length).lookX).toBe(0);
  });

  it('on phones it looks down at the copy below it', () => {
    const s = layoutFor(settled('how'), 390 / 844);
    expect(s.lookY).toBeLessThan(-0.3);
    expect(Math.abs(s.lookX)).toBeLessThan(0.3);
  });

  it('the shader ray-traces a sphere and turns it by the look direction', () => {
    expect(EYE_FRAGMENT).toMatch(/uniform vec2 uLook;/);
    expect(EYE_FRAGMENT).toMatch(/reflect\(/);           // a cornea highlight that moves
    expect(EYE_FRAGMENT).toMatch(/sqrt\(max\(hq/);       // ray-sphere intersection
  });
});

describe('layout', () => {
  it('keeps the chapter position on wide screens', () => {
    const s = settled('how');
    expect(layoutFor(s, 16 / 9)).toEqual(s);
  });

  it('puts the eye top-centre on phones, above the copy', () => {
    const s = layoutFor({ ...settled('how'), size: 0.5 }, 390 / 844);
    expect(s.x).toBe(0.5);
    expect(s.y).toBe(0.25);
    expect(s.size).toBeLessThanOrEqual(0.38);
  });

  it('on phones a shut eye rides higher, leaving the first screen to the hero copy', () => {
    const shut = layoutFor(eyeStateAt(0), 390 / 844);
    const open = layoutFor(settled('how'), 390 / 844);
    expect(shut.y).toBeLessThan(0.2);
    expect(open.y).toBe(0.25);
  });
});

describe('gaze and blink', () => {
  it('looks ahead without a pointer, and toward it within -1..1', () => {
    expect(gazeToward(null, { x: 0, y: 0 }, 100)).toEqual({ x: 0, y: 0 });
    const right = gazeToward({ x: 150, y: 0 }, { x: 0, y: 0 }, 100);
    expect(right.x).toBeCloseTo(0.5, 10);
    expect(right.y).toBeCloseTo(0, 10);
    const up = gazeToward({ x: 0, y: -9999 }, { x: 0, y: 0 }, 100);
    expect(up.y).toBe(1); // screen up is shader up
    expect(gazeToward({ x: -9999, y: 0 }, { x: 0, y: 0 }, 100).x).toBe(-1);
  });

  it('blinks shut and back open', () => {
    expect(blinkAmount(-1)).toBe(0);
    expect(blinkAmount(0)).toBe(0);
    expect(blinkAmount(190 * 0.45)).toBeCloseTo(1, 5);
    expect(blinkAmount(190)).toBe(0);
    expect(blinkAmount(1000)).toBe(0);
  });
});

describe('fallbacks', () => {
  it('without WebGL, startEye returns null and adds nothing to the page', () => {
    let created = 0;
    const doc = {
      createElement: () => {
        created++;
        return { getContext: () => null, setAttribute() {}, className: '' };
      },
      // No body: touching the page would throw.
    };
    expect(startEye({ doc, win: {} })).toBeNull();
    expect(created).toBe(1);
  });

  it('when the shader cannot compile, it falls back the same way', () => {
    const gl = {
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
      createShader: () => ({}), shaderSource() {}, compileShader() {},
      getShaderParameter: () => false, getShaderInfoLog: () => 'nope', deleteShader() {},
      createProgram: () => ({}),
    };
    const doc = { createElement: () => ({ getContext: () => gl, setAttribute() {}, className: '' }) };
    expect(startEye({ doc, win: {} })).toBeNull();
  });
});

describe('eye shader', () => {
  it('declares every uniform the canvas sets, as plain GLSL in a JS module', () => {
    for (const u of ['uView', 'uCss', 'uCenter', 'uHalf', 'uTime', 'uChapter', 'uOpen', 'uPupil', 'uScramble', 'uGlint', 'uBurn', 'uGaze', 'uLook']) {
      expect(EYE_FRAGMENT).toMatch(new RegExp(`uniform \\w+ ${u};`));
    }
    expect(EYE_VERTEX).toMatch(/attribute vec2 aPos;/);
    expect(EYE_FRAGMENT + EYE_VERTEX).not.toMatch(/https?:|<script|import\s/);
  });

  it('uses no GLSL ES reserved words as names', () => {
    // `half` broke compilation once; these are reserved in GLSL ES 1.0.
    for (const w of ['half', 'input', 'output', 'filter', 'sample', 'common', 'partition', 'active']) {
      expect(EYE_FRAGMENT, w).not.toMatch(new RegExp(`\\b(float|vec2|vec3|vec4|int)\\s+${w}\\b`));
    }
  });
});
