// Where the intro's eye is drawn and where its hold trace has reached, in CSS
// px. Must match core() in shaders.js and the eye in eye/eye-lib.js.

/** The intro eye's size and place, in CSS px (must match core() in shaders.js). */
export function introEyeGeometry(w, h) {
  return { cx: w / 2, cy: h / 2, half: Math.min(w * 0.3, h * 0.34) };
}

/** Screen point of the hold trace's front: along the upper lid, then back along the lower. */
export function traceFront(hold, { cx, cy, half }, open = 0.92 - hold * 0.12) {
  const H = 0.56;
  const upper = hold < 0.5;
  const x = upper ? hold * 4 - 1 : 1 - (hold - 0.5) * 4;
  const s = Math.max(0, 1 - x * x);
  const y = upper ? H * s ** 0.85 * open : -H * 0.74 * s ** 0.95 * open;
  return { x: cx + x * half, y: cy - y * half };
}
