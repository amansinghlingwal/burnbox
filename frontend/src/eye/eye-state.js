// The eye's choreography, as pure data and functions (no DOM, no WebGL), so it
// is unit-tested directly (tests/frontend/eye.test.js).
//
// Like a film rig: the page is a series of tall chapters; scroll position is
// turned into one continuous "chapter" number (2.5 = halfway through the third
// chapter, measured at the middle of the viewport). Each chapter has two keys,
// where it starts and where it ends. The eye eases from the first key to the
// second over the first HOLD of the chapter, then travels to the next
// chapter's first key.

/** Fraction of a chapter spent on its own keys; the rest is travel to the next. */
export const HOLD = 0.65;

const BASE = { open: 0, pupil: 0.35, scramble: 0, glint: 0, burn: 0, x: 0.5, y: 0.45, size: 0.34, lookX: 0, lookY: 0 };
const S = (o) => ({ ...BASE, ...o });

/**
 * x, y: eye centre as a fraction of the viewport (0,0 = top left).
 * size: eye half-width as a fraction of the viewport's shorter side.
 * open: 0 closed .. 1 fully open. pupil: 0 narrow .. 1 wide.
 * scramble: iris glyphs flicker into noise (what the server sees).
 * glint: a '#' lights up in the pupil (the key lives after the #).
 * burn: 0 intact .. 1 burned away.
 * lookX, lookY: where the eyeball turns, -1..1 (right / up positive): toward
 *   the chapter's copy, so it reads along with you.
 * `length` is the chapter's scroll span in viewport heights (CSS uses it).
 */
export const CHAPTERS = [
  { id: 'hero', length: 1.3, keys: [S({ open: 0, x: 0.72, y: 0.47, size: 0.34 }), S({ open: 0.06, x: 0.72, y: 0.47, size: 0.35 })] },
  { id: 'encrypt', length: 1.7, keys: [S({ open: 0.18, x: 0.27, y: 0.5, size: 0.3, lookX: 0.5 }), S({ open: 0.72, x: 0.27, y: 0.5, size: 0.32, lookX: 0.8 })] },
  { id: 'how', length: 1.9, keys: [S({ open: 0.88, x: 0.73, y: 0.48, size: 0.36, pupil: 0.5, lookX: -0.8 }), S({ open: 1, x: 0.73, y: 0.48, size: 0.37, pupil: 0.42, lookX: -0.7, lookY: -0.15 })] },
  { id: 'server', length: 1.8, keys: [S({ open: 1, x: 0.27, y: 0.5, size: 0.36, scramble: 0.15, lookX: 0.8 }), S({ open: 1, x: 0.27, y: 0.5, size: 0.36, scramble: 1, lookX: 0.7, lookY: -0.2 })] },
  { id: 'key', length: 1.6, keys: [S({ open: 0.95, x: 0.5, y: 0.3, size: 0.27, pupil: 0.32, glint: 0.3, lookY: -0.5 }), S({ open: 0.92, x: 0.5, y: 0.3, size: 0.28, pupil: 0.14, glint: 1, lookY: -0.35 })] },
  { id: 'burn', length: 1.9, keys: [S({ open: 0.92, x: 0.5, y: 0.3, size: 0.29, burn: 0, lookY: -0.5 }), S({ open: 0.7, x: 0.5, y: 0.3, size: 0.29, burn: 1, lookY: -0.6 })] },
  // Burned stays burned: the lids close over the ashes (no un-burning on the way).
  { id: 'cta', length: 1.3, keys: [S({ open: 0, x: 0.5, y: 0.28, size: 0.25, burn: 1 }), S({ open: 0, x: 0.5, y: 0.28, size: 0.25, burn: 1 })] },
];

export const NUMERIC = Object.keys(BASE);

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const mix = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const easeOutSine = (t) => Math.sin((t * Math.PI) / 2);

function lerpState(a, b, t) {
  const out = {};
  for (const k of NUMERIC) out[k] = mix(a[k], b[k], t);
  return out;
}

/**
 * Continuous chapter number for a scroll position.
 * @param {number} middle  scrollY + viewportHeight / 2
 * @param {{top: number, height: number}[]} sections  in page order
 */
export function chapterAt(middle, sections) {
  if (!sections.length || !Number.isFinite(middle)) return 0;
  let index = sections.findIndex((s) => middle < s.top + s.height);
  if (index < 0) index = sections.length - 1;
  const { top, height } = sections[index];
  if (!(height > 0)) return index;
  return index + clamp01((middle - top) / height);
}

/** The eye state at a continuous chapter number. */
export function eyeStateAt(chapter, chapters = CHAPTERS) {
  const last = chapters.length - 1;
  const c = Math.min(Math.max(Number.isFinite(chapter) ? chapter : 0, 0), last + 1);
  const index = Math.min(last, Math.floor(c));
  const within = Math.min(1, c - index);
  const [start, end] = chapters[index].keys;
  if (within <= HOLD || index === last) {
    return lerpState(start, end, easeOutSine(clamp01(within / HOLD)));
  }
  const next = chapters[index + 1].keys[0];
  return lerpState(end, next, easeInOut((within - HOLD) / (1 - HOLD)));
}

/**
 * On tall narrow screens the eye sits top-centre, above the copy. Shut, it is
 * only a seam, so it rides higher and leaves the first screen to the hero copy;
 * it settles lower as it opens.
 */
export function layoutFor(state, aspect) {
  if (aspect >= 0.85) return state;
  // The copy is below the eye on phones: it looks down at it.
  return {
    ...state,
    x: 0.5,
    y: mix(0.15, 0.25, clamp01(state.open / 0.5)),
    size: Math.min(state.size, 0.38),
    lookX: state.lookX * 0.3,
    lookY: mix(state.lookY, -0.55, 0.6),
  };
}

/** Pointer position -> gaze in -1..1, relative to the eye centre (CSS px). */
export function gazeToward(pointer, center, halfWidth) {
  if (!pointer) return { x: 0, y: 0 };
  const reach = Math.max(1, halfWidth * 3);
  return {
    x: Math.max(-1, Math.min(1, (pointer.x - center.x) / reach)),
    y: Math.max(-1, Math.min(1, (center.y - pointer.y) / reach)), // up is positive in the shader
  };
}

/** Blink curve: 0 -> 1 (closed) -> 0 over `duration` ms. */
export function blinkAmount(elapsedMs, duration = 190) {
  if (elapsedMs <= 0 || elapsedMs >= duration) return 0;
  const t = elapsedMs / duration;
  return t < 0.45 ? easeOutSine(t / 0.45) : 1 - easeInOut((t - 0.45) / 0.55);
}
