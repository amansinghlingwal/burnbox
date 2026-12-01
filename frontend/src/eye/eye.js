// The home page's scroll eye: one fixed full-viewport WebGL canvas.
//
// Scroll -> continuous chapter number (sections marked [data-chapter]) ->
// eye state (eye-state.js) -> shader uniforms. It also follows the pointer and
// blinks now and then when scrolling stops.
//
// Performance (same rules as before):
// - GPU resources are created once; events only update numbers.
// - Frames are drawn only while something is still moving (smoothed scroll,
//   gaze, a blink). An idle page renders nothing.
// - Paused while the tab is hidden, the canvas is off-screen, or the intro
//   covers the page. Backing store capped at DPR 1.5 x 0.6.
//
// Returns null (plain CSS background + static eye) if WebGL is unavailable.

import { canvasPixelRatio, smoothToward } from '../bg/progress.js';
import { createProgram, fullScreenQuad, getContext } from '../intro/gl.js';
import { EYE_FRAGMENT, EYE_VERTEX } from './eye-shader.js';
import { blinkAmount, chapterAt, eyeStateAt, gazeToward, layoutFor } from './eye-state.js';

const UNIFORMS = ['uView', 'uCss', 'uCenter', 'uHalf', 'uTime', 'uChapter', 'uOpen', 'uPupil', 'uScramble', 'uGlint', 'uBurn', 'uGaze', 'uLook'];

