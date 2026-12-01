// GLSL: the eye, as one function both shaders include (the home page's
// scroll eye and the intro). Plain strings, no imports, so either shader
// module can include it without a circular import.

// The eye itself, shared by the home page's scroll eye and the intro. The host
// shader must define hash(), snoise(), ASH, EMBER, AMBER and WHITE_HOT.
// q: position in eye units (x -1..1 across the eye); e: antialiasing width.
export const EYE_LIB = `
const float EYE_TAU = 6.2831853;
const float EYE_H = 0.56;     // eye height relative to its half-width
const float EYE_IR = 0.40;    // iris radius in eye units
const vec3 EYE_COOL = vec3(0.37, 0.84, 0.81); // cool rim light: the complement of ember

float eyeBar(vec2 p, vec2 c, vec2 extent) {
  vec2 d = abs(p - c) - extent;
  return 1.0 - step(0.0, max(d.x, d.y));
}

void eyeComposite(inout vec3 col, vec2 q, float e, float open, float pupilAmt, float scramble,
                  float glint, float burnAmt, vec2 look, vec2 gaze, float chapter, float time, float trace) {
  // ---- lids --------------------------------------------------------------------------
  float s = clamp(1.0 - q.x * q.x, 0.0, 1.0);
  float upper = EYE_H * pow(s, 0.85) * open;
  float lower = -EYE_H * 0.74 * pow(s, 0.95) * open;
  float inside = smoothstep(-e, e, upper - q.y) * smoothstep(-e, e, q.y - lower) * smoothstep(-e, e, 1.0 - abs(q.x));

  // ---- eyeball: a lit sphere, ray-traced -----------------------------------------------
  // Camera on +z looking at a unit sphere; the lid opening shows its front.
  vec3 ro = vec3(0.0, 0.0, 3.6);
  vec3 rd = normalize(vec3(q * 0.93, -3.6));
  float bq = dot(ro, rd);
  float hq = bq * bq - (dot(ro, ro) - 1.0);
  float onBall = smoothstep(0.0, 0.02, hq);
  vec3 n = normalize(ro + rd * (-bq - sqrt(max(hq, 0.0))));

  // Eye axis: yaw/pitch from the chapter's look plus the pointer.
  float awake = smoothstep(0.2, 0.8, open);
  vec2 turn = (look * vec2(0.42, 0.30) + gaze * vec2(0.30, 0.18)) * awake;
  vec3 axis = normalize(vec3(sin(turn.x) * cos(turn.y), sin(turn.y), cos(turn.x) * cos(turn.y)));
  vec3 tx = normalize(cross(vec3(0.0, 1.0, 0.0), axis));
  vec3 ty = cross(axis, tx);
  float facing = dot(n, axis);
  vec2 d = vec2(dot(n, tx), dot(n, ty)) * step(0.0, facing); // iris-plane coords
  float r = length(d) / EYE_IR;
  float a = atan(d.y, d.x);

  // Light: warm key from the upper left, ember bounce from below.
  vec3 L = normalize(vec3(-0.45, 0.65, 0.75));
  float diff = max(dot(n, L), 0.0);
  float fres = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
  vec3 eye = vec3(0.17, 0.13, 0.105) * (0.32 + 0.78 * diff);          // warm dark sclera
  eye += EMBER * 0.10 * max(-n.y, 0.0);                                // warm bounce from below
  float rimSide = pow(max(dot(n, normalize(vec3(0.85, 0.15, 0.35))), 0.0), 3.0);
  eye += EYE_COOL * (0.16 * rimSide + 0.07 * fres);                     // cool rim from the right
  eye *= 0.5 + 0.5 * smoothstep(0.0, 0.3, upper - q.y);                // lid shadow
  eye *= 0.7 + 0.3 * smoothstep(0.0, 0.12, q.y - lower);

  if (r < 1.0 && facing > 0.0) {
    float spin = chapter * 0.9;
    float fib = snoise(vec2(a * 3.0 + spin, r * 5.0)) * 0.5 + 0.5;
    vec3 iris = mix(EMBER * 0.42, AMBER * 0.95, fib * 0.65 + 0.35 * (1.0 - r));
    // Ring of cipher glyphs, turning with scroll; flickers when scrambled.
    float ring = (r - 0.52) / 0.36;
    if (ring > 0.0 && ring < 1.0) {
      float N = 30.0;
      float u = (a / EYE_TAU + 0.5) * N + spin * 2.0;
      vec2 gc = vec2(floor(u), floor(ring * 2.0));
      vec2 gf = vec2(fract(u), fract(ring * 2.0));
      vec2 gg = floor(gf * vec2(3.0, 5.0));
      float key = floor(time * 14.0) * step(0.02, scramble);
      float on = step(0.5, hash(gc * 3.7 + gg * 1.9 + key * (0.3 + scramble)));
      float cellIn = step(0.18, gf.x) * step(gf.x, 0.82) * step(0.12, gf.y) * step(gf.y, 0.88);
      iris += AMBER * on * cellIn * (0.28 + 0.5 * scramble);
    }
    iris = mix(iris, vec3(0.03, 0.02, 0.015), smoothstep(0.84, 1.0, r));   // limbal ring
    float pr = mix(0.2, 0.44, pupilAmt);
    float pupil = 1.0 - smoothstep(pr - 0.01, pr + 0.03, r);
    iris = mix(iris, vec3(0.012, 0.01, 0.009), pupil);
    iris += EMBER * exp(-abs(r - pr) * 38.0) * 0.35;
    // '#' glint inside the pupil.
    vec2 hp = (d / EYE_IR) / pr;
    hp.x -= hp.y * 0.22;
    float hashMark = max(max(eyeBar(hp, vec2(-0.26, 0.0), vec2(0.08, 0.58)), eyeBar(hp, vec2(0.26, 0.0), vec2(0.08, 0.58))),
                         max(eyeBar(hp, vec2(0.0, 0.24), vec2(0.6, 0.08)), eyeBar(hp, vec2(0.0, -0.24), vec2(0.6, 0.08))));
    iris = mix(iris, AMBER * 1.5, hashMark * glint * pupil);
    iris *= 0.55 + 0.6 * diff;                                          // lit like the ball
    float edge = e / EYE_IR * 2.0 / max(facing, 0.2);                       // foreshortened edge
    eye = mix(eye, iris, 1.0 - smoothstep(1.0 - edge, 1.0, r));
  }

  // Cornea: a glossy bulge over the iris catches the light; it slides as the eye turns.
  // Off the cornea the wet sclera gives only a small, faint glint.
  float cornea = smoothstep(1.35, 0.75, r) * step(0.0, facing);
  vec3 cn = normalize(n + axis * 0.35 * cornea);
  vec3 refl = reflect(rd, cn);
  float spec = pow(max(dot(refl, L), 0.0), mix(700.0, 90.0, cornea)) * mix(0.18, 0.85, cornea);
  float spec2 = pow(max(dot(refl, normalize(vec3(0.55, 0.2, 0.8))), 0.0), 260.0) * 0.35 * cornea;
  eye += WHITE_HOT * (spec + spec2) * awake;
  eye = mix(vec3(0.02, 0.016, 0.013), eye, onBall);

  // ---- burn: from the eye's edges inward -------------------------------------------
  float n1 = snoise(q * 2.4) * 0.5 + 0.5;
  float n2 = snoise(q * 7.0 + 3.1) * 0.5 + 0.5;
  float field = (1.15 - length(q * vec2(1.0, 1.7))) + n1 * 0.35 + n2 * 0.08;
  float th = burnAmt * 1.7 - 0.05;
  float dd = field - th;
  float burned = 1.0 - smoothstep(-0.005, 0.01, dd);
  float ember = exp(-max(dd, 0.0) * 32.0) * step(-0.01, dd) * step(0.001, burnAmt);
  eye = mix(eye, ASH * 0.6, burned);
  eye = mix(eye, mix(EMBER, mix(AMBER, WHITE_HOT, smoothstep(0.6, 1.0, ember)), ember), ember);

  col = mix(col, eye, inside);

  // ---- lash line: glowing lid edges; a seam when closed -----------------------------
  float lashU = exp(-abs(upper - q.y) * 70.0) * (1.0 - smoothstep(0.7, 1.02, abs(q.x)));
  float lashL = exp(-abs(q.y - lower) * 90.0) * (1.0 - smoothstep(0.75, 1.02, abs(q.x))) * 0.45;
  float glow = (lashU + lashL) * (0.45 + 0.4 * (1.0 - open)) * (1.0 - burnAmt * 0.5);
  col += EMBER * glow;
  // Hold progress (intro): an ember trace runs along the upper lid, left to
  // right, then back along the lower lid; its front burns white-hot.
  if (trace > 0.0) {
    float sU = (q.x + 1.0) * 0.25;            // 0..0.5 along the upper lid
    float sL = 0.5 + (1.0 - q.x) * 0.25;      // 0.5..1 back along the lower lid
    float litU = smoothstep(sU - 0.004, sU + 0.004, trace);
    float litL = smoothstep(sL - 0.004, sL + 0.004, trace);
    float front = exp(-abs(sU - trace) * 90.0) * lashU + exp(-abs(sL - trace) * 90.0) * lashL * 2.2;
    float lineU = exp(-abs(upper - q.y) * 140.0) * (1.0 - smoothstep(0.9, 1.02, abs(q.x)));
    float lineL = exp(-abs(q.y - lower) * 140.0) * (1.0 - smoothstep(0.9, 1.02, abs(q.x)));
    col += mix(EMBER, AMBER, 0.5) * (lineU * litU + lineL * litL) * 1.3;
    col += WHITE_HOT * front * 1.6;
  }
  float seam = exp(-abs(q.y) * 26.0) * s * (1.0 - smoothstep(0.0, 0.35, open));
  col += mix(EMBER, AMBER, 0.4) * seam * 0.55;

}
`;
