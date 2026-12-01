// A still eye for when the WebGL eye can't or shouldn't run (reduced motion,
// no WebGL): an inline SVG built with DOM calls (no innerHTML, CSP-safe),
// open and looking ahead, in the same ember palette. Decorative only.

const NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, ...children) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  for (const c of children) node.append(c);
  return node;
}

export function staticEye() {
  const almond = 'M -100 0 Q 0 -62 100 0 Q 0 46 -100 0 Z';
  const clipId = 'eye-static-clip';
  const glowId = 'eye-static-glow';
  const irisId = 'eye-static-iris';
  return el(
    'svg',
    { class: 'eye-static', viewBox: '-120 -80 240 160', 'aria-hidden': 'true', focusable: 'false' },
    el(
      'defs',
      {},
      el('clipPath', { id: clipId }, el('path', { d: almond })),
      el(
        'radialGradient',
        { id: irisId },
        el('stop', { offset: '0%', 'stop-color': '#ffb35a' }),
        el('stop', { offset: '70%', 'stop-color': '#c4501c' }),
        el('stop', { offset: '100%', 'stop-color': '#2a1309' }),
      ),
      el(
        'radialGradient',
        { id: glowId },
        el('stop', { offset: '0%', 'stop-color': '#ff6b2c', 'stop-opacity': '0.28' }),
        el('stop', { offset: '100%', 'stop-color': '#ff6b2c', 'stop-opacity': '0' }),
      ),
    ),
    el('ellipse', { cx: 0, cy: 0, rx: 118, ry: 70, fill: `url(#${glowId})` }),
    el('path', { d: almond, fill: '#241b16' }),
    el(
      'g',
      { 'clip-path': `url(#${clipId})` },
      el('circle', { cx: 0, cy: -2, r: 34, fill: `url(#${irisId})` }),
      el('circle', { cx: 0, cy: -2, r: 14, fill: '#0a0807' }),
      el('circle', { cx: -9, cy: -12, r: 4.5, fill: '#fff1d6', opacity: '0.8' }),
    ),
    el('path', { d: 'M -100 0 Q 0 -62 100 0', fill: 'none', stroke: '#ff6b2c', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
    el('path', { d: 'M -100 0 Q 0 46 100 0', fill: 'none', stroke: '#ff6b2c', 'stroke-opacity': '0.5', 'stroke-width': 1.4 }),
  );
}
