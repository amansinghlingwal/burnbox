import { describe, it, expect } from 'vitest';
import {
  scrollProgress,
  smoothToward,
  backgroundMode,
  revealsEnabled,
  canvasPixelRatio,
  MAX_DPR,
  RENDER_SCALE,
} from '../../frontend/src/bg/progress.js';

describe('scroll progress mapping', () => {
  it.each([
    [0, 0, 1000, 0],
    [500, 0, 1000, 0.5],
    [1000, 0, 1000, 1],
    [250, 0, 1000, 0.25],
    [-40, 0, 1000, 0],     // overscroll at the top (elastic bounce)
    [1300, 0, 1000, 1],    // overscroll at the bottom
    [600, 200, 1000, 0.5], // non-zero start
  ])('scrollProgress(%d, %d, %d) = %d', (scroll, start, end, expected) => {
    expect(scrollProgress(scroll, start, end)).toBeCloseTo(expected, 10);
  });

  it('is 0 for a page that cannot scroll, or bad input', () => {
    expect(scrollProgress(0, 0, 0)).toBe(0);
    expect(scrollProgress(10, 100, 50)).toBe(0);
    expect(scrollProgress(NaN, 0, 100)).toBe(0);
  });
});

describe('smoothing', () => {
  it('moves toward the target and settles exactly on it', () => {
    let v = 0;
    for (let i = 0; i < 200; i++) v = smoothToward(v, 1, 16);
    expect(v).toBe(1); // snaps, so the render loop can stop
  });

  it('is frame-rate independent', () => {
    const a = smoothToward(smoothToward(0, 1, 8), 1, 8);
    const b = smoothToward(0, 1, 16);
    expect(a).toBeCloseTo(b, 6);
  });

  it('does not move when already there', () => {
    expect(smoothToward(0.4, 0.4, 16)).toBe(0.4);
  });
});

describe('fallbacks', () => {
  it('uses WebGL only when motion is allowed and WebGL exists', () => {
    expect(backgroundMode({ reducedMotion: false, webgl: true })).toBe('webgl');
    expect(backgroundMode({ reducedMotion: true, webgl: true })).toBe('static');
    expect(backgroundMode({ reducedMotion: false, webgl: false })).toBe('static');
    expect(backgroundMode({ reducedMotion: true, webgl: false })).toBe('static');
  });

  it('runs no reveals under reduced motion', () => {
    expect(revealsEnabled({ reducedMotion: true })).toBe(false);
    expect(revealsEnabled({ reducedMotion: false })).toBe(true);
  });
});

describe('canvas resolution', () => {
  it.each([
    [1, 1 * RENDER_SCALE],
    [1.25, 1.25 * RENDER_SCALE],
    [2, MAX_DPR * RENDER_SCALE],
    [3, MAX_DPR * RENDER_SCALE],
    [0, 1 * RENDER_SCALE],
    [undefined, 1 * RENDER_SCALE],
  ])('devicePixelRatio %s renders at %s', (dpr, expected) => {
    expect(canvasPixelRatio(dpr)).toBeCloseTo(expected, 10);
  });

  it('never exceeds a device-pixel ratio of 1.5', () => {
    expect(MAX_DPR).toBe(1.5);
    for (const dpr of [1, 1.5, 2, 2.625, 4]) expect(canvasPixelRatio(dpr)).toBeLessThanOrEqual(1.5);
  });
});
