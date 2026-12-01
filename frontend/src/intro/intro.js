// The home-page intro: draw to decrypt -> hold to burn -> burn dissolve.
//
// A full-screen dialog over the real home page. The page underneath is inert
// while it runs and is revealed by the burn shader. Skip (button or Escape)
// is always available; keyboard users can press Enter to decrypt and hold
// Space to burn. Nothing here touches crypto or the network.

import { gsap } from 'gsap';
import { h } from '../dom.js';
import { canvasTexture, createProgram, fullScreenQuad, getContext } from './gl.js';
import { createMask } from './mask.js';
import { FRAGMENT, VERTEX } from './shaders.js';
import { rememberIntroSeen } from './should-show.js';
import { createFrameMeter, nextQuality } from './quality.js';
import { REVEAL_AT, TIMINGS } from './timings.js';
import { introEyeGeometry, traceFront } from './eye-geometry.js';

export function startIntro({ doc = document, win = window } = {}) {
  const page = [doc.querySelector('.site-header'), doc.querySelector('#app'), doc.querySelector('.site-footer'), doc.querySelector('.dock')].filter(Boolean);

  // ---- DOM ------------------------------------------------------------------
  const glCanvas = h('canvas', { class: 'intro-gl', 'aria-hidden': 'true' });
  const sparkCanvas = h('canvas', { class: 'intro-sparks', 'aria-hidden': 'true' });

  const stateBadge = h('span', { class: 'tele', text: 'STATE: ENCRYPTED' });
  const coverBadge = h('span', { class: 'tele', text: 'CLEARED 0%' });
  const neverBox = h('input', { type: 'checkbox', id: 'intro-never' });
  const skipBtn = h('button', { type: 'button', class: 'intro-skip-btn', text: 'Skip intro' });

  const keyBtn = h('button', { type: 'button', class: 'intro-key', text: 'or press Enter to decrypt' });
  const hint = h(
    'p',
    { class: 'intro-hint', id: 'intro-hint' },
    h('span', { text: 'Drag across the screen to wipe the encryption ' }),
    keyBtn,
  );

  // The eye is drawn by the shader; this is the button over it that you hold.
  const ring = h(
    'button',
    { type: 'button', class: 'burn-ring', hidden: true, 'aria-describedby': 'burn-help', 'data-progress': '0' },
    h('span', { class: 'ring-label', text: 'Hold to burn' }),
  );
  const burnHelp = h('p', { class: 'intro-hint', id: 'burn-help', hidden: true, text: 'Press and hold the eye, or hold Space. Release to cancel.' });

  const overlay = h(
    'div',
    {
      class: 'intro',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'intro-title',
      'aria-describedby': 'intro-hint',
      'data-state': 'encrypted',
    },
    glCanvas,
    sparkCanvas,
    h(
      'div',
      { class: 'intro-bar' },
      h('div', { class: 'tele-row', 'aria-hidden': 'true' }, h('span', { class: 'tele', text: 'AES-256-GCM' }), stateBadge, coverBadge),
      h(
        'div',
        { class: 'intro-skip' },
        h('label', { class: 'intro-never', for: 'intro-never' }, neverBox, h('span', { text: "Don't show again" })),
        skipBtn,
      ),
    ),
    h('h2', { id: 'intro-title', class: 'visually-hidden', text: 'burnbox intro: draw to decrypt, then hold to burn' }),
    ring,
    h('div', { class: 'intro-foot' }, hint, burnHelp),
  );

  // ---- WebGL ----------------------------------------------------------------
  const gl = getContext(glCanvas);
  let program;
  try {
    if (!gl) throw new Error('no webgl');
    program = createProgram(gl, VERTEX, FRAGMENT);
  } catch {
    return null; // fall back to the plain home page
  }

  for (const el of page) {
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
  }
  doc.body.classList.add('intro-active');
  doc.body.append(overlay);

  gl.useProgram(program);
  fullScreenQuad(gl, program);
  gl.disable(gl.DEPTH_TEST);
  const loc = (name) => gl.getUniformLocation(program, name);
  const U = {
    res: loc('uRes'), time: loc('uTime'), dpr: loc('uDpr'), mask: loc('uMask'), text: loc('uText'),
    reveal: loc('uReveal'), burn: loc('uBurn'), hold: loc('uHold'), pointer: loc('uPointer'), shake: loc('uShake'),
  };
  const u = { reveal: 0, burn: 0, hold: 0, px: 0.5, py: 0.5, sx: 0, sy: 0 };

  const mask = createMask(doc);
  const textCanvas = doc.createElement('canvas');
  const sparks = sparkCanvas.getContext('2d');
  let maskTex;
  let textTex;
  let dpr = 1;
  let cssW = 0;
  let cssH = 0;

  function drawText() {
    const ctx = textCanvas.getContext('2d');
    const scale = Math.min(dpr, 2);
    textCanvas.width = Math.round(cssW * scale);
    textCanvas.height = Math.round(cssH * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    const size = Math.max(34, Math.min(cssW * 0.095, 128));
    ctx.font = `400 ${size}px "Instrument Serif", Georgia, serif`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${-size * 0.01}px`;
    ctx.fillText('Draw to decrypt', cssW / 2, cssH / 2 - size * 0.15);
    ctx.font = `600 ${Math.max(11, size * 0.13)}px ui-monospace, "Cascadia Code", Consolas, monospace`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${size * 0.02}px`;
    ctx.fillText('CIPHERTEXT · 256-BIT KEY · #FRAGMENT ONLY', cssW / 2, cssH / 2 + size * 0.62);
  }

  // Render resolution multiplier; lowered automatically if frames are slow.
  let quality = 1;
  overlay.dataset.quality = '1';

  function resize() {
    dpr = Math.min(win.devicePixelRatio || 1, 1.5) * quality;
    cssW = win.innerWidth;
    cssH = win.innerHeight;
    for (const c of [glCanvas, sparkCanvas]) {
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
    }
    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    mask.resize(cssW, cssH);
    drawText();
    if (maskTex) maskTex.upload();
    if (textTex) textTex.upload();
  }
  resize();
  maskTex = canvasTexture(gl, 0, mask.canvas);
  textTex = canvasTexture(gl, 1, textCanvas);
  gl.uniform1i(U.mask, 0);
  gl.uniform1i(U.text, 1);
  // Redraw the text once the serif has loaded (it may arrive after first paint).
  doc.fonts?.load('400 64px "Instrument Serif"').then(() => {
    drawText();
    textTex.upload();
  }).catch(() => {});

  // ---- render loop ---------------------------------------------------------------
  const t0 = performance.now();
  const particles = [];
  let holding = false;
  let lastBuzz = 0;
  let holdPointer = 'mouse';

  const meter = createFrameMeter();

  function render() {
    // Weak GPU or software WebGL: render fewer pixels so input stays responsive.
    const avg = meter.tick(performance.now());
    if (avg !== null) {
      const q = nextQuality(avg, quality);
      if (q !== quality) {
        quality = q;
        overlay.dataset.quality = String(q);
        resize();
        meter.reset();
      }
    }
    if (mask.takeDirty()) maskTex.upload();
    gl.uniform2f(U.res, glCanvas.width, glCanvas.height);
    gl.uniform1f(U.time, (performance.now() - t0) / 1000);
    gl.uniform1f(U.dpr, dpr);
    gl.uniform1f(U.reveal, u.reveal);
    gl.uniform1f(U.burn, u.burn);
    gl.uniform1f(U.hold, u.hold);
    gl.uniform2f(U.pointer, u.px, u.py);
    gl.uniform2f(U.shake, u.sx, -u.sy);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    renderSparks();
    if (holding) shake();
  }
  gsap.ticker.add(render);

  // ---- 1. draw to decrypt ---------------------------------------------------------
  let lastCoverageCheck = 0;
  let trailingCheck = 0;
  function checkCoverage() {
    win.clearTimeout(trailingCheck);
    if (overlay.dataset.state !== 'encrypted') return;
    lastCoverageCheck = performance.now();
    const c = mask.coverage();
    overlay.dataset.coverage = c.toFixed(3);
    overlay.dataset.checks = String(Number(overlay.dataset.checks || 0) + 1);
    coverBadge.textContent = `CLEARED ${Math.min(100, Math.round((c / REVEAL_AT) * 60))}%`;
    if (c >= REVEAL_AT) reveal();
  }
  function onMove(e) {
    u.px = e.clientX / cssW;
    u.py = 1 - e.clientY / cssH;
    if (overlay.dataset.state !== 'encrypted') return;
    // Mouse and pen paint on hover; touch paints while dragging (pointermove only fires then).
    mask.paint(e.clientX, e.clientY);
    if (performance.now() - lastCoverageCheck > 120) {
      checkCoverage();
    } else {
      // Throttled. Measure again once the pointer stops, so a last quick stroke
      // that crosses 60% still opens it without having to move again.
      win.clearTimeout(trailingCheck);
      trailingCheck = win.setTimeout(checkCoverage, 150);
    }
  }
  function onLift() {
    mask.lift();
    checkCoverage();
  }
  overlay.addEventListener('pointermove', onMove);
  overlay.addEventListener('pointerleave', onLift);
  overlay.addEventListener('pointerup', onLift);

  function reveal() {
    if (overlay.dataset.state !== 'encrypted') return;
    overlay.dataset.state = 'revealed';
    stateBadge.textContent = 'STATE: DECRYPTED';
    coverBadge.textContent = 'KEY: VERIFIED';
    gsap.to(u, { reveal: 1, duration: TIMINGS.reveal, ease: 'power3.inOut' });
    hint.hidden = true;
    ring.hidden = false;
    burnHelp.hidden = false;
    overlay.setAttribute('aria-describedby', 'burn-help');
    gsap.fromTo(ring, { opacity: 0, scale: 0.85 }, { opacity: 1, scale: 1, duration: TIMINGS.ringIn, delay: TIMINGS.ringDelay, ease: 'back.out(1.6)' });
    gsap.fromTo(burnHelp, { opacity: 0 }, { opacity: 1, duration: 0.4, delay: TIMINGS.ringDelay + 0.15 });
    ring.focus({ preventScroll: true });
  }
  keyBtn.addEventListener('click', reveal);

  // ---- 2. hold to burn ------------------------------------------------------------
  let holdTween = null;
  function setRing() {
    ring.dataset.progress = u.hold.toFixed(3);
  }
  let pressedAt = 0;
  function startHold(pointerType = 'mouse') {
    if (overlay.dataset.state !== 'revealed' || holding) return;
    holding = true;
    pressedAt = performance.now();
    holdPointer = pointerType;
    ring.classList.add('is-holding');
    holdTween?.kill();
    holdTween = gsap.to(u, {
      hold: 1,
      duration: TIMINGS.hold * (1 - u.hold),
      ease: 'none',
      onUpdate: setRing,
      onComplete: () => {
        holding = false;
        ring.classList.remove('is-holding');
        buzz([14, 40, 26], true);
        burn();
      },
    });
  }
  function stopHold() {
    if (!holding) return;
    holding = false;
    ring.classList.remove('is-holding');
    holdTween?.kill();
    holdTween = gsap.to(u, { hold: 0, duration: 0.25 + u.hold * 0.4, ease: 'power2.out', onUpdate: setRing });
    gsap.to(u, { sx: 0, sy: 0, duration: 0.2 });
    // Released early: tell them it needs holding, so a click doesn't feel dead.
    if (performance.now() - pressedAt < TIMINGS.hold * 1000 * 0.6) nudge();
  }
  ring.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    ring.setPointerCapture?.(e.pointerId);
    startHold(e.pointerType);
  });
  ring.addEventListener('pointerup', stopHold);
  ring.addEventListener('pointercancel', stopHold);
  ring.addEventListener('lostpointercapture', stopHold);
  ring.addEventListener('contextmenu', (e) => e.preventDefault());
  ring.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
      e.preventDefault();
      startHold('keyboard');
    }
  });
  ring.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') stopHold();
  });
  ring.addEventListener('click', (e) => {
    e.preventDefault(); // a click is not a hold...
    if (overlay.dataset.state === 'revealed' && !holding && u.hold === 0) nudge(); // ...but say so
  });

  let nudgeTimer = 0;
  function nudge() {
    if (overlay.dataset.state !== 'revealed') return;
    burnHelp.textContent = `Keep holding. It takes about ${TIMINGS.hold < 1 ? 'a second' : `${TIMINGS.hold} seconds`}.`;
    burnHelp.classList.add('is-nudged');
    ring.dataset.nudged = 'true';
    gsap.fromTo(u, { sx: -9 }, { sx: 0, duration: 0.5, ease: 'elastic.out(1, 0.3)' }); // the eye flinches
    win.clearTimeout(nudgeTimer);
    nudgeTimer = win.setTimeout(() => burnHelp.classList.remove('is-nudged'), 1200);
  }

  function shake() {
    const amp = 0.4 + u.hold * 3.2; // the eye trembles more as it heats
    u.sx = (Math.random() - 0.5) * amp;
    u.sy = (Math.random() - 0.5) * amp;
    emitSparks(1 + Math.round(u.hold * 3));
    const now = performance.now();
    if (now - lastBuzz > 140) {
      lastBuzz = now;
      buzz(5);
    }
  }

  function buzz(pattern, force = false) {
    // "Haptic-style": real vibration only on touch devices that support it.
    if ((holdPointer === 'touch' || force) && typeof win.navigator.vibrate === 'function') {
      try {
        win.navigator.vibrate(pattern);
      } catch {
        /* ignore */
      }
    }
  }

  function emitSparks(n) {
    // From the trace's front as it runs round the lids.
    const front = traceFront(u.hold, introEyeGeometry(cssW, cssH));
    const along = u.hold < 0.5 ? 0 : Math.PI; // heading right on the upper lid, left on the lower
    for (let i = 0; i < n && particles.length < 220; i++) {
      const a = along + (u.hold < 0.5 ? -0.6 : 0.6) + (Math.random() - 0.5) * 0.9;
      const speed = 60 + Math.random() * 160 * (0.5 + u.hold);
      particles.push({
        x: front.x,
        y: front.y,
        vx: Math.cos(a) * speed + (Math.random() - 0.5) * 40,
        vy: Math.sin(a) * speed - 30,
        life: 0,
        max: 0.4 + Math.random() * 0.5,
      });
    }
  }

  let lastSparkTime = performance.now();
  function renderSparks() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastSparkTime) / 1000);
    lastSparkTime = now;
    sparks.setTransform(dpr, 0, 0, dpr, 0, 0);
    sparks.clearRect(0, 0, cssW, cssH);
    sparks.globalCompositeOperation = 'lighter';
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.max) {
        particles.splice(i, 1);
        continue;
      }
      p.vy += 260 * dt; // gravity
      p.vx *= 0.985;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const k = 1 - p.life / p.max;
      sparks.fillStyle = `rgba(255, ${Math.round(120 + 110 * k)}, ${Math.round(40 + 60 * k)}, ${k})`;
      sparks.beginPath();
      sparks.arc(p.x, p.y, 1.2 + 2.4 * k, 0, Math.PI * 2);
      sparks.fill();
    }
  }

  // ---- 3. burn dissolve ---------------------------------------------------------------
  function burn() {
    if (overlay.dataset.state === 'burning' || overlay.dataset.state === 'done') return;
    overlay.dataset.state = 'burning';
    stateBadge.textContent = 'STATE: BURNING';
    coverBadge.textContent = 'VIEWS LEFT: 0';
    gsap.to([ring, burnHelp], { autoAlpha: 0, scale: 0.9, duration: 0.35 });
    // The page comes back to life under the burn.
    unlockPage();
    gsap.to(u, { burn: 1, duration: TIMINGS.burn, ease: 'power2.in', onComplete: () => finish() });
    // Backstop: if animation frames stall (slow GPU, throttled or hidden tab),
    // finish anyway rather than leave the page under a half-burned overlay.
    win.setTimeout(() => finish(), (TIMINGS.burn + 1.5) * 1000);
  }

  // ---- exit ----------------------------------------------------------------------------
  function unlockPage() {
    for (const el of page) {
      el.removeAttribute('inert');
      el.removeAttribute('aria-hidden');
    }
    doc.body.classList.remove('intro-active');
  }

  let finished = false;
  function finish({ focusTitle = true } = {}) {
    if (finished) return;
    finished = true;
    overlay.dataset.state = 'done';
    rememberIntroSeen(win, { never: neverBox.checked });
    gsap.ticker.remove(render);
    gsap.killTweensOf(u);
    win.clearTimeout(trailingCheck);
    win.clearTimeout(nudgeTimer);
    win.removeEventListener('resize', resize);
    doc.removeEventListener('keydown', onKey, true);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    overlay.remove();
    unlockPage();
    if (focusTitle) {
      const title = doc.getElementById('hero-title');
      if (title) {
        title.setAttribute('tabindex', '-1');
        title.focus({ preventScroll: true });
      }
    }
  }

  function skip() {
    if (finished) return;
    overlay.dataset.state = 'done';
    gsap.to(overlay, { autoAlpha: 0, duration: 0.35, ease: 'power1.out', onComplete: () => finish() });
    // GSAP runs on requestAnimationFrame, which browsers pause in background
    // tabs. Skipping must never depend on that, so finish on a timer too.
    win.setTimeout(() => finish(), 400);
  }
  skipBtn.addEventListener('click', skip);
  glCanvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    finish();
  });

  function onKey(e) {
    if (finished) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      skip();
    } else if (e.key === 'Enter' && overlay.dataset.state === 'encrypted' && e.target === doc.body) {
      reveal();
    } else if (e.key === 'Tab') {
      // Keep focus inside the dialog.
      const items = [...overlay.querySelectorAll('button, input')].filter((el) => !el.hidden && el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && doc.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && doc.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (!overlay.contains(doc.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  }
  doc.addEventListener('keydown', onKey, true);
  win.addEventListener('resize', resize);

  // Entrance.
  // Opacity only (not autoAlpha): visibility:hidden would make the buttons
  // unfocusable during the fade, and focus must land on them immediately.
  gsap.fromTo(overlay.querySelectorAll('.intro-bar, .intro-foot'), { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: TIMINGS.entrance, delay: TIMINGS.entranceDelay, stagger: 0.1 });
  keyBtn.focus({ preventScroll: true });

  return { overlay, reveal, burn, skip, finish };
}
