import { EYE_LIB } from '../eye/eye-lib.js';

// GLSL for the intro. One full-screen quad, one fragment shader, four layers:
//
//   1. core     the 3D eye, staring back (always rendered underneath)
//   2. cipher   an "encrypted" matrix of flickering glyphs under frosted haze,
//               erased wherever the visitor has drawn (uMask) or once revealed
//   3. text     "DRAW TO DECRYPT", rendered to a 2D canvas and uploaded (uText)
//   4. burn     a noise-driven dissolve that eats the whole view from the edges
//               inward with an ember border; burned pixels are transparent, so
//               the real page underneath shows through
//
// Output is premultiplied alpha.

export const VERTEX = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// 2D simplex noise: Ashima Arts / Stefan Gustavson, MIT licence
// (https://github.com/ashima/webgl-noise).
export const SIMPLEX = `
vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m; m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
`;

export const FRAGMENT = `
precision highp float;
varying vec2 vUv;
uniform vec2 uRes;          // canvas size in pixels
uniform float uTime;        // seconds
uniform float uDpr;         // device pixel ratio used for the canvas
uniform sampler2D uMask;    // white where the visitor has drawn
uniform sampler2D uText;    // "DRAW TO DECRYPT" (alpha)
uniform float uReveal;      // 0 encrypted .. 1 fully decrypted
uniform float uBurn;        // 0 intact .. 1 fully burned away
uniform float uHold;        // 0..1 hold-to-burn progress (heats the eye)
uniform vec2 uShake;        // eye shake / nudge offset, CSS px
uniform vec2 uPointer;      // pointer in uv space

${SIMPLEX}

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

const vec3 ASH = vec3(0.078, 0.071, 0.063);
const vec3 EMBER = vec3(1.0, 0.42, 0.17);
const vec3 AMBER = vec3(1.0, 0.70, 0.32);
const vec3 WHITE_HOT = vec3(1.0, 0.93, 0.80);
const vec3 COOL = vec3(0.35, 0.62, 0.70);

${EYE_LIB}

// The eye: the same 3D eyeball as the home page (EYE_LIB), staring back at you.
// Holding heats it: an ember trace runs round the lids, the pupil tightens,
// the iris glyphs flicker and its edges start to char.
vec3 core(vec2 uv) {
  vec2 css = uRes / uDpr;
  vec2 px = uv * css;
  vec2 center = css * 0.5 + uShake;
  float eyeHalf = min(css.x * 0.30, css.y * 0.34);
  vec2 q = (px - center) / eyeHalf;
  float e = 1.6 / eyeHalf;
  float t = uTime;

  vec3 col = ASH;
  // Slow smoke and a warm halo that grows with the heat.
  vec2 p = (uv - 0.5) * vec2(css.x / css.y, 1.0);
  float n = snoise(p * 3.0 + vec2(t * 0.12, -t * 0.09));
  col += vec3(0.45, 0.18, 0.07) * max(n, 0.0) * 0.07;
  float halo = exp(-dot(q * vec2(0.5, 0.95), q * vec2(0.5, 0.95)) * 1.2);
  col += EMBER * halo * (0.09 + 0.22 * uHold);
  col += COOL * exp(-dot(p, p) * 2.2) * 0.025;                 // cool depth behind the warm eye

  // Looks at the pointer.
  vec2 ptr = uPointer * css;
  vec2 look = clamp((ptr - center) / (eyeHalf * 2.5), -1.0, 1.0) * (1.0 - uHold * 0.7);
  float breathe = 0.04 * sin(t * 1.3);
  eyeComposite(col, q, e, 0.92 + breathe - uHold * 0.12, mix(0.55, 0.12, uHold), uHold * 0.85, 0.0,
               uHold * 0.32, look, vec2(0.0), t * 0.18, t, uHold);

  col *= smoothstep(1.35, 0.35, length(p));                    // vignette
  return col;
}

vec3 cipher(vec2 uv) {
  vec2 px = uv * uRes / uDpr;                 // CSS pixels
  vec2 cellSize = vec2(13.0, 20.0);
  vec2 cell = floor(px / cellSize);
  vec2 f = fract(px / cellSize);
  float tick = floor(uTime * 9.0 + hash(cell) * 30.0);
  vec2 g = floor(f * vec2(5.0, 7.0));          // 5x7 glyph grid
  float bit = step(0.52, hash(cell * 13.7 + g * 1.31 + tick));
  float inGlyph = step(0.14, f.x) * step(f.x, 0.86) * step(0.12, f.y) * step(f.y, 0.88);
  float present = step(0.42, hash(cell + floor(tick * 0.25)));
  float glyph = bit * inGlyph * present;
  float aspect = uRes.x / uRes.y;
  float haze = snoise(uv * vec2(aspect, 1.0) * 5.0 + uTime * 0.07) * 0.5 + 0.5;
  vec3 col = mix(vec3(0.055, 0.05, 0.046), vec3(0.11, 0.095, 0.085), haze); // frosted glass
  col += vec3(0.62, 0.30, 0.14) * glyph * 0.30;
  return col;
}

void main() {
  vec2 uv = vUv;
  vec3 col = core(uv);

  // Encrypted layer: erased by the drawn mask, or all at once by uReveal.
  float drawn = texture2D(uMask, vec2(uv.x, 1.0 - uv.y)).r;
  float cover = (1.0 - smoothstep(0.15, 0.85, drawn)) * (1.0 - uReveal);
  vec3 enc = cipher(uv);
  float txt = texture2D(uText, vec2(uv.x, 1.0 - uv.y)).a;
  enc = mix(enc, vec3(0.96, 0.92, 0.86), txt * 0.92);
  // Glowing edge where the frost is being wiped.
  float wipeEdge = smoothstep(0.1, 0.5, drawn) * (1.0 - smoothstep(0.5, 0.9, drawn)) * (1.0 - uReveal);
  col = mix(col, enc, cover);
  col += EMBER * wipeEdge * 0.35;

  // Burn: lower "field" burns first. Edges are low, so it moves inward.
  float aspect = uRes.x / uRes.y;
  float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float n1 = snoise(uv * vec2(aspect, 1.0) * 2.6) * 0.5 + 0.5;
  float n2 = snoise(uv * vec2(aspect, 1.0) * 9.0 + 7.0) * 0.5 + 0.5;
  float field = edge * 1.5 + n1 * 0.32 + n2 * 0.07;
  float threshold = uBurn * 1.25 - 0.02;
  float d = field - threshold;                     // < 0 burned, > 0 intact
  float alive = smoothstep(-0.004, 0.006, d);
  float ember = exp(-max(d, 0.0) * 55.0) * step(-0.004, d) * step(0.0001, uBurn);
  float charred = smoothstep(0.08, 0.0, d) * step(0.0001, uBurn);
  col = mix(col, col * 0.25, charred * 0.8);        // darkened band behind the flame
  vec3 flame = mix(EMBER, mix(AMBER, WHITE_HOT, smoothstep(0.6, 1.0, ember)), ember);
  col = mix(col, flame * 1.35, ember);

  float alpha = clamp(max(alive, ember * 0.95), 0.0, 1.0);
  gl_FragColor = vec4(col * alpha, alpha);
}
`;
