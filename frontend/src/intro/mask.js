// The "draw to decrypt" mask: an offscreen canvas the visitor paints white by
// moving the pointer. It is uploaded as a texture; the shader erases the
// encrypted layer wherever it is white. Coverage is measured on a tiny copy.

import { BRUSH_FRACTION, BRUSH_MIN_RADIUS, BRUSH_SPACING, BRUSH_STOPS } from './timings.js';

/** Fraction (0..1) of pixels whose red channel is at or above `threshold`. */
export function coverageOf(rgba, threshold = 128) {
  let on = 0;
  const pixels = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i] >= threshold) on++;
  return pixels ? on / pixels : 0;
}

/** Points between (x0,y0) and (x1,y1) spaced at most `step` apart (excluding the start). */
export function interpolate(x0, y0, x1, y1, step) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(1, Math.ceil(dist / step));
  const out = [];
  for (let i = 1; i <= n; i++) out.push([x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
  return out;
}

/** Brush radius in mask pixels: BRUSH_FRACTION of the shorter side, never tiny. */
export function brushRadius(maskWidth, maskHeight) {
  return Math.max(BRUSH_MIN_RADIUS, Math.min(maskWidth, maskHeight) * BRUSH_FRACTION);
}

export function createMask(doc, { scale = 0.25, sample = 64 } = {}) {
  const canvas = doc.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  const probe = doc.createElement('canvas');
  const pctx = probe.getContext('2d', { willReadFrequently: true });
  let last = null;
  let dirty = true;
  let brush = 40;

  function resize(cssWidth, cssHeight) {
    const w = Math.max(32, Math.round(cssWidth * scale));
    const h = Math.max(32, Math.round(cssHeight * scale));
    if (w === canvas.width && h === canvas.height) return;
    // Keep what was already drawn, rescaled.
    const old = canvas.width ? ctx.getImageData(0, 0, canvas.width, canvas.height) : null;
    const tmp = old ? doc.createElement('canvas') : null;
    if (old) {
      tmp.width = old.width;
      tmp.height = old.height;
      tmp.getContext('2d').putImageData(old, 0, 0);
    }
    canvas.width = w;
    canvas.height = h;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    if (tmp) ctx.drawImage(tmp, 0, 0, w, h);
    probe.width = sample;
    probe.height = Math.max(8, Math.round((sample * h) / w));
    brush = brushRadius(w, h);
    dirty = true;
  }

  function dab(x, y) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, brush);
    for (const [offset, alpha] of BRUSH_STOPS) g.addColorStop(offset, `rgba(255,255,255,${alpha})`);
    ctx.fillStyle = g;
    ctx.fillRect(x - brush, y - brush, brush * 2, brush * 2);
  }

  /** Paint at a pointer position given in CSS pixels. */
  function paint(cssX, cssY) {
    const x = cssX * scale;
    const y = cssY * scale;
    const points = last ? interpolate(last[0], last[1], x, y, brush * BRUSH_SPACING) : [[x, y]];
    for (const [px, py] of points) dab(px, py);
    last = [x, y];
    dirty = true;
  }

  function lift() {
    last = null;
  }

  function coverage() {
    pctx.clearRect(0, 0, probe.width, probe.height);
    pctx.drawImage(canvas, 0, 0, probe.width, probe.height);
    return coverageOf(pctx.getImageData(0, 0, probe.width, probe.height).data);
  }

  return {
    canvas,
    resize,
    paint,
    lift,
    coverage,
    takeDirty() {
      const d = dirty;
      dirty = false;
      return d;
    },
  };
}
