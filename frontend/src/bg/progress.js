// Pure helpers for the home-page scroll background. No DOM, so they are
// unit-tested directly (tests/frontend/background.test.js).

/** Highest device-pixel ratio the background canvas renders at. */
export const MAX_DPR = 1.5;

/** The noise is soft, so it renders below that and is scaled up by CSS: it
 *  looks the same and costs a fraction of the GPU time while scrolling. */
export const RENDER_SCALE = 0.6;

/**
 * Map a scroll position to progress 0..1 between `start` and `end`.
 * Out-of-range positions clamp; a page that cannot scroll is 0.
 */
export function scrollProgress(scroll, start, end) {
  const range = end - start;
  if (!(range > 0) || !Number.isFinite(scroll)) return 0;
  return Math.min(1, Math.max(0, (scroll - start) / range));
}

/**
 * Ease `current` toward `target` over `dtMs` (frame-rate independent).
 * Returns the target once it is within `epsilon`, so drawing can stop.
 */
export function smoothToward(current, target, dtMs, { halfLifeMs = 90, epsilon = 0.0005 } = {}) {
  const k = 1 - Math.pow(0.5, Math.max(0, dtMs) / halfLifeMs);
  const next = current + (target - current) * k;
  return Math.abs(target - next) < epsilon ? target : next;
}

/**
 * Which background to show.
 * - 'webgl'  : the scroll-driven shader canvas
 * - 'static' : plain CSS background, no canvas (reduced motion, or no WebGL)
 */
export function backgroundMode({ reducedMotion, webgl }) {
  if (reducedMotion) return 'static';
  if (!webgl) return 'static';
  return 'webgl';
}

/** Section reveals run only when motion is allowed. */
export function revealsEnabled({ reducedMotion }) {
  return !reducedMotion;
}

/** Canvas backing-store pixels per CSS pixel. */
export function canvasPixelRatio(devicePixelRatio = 1) {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(dpr, MAX_DPR) * RENDER_SCALE;
}
