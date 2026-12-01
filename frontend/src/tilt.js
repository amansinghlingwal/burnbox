// Mouse-parallax tilt for the home page's glass cards: perspective(1000px)
// with a few degrees of rotation toward the pointer. Transforms are set
// through GSAP (CSSOM), which the CSP allows; no inline style attributes.
// Off for touch-only devices and under prefers-reduced-motion.

import { gsap } from 'gsap';

const MAX_DEG = 6;

export function enableTilt(elements, { win = window } = {}) {
  const fine = win.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!fine || reduced) return () => {};

  const cleanups = [];
  for (const el of elements) {
    gsap.set(el, { transformPerspective: 1000, transformStyle: 'preserve-3d' });
    const rx = gsap.quickTo(el, 'rotationX', { duration: 0.5, ease: 'power3.out' });
    const ry = gsap.quickTo(el, 'rotationY', { duration: 0.5, ease: 'power3.out' });
    const lift = gsap.quickTo(el, 'y', { duration: 0.5, ease: 'power3.out' });

    const move = (e) => {
      const r = el.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width - 0.5; // -0.5 .. 0.5
      const ny = (e.clientY - r.top) / r.height - 0.5;
      ry(nx * MAX_DEG * 2);
      rx(-ny * MAX_DEG * 2);
      lift(-4);
    };
    const leave = () => {
      rx(0);
      ry(0);
      lift(0);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    cleanups.push(() => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
    });
  }
  return () => cleanups.forEach((fn) => fn());
}