export function startEye({ doc = document, win = window } = {}) {
  const canvas = doc.createElement('canvas');
  canvas.className = 'eye-gl';
  canvas.setAttribute('aria-hidden', 'true');

  const gl = getContext(canvas);
  if (!gl) return null;
  let program;
  try {
    program = createProgram(gl, EYE_VERTEX, EYE_FRAGMENT);
  } catch {
    return null;
  }

  // ---- GPU resources: once -------------------------------------------------------
  gl.useProgram(program);
  fullScreenQuad(gl, program);
  const U = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(program, n)]));

  doc.body.prepend(canvas);
  doc.body.classList.add('has-bg-gl', 'has-eye');

  // ---- state ---------------------------------------------------------------------------
  let ratio = 1;
  let sections = [];
  let targetChapter = 0;
  let chapter = 0;
  let pointer = null;
  const gaze = { x: 0, y: 0 };
  let blinkStart = -1;
  let blinkTimer = 0;
  let dirty = true;
  let frame = 0;
  let last = 0;
  let visible = doc.visibilityState !== 'hidden';
  let onScreen = true;
  let covered = doc.body.classList.contains('intro-active');
  const t0 = performance.now();

  const paused = () => !visible || !onScreen || covered;
  const setFlag = () => { canvas.dataset.running = String(!paused()); };

  function measure() {
    sections = [...doc.querySelectorAll('section[data-chapter]')].map((el) => ({ top: el.offsetTop, height: el.offsetHeight }));
    targetChapter = chapterAt(win.scrollY + win.innerHeight / 2, sections);
  }

  function resize() {
    ratio = canvasPixelRatio(win.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(win.innerWidth * ratio));
    const hgt = Math.max(1, Math.round(win.innerHeight * ratio));
    if (canvas.width !== w || canvas.height !== hgt) {
      canvas.width = w;
      canvas.height = hgt;
      gl.viewport(0, 0, w, hgt);
    }
    measure();
    dirty = true;
    request();
  }

  function geometry(state) {
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const s = layoutFor(state, vw / vh);
    const half = s.size * Math.min(vw, vh);
    return { s, vw, vh, half, cx: s.x * vw, cyTop: s.y * vh };
  }

  function draw(now) {
    const state = eyeStateAt(chapter);
    const { s, vw, vh, half, cx, cyTop } = geometry(state);
    const blink = blinkStart >= 0 ? blinkAmount(now - blinkStart) : 0;
    gl.uniform2f(U.uView, vw, vh);
    gl.uniform1f(U.uCss, ratio);
    gl.uniform2f(U.uCenter, cx, vh - cyTop);
    gl.uniform1f(U.uHalf, half);
    gl.uniform1f(U.uTime, (now - t0) / 1000);
    gl.uniform1f(U.uChapter, chapter);
    gl.uniform1f(U.uOpen, s.open * (1 - blink));
    gl.uniform1f(U.uPupil, s.pupil);
    gl.uniform1f(U.uScramble, s.scramble);
    gl.uniform1f(U.uGlint, s.glint);
    gl.uniform1f(U.uBurn, s.burn);
    gl.uniform2f(U.uGaze, gaze.x, gaze.y);
    gl.uniform2f(U.uLook, s.lookX, s.lookY);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    canvas.dataset.eyeChapter = chapter.toFixed(2);
    canvas.dataset.open = (s.open * (1 - blink)).toFixed(2);
    canvas.dataset.frames = String(Number(canvas.dataset.frames || 0) + 1);
    return s;
  }

  function tick(now) {
    frame = 0;
    if (paused()) return;
    const dt = last ? Math.min(now - last, 100) : 16;
    last = now;

    const nextChapter = smoothToward(chapter, targetChapter, dt, { halfLifeMs: 110, epsilon: 0.0008 });
    const state = eyeStateAt(nextChapter);
    const { cx, cyTop, half } = geometry(state);
    const g = gazeToward(pointer, { x: cx, y: cyTop }, half);
    const gx = smoothToward(gaze.x, g.x, dt, { halfLifeMs: 140, epsilon: 0.002 });
    const gy = smoothToward(gaze.y, g.y, dt, { halfLifeMs: 140, epsilon: 0.002 });
    const blinking = blinkStart >= 0 && now - blinkStart < 200;
    if (blinkStart >= 0 && !blinking) blinkStart = -1;

    const moving = nextChapter !== chapter || gx !== gaze.x || gy !== gaze.y;
    chapter = nextChapter;
    gaze.x = gx;
    gaze.y = gy;
    if (moving || blinking || dirty) {
      dirty = false;
      draw(now);
    }
    if (moving || blinking) request();
    else {
      last = 0;
      scheduleBlink();
    }
  }

  function request() {
    if (!frame && !paused()) frame = win.requestAnimationFrame(tick);
  }

  // Blink now and then while the eye is open and the page is still.
  function scheduleBlink() {
    win.clearTimeout(blinkTimer);
    blinkTimer = win.setTimeout(() => {
      if (paused() || eyeStateAt(chapter).open < 0.6 || eyeStateAt(chapter).burn > 0.05) return scheduleBlink();
      blinkStart = performance.now();
      request();
    }, 3500 + Math.random() * 3500);
  }

  // ---- inputs ---------------------------------------------------------------------------
  const onScroll = () => {
    targetChapter = chapterAt(win.scrollY + win.innerHeight / 2, sections);
    request();
  };
  win.addEventListener('scroll', onScroll, { passive: true });

  const onPointer = (e) => {
    if (e.pointerType === 'touch') return; // on touch the eye looks ahead
    pointer = { x: e.clientX, y: e.clientY };
    request();
  };
  const onLeave = () => {
    pointer = null;
    request();
  };
  win.addEventListener('pointermove', onPointer, { passive: true });
  doc.documentElement.addEventListener('pointerleave', onLeave);

  const onVisibility = () => {
    visible = doc.visibilityState !== 'hidden';
    setFlag();
    if (visible) {
      dirty = true;
      request();
    }
  };
  doc.addEventListener('visibilitychange', onVisibility);

  const io = typeof win.IntersectionObserver === 'function'
    ? new win.IntersectionObserver((entries) => {
      onScreen = entries.some((en) => en.isIntersecting);
      setFlag();
      if (onScreen) {
        dirty = true;
        request();
      }
    })
    : null;
  io?.observe(canvas);

  const mo = new win.MutationObserver(() => {
    const was = covered;
    covered = doc.body.classList.contains('intro-active');
    setFlag();
    if (was && !covered) {
      measure();
      dirty = true;
      request();
    }
  });
  mo.observe(doc.body, { attributes: true, attributeFilter: ['class'] });

  const ro = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => { measure(); request(); }) : null;
  ro?.observe(doc.body);

  let resizeFrame = 0;
  const onResize = () => {
    if (resizeFrame) return;
    resizeFrame = win.requestAnimationFrame(() => {
      resizeFrame = 0;
      resize();
    });
  };
  win.addEventListener('resize', onResize);

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    destroy();
    doc.body.dataset.bg = 'static';
  });

  function destroy() {
    if (frame) win.cancelAnimationFrame(frame);
    win.clearTimeout(blinkTimer);
    win.removeEventListener('scroll', onScroll);
    win.removeEventListener('pointermove', onPointer);
    doc.documentElement.removeEventListener('pointerleave', onLeave);
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('resize', onResize);
    io?.disconnect();
    mo.disconnect();
    ro?.disconnect();
    canvas.remove();
    doc.body.classList.remove('has-bg-gl', 'has-eye');
  }

  setFlag();
  resize();
  chapter = targetChapter;
  return {
    canvas,
    destroy,
    /** For tests and debugging: blink now. */
    blink() {
      blinkStart = performance.now();
      request();
    },
  };
}
