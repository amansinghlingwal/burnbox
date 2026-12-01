// Adaptive render resolution for the intro's full-screen shader.
//
// On a weak GPU (or software WebGL) the shader can drop to ~10 fps, which
// makes drawing feel frozen. If frames are slow, render fewer pixels: the look
// softens slightly, the behaviour is unchanged.

export const SLOW_FRAME_MS = 45;   // average frame time that counts as "slow" (~22 fps)
export const MIN_QUALITY = 0.45;   // never below 45% of the normal resolution
export const STEP = 0.7;           // each step renders ~half the pixels (0.7^2)
export const SAMPLE_FRAMES = 20;   // frames averaged before deciding
export const MAX_FRAME_GAP_MS = 250; // longer gaps are pauses, not frames

/** Given the average frame time over the last sample, return the new quality. */
export function nextQuality(avgFrameMs, quality) {
  if (avgFrameMs > SLOW_FRAME_MS && quality > MIN_QUALITY) {
    return Math.max(MIN_QUALITY, +(quality * STEP).toFixed(3));
  }
  return quality;
}

/** Tracks frame times and reports when quality should change. */
export function createFrameMeter() {
  let last = null; // no previous frame yet
  let total = 0;
  let count = 0;
  return {
    /** Call once per frame; returns the average frame time (ms) every SAMPLE_FRAMES frames, else null. */
    tick(now) {
      const delta = last === null ? 0 : now - last;
      last = now;
      // A gap this long is not a slow frame: the tab was hidden or the page was
      // busy elsewhere. Skip it so returning to the tab doesn't lower quality.
      if (delta > 0 && delta <= MAX_FRAME_GAP_MS) {
        total += delta;
        count++;
      }
      if (count < SAMPLE_FRAMES) return null;
      const avg = total / count;
      total = 0;
      count = 0;
      return avg;
    },
    reset() {
      last = null;
      total = 0;
      count = 0;
    },
  };
}
