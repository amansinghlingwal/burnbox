// Intro timing and brush tuning, in one place so the code and tests agree.
//
// Goal: a visitor reaches the home headline within about 8 seconds of page
// load. The fixed (non-drawing) part of the sequence is kept short so most of
// that budget is left for the visitor's own drawing.

/** Fraction of the cipher layer that must be wiped before it snaps open. Do not change. */
export const REVEAL_AT = 0.6;

/** Brush radius as a fraction of the mask's shorter side (was 0.09). */
export const BRUSH_FRACTION = 0.15;

/** Smallest brush radius in mask pixels (was 10; ~72 CSS px at the 1/4 mask
 *  scale), so narrow phones also clear in a couple of swipes. */
export const BRUSH_MIN_RADIUS = 18;

/** Radial brush profile: [offset, opacity] stops. A solid core so each pass
 *  clears a wide band past the coverage threshold (red >= 128). */
export const BRUSH_STOPS = [
  [0, 1],
  [0.6, 0.9],
  [1, 0],
];

/** Dab spacing along a stroke, as a fraction of the brush radius. */
export const BRUSH_SPACING = 0.35;

export const TIMINGS = {
  entranceDelay: 0.3, // telemetry bar and hint fade in
  entrance: 0.8,
  reveal: 0.7,        // cipher layer dissolving into the core (was 1.1)
  ringDelay: 0.2,     // hold ring appears (was 0.5)
  ringIn: 0.45,       // (was 0.7)
  hold: 0.9,          // seconds of holding to fill the ring (was 1.6)
  burn: 1.1,          // burn dissolve (was 1.9)
};

/** Seconds from the moment the cipher snaps open until the headline is fully
 *  visible, for a visitor who presses the ring as soon as it appears. */
export function secondsFromRevealToHeadline(t = TIMINGS) {
  return t.ringDelay + t.hold + t.burn;
}
