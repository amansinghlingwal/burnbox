// GLSL for the home page's scroll eye. Bundled JS strings, never inline in
// HTML, so the CSP (script-src 'self') is unaffected.
//
// One fragment shader draws everything in "eye space": q = (pixel - centre) /
// half-width, so q.x runs -1..1 across the eye.
//   - lids: two arcs whose height follows uOpen (0 closed .. 1 open)
//   - eyeball: a ray-traced, lit sphere seen through the lids. It turns in 3D
//     (uLook: toward the chapter's copy, plus the pointer), so the iris
//     foreshortens and the glossy highlight slides across the cornea.
//   - iris: ember/amber fibres, a ring of cipher glyphs that turns with
//     scroll and flickers into noise with uScramble
//   - pupil: size from uPupil; a '#' glint lights up with uGlint
//   - burn: noise threshold eating the eye from its edges inward (uBurn)
//   - background: the page colour with a faint glyph lattice and warm glow
// Dark by design: outside the eye it stays close to the page background.

import { SIMPLEX } from '../intro/shaders.js';
import { EYE_LIB } from './eye-lib.js';

export { EYE_LIB };

export const EYE_VERTEX = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

export const EYE_FRAGMENT = `
precision mediump float;
uniform vec2 uView;      // viewport in CSS px
uniform float uCss;      // drawing-buffer px per CSS px
uniform vec2 uCenter;    // eye centre, CSS px, origin bottom-left
uniform float uHalf;     // eye half-width, CSS px
uniform float uTime;
uniform float uChapter;  // continuous chapter number (parallax for the lattice)
uniform float uOpen;
uniform float uPupil;
uniform float uScramble;
uniform float uGlint;
uniform float uBurn;
uniform vec2 uGaze;      // pointer, -1..1
uniform vec2 uLook;      // where the chapter looks (toward its copy), -1..1

${SIMPLEX}

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

const vec3 ASH = vec3(0.078, 0.071, 0.063);
const vec3 EMBER = vec3(1.0, 0.42, 0.17);
const vec3 AMBER = vec3(1.0, 0.70, 0.32);
const vec3 WHITE_HOT = vec3(1.0, 0.93, 0.80);
${EYE_LIB}

void main() {
  vec2 px = gl_FragCoord.xy / uCss;
  vec2 q = (px - uCenter) / uHalf;
  float e = 1.6 / uHalf;                          // ~1.5 px antialiasing in eye units

  // ---- background: page colour, faint lattice, warm glow around the eye ----------
  vec2 cell = floor((px + vec2(0.0, uChapter * 140.0)) / vec2(18.0, 26.0));
  vec2 f = fract((px + vec2(0.0, uChapter * 140.0)) / vec2(18.0, 26.0));
  vec2 g5 = floor(f * vec2(5.0, 7.0));
  float glyph = step(0.55, hash(cell * 7.3 + g5 * 1.7)) * step(0.18, f.x) * step(f.x, 0.82)
              * step(0.14, f.y) * step(f.y, 0.86) * step(0.8, hash(cell + 0.37));
  vec2 uvv = px / uView;
  float flow = snoise(uvv * 2.0 + vec2(0.0, uChapter * 0.35)) * 0.5 + 0.5;
  vec3 col = ASH + AMBER * glyph * 0.04 * smoothstep(0.4, 0.9, flow);
  col += vec3(0.010, 0.030, 0.034) * smoothstep(0.2, 1.0, uvv.y) * (1.0 - uvv.x * 0.6); // cool depth, top
  float halo = exp(-dot(q * vec2(0.55, 1.0), q * vec2(0.55, 1.0)) * 1.4);
  col += EMBER * halo * (0.035 + 0.07 * uOpen) * (1.0 - uBurn * 0.6);

  eyeComposite(col, q, e, uOpen, uPupil, uScramble, uGlint, uBurn, uLook, uGaze, uChapter, uTime, 0.0);

  gl_FragColor = vec4(col, 1.0);
}
`;
