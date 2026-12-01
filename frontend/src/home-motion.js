// Home-page motion: the WebGL scroll eye and the chapter reveals. Loaded only
// on the home page and never under prefers-reduced-motion (home.js decides).
//
// Decrypt: each chapter's copy arrives as ciphertext and decodes letter by
// letter as you scroll down (scrolling back up encrypts it again); see
// decrypt/decrypt.js. Interface panels fade and rise once.
// "How it works" lights up one step at a time as you scroll through it.

import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { chapterDecrypter, decrypter, measureMonoAdvance } from './decrypt/decrypt.js';
import { startEye } from './eye/eye.js';

gsap.registerPlugin(ScrollTrigger);

// Copy that decrypts. (Live demo values are rewritten as you type, so they are left out.)
const DECRYPT = [
  '.ch-title', '.ch-lead', '.how-clause', '.server-lead', '.keep-list dt',
  '.keep-list dd:not(.keep-text):not(.keep-key)', '.server-note', '.burn-facts dt', '.burn-facts dd',
].join(', ');
const PANELS = '.ch-panel, .ch-actions';

export function setupHomeMotion(root, { showStaticEye = () => {}, doc = document, win = window } = {}) {
  const eye = startEye({ doc, win });
  doc.body.dataset.bg = eye ? 'webgl' : 'static';
  if (!eye) showStaticEye();

  const chapters = [...root.querySelectorAll('.ch:not(.ch-hero)')].map((section) => ({
    section,
    copy: section.querySelector('.ch-copy'),
    text: chapterDecrypter([...section.querySelectorAll(DECRYPT)], doc),
  }));

  // Fit each glyph to its letter: now, once the fonts are in, and on resize
  // (ScrollTrigger refreshes after every resize).
  const fitGlyphs = () => {
    const advance = measureMonoAdvance(doc);
    for (const ch of chapters) ch.text.fit(advance);
  };
  fitGlyphs();
  doc.fonts?.ready.then(fitGlyphs);
  ScrollTrigger.addEventListener('refreshInit', fitGlyphs);

  // Decode while the copy is on screen: from when its top enters near the
  // bottom of the viewport, over a bit more than one screen of scrolling. The
  // copy's offset inside its (sticky or plain) container is the same either
  // way, so one rule fits desktop and phones. Clamped so the last chapter
  // always finishes decoding at the bottom of the page.
  for (const ch of chapters) {
    const startAt = () => ch.section.getBoundingClientRect().top + win.scrollY + ch.copy.offsetTop - 0.88 * win.innerHeight;
    ScrollTrigger.create({
      trigger: ch.section,
      start: () => startAt(),
      end: () => {
        const max = ScrollTrigger.maxScroll(win) - 2;
        return Math.max(Math.min(startAt() + 1.1 * win.innerHeight, max), startAt() + 0.3 * win.innerHeight);
      },
      onUpdate: (self) => ch.text.set(self.progress),
      onRefresh: (self) => ch.text.set(self.progress),
    });

    // 3D: the copy swings in from depth, turned toward the eye, and settles
    // flat as it decrypts. Scrubbed, so it swings back out going up.
    const side = ch.section.classList.contains('ch-right') ? 1 : ch.section.classList.contains('ch-left') ? -1 : 0;
    gsap.fromTo(
      ch.copy,
      { rotateY: side * -12, rotateX: side ? 4 : 12, z: -120, transformPerspective: 1100, transformOrigin: side ? `${side > 0 ? 100 : 0}% 50%` : '50% 100%' },
      {
        rotateY: 0,
        rotateX: 0,
        z: 0,
        ease: 'power2.out',
        immediateRender: true,
        scrollTrigger: {
          trigger: ch.section,
          start: () => startAt(),
          end: () => startAt() + 0.75 * win.innerHeight,
          scrub: 0.4,
        },
      },
    );
  }

  for (const { section } of chapters) {
    const panels = section.querySelectorAll(PANELS);
    if (!panels.length) continue;
    gsap.from(panels, {
      scrollTrigger: { trigger: section, start: 'top 62%', once: true },
      opacity: 0,
      y: 28,
      duration: 0.8,
      stagger: 0.1,
      ease: 'power2.out',
      clearProps: 'opacity',
    });
  }

  heroEntrance(root, { doc, win });

  // How it works: the step you are on lights up and its card shows.
  const how = root.querySelector('#how');
  if (how) {
    const steps = [...how.querySelectorAll('.how-step')];
    const setStep = (n) => {
      if (how.dataset.step === String(n)) return;
      how.dataset.step = String(n);
      steps.forEach((li, i) => (i === n ? li.setAttribute('aria-current', 'step') : li.removeAttribute('aria-current')));
    };
    setStep(0);
    ScrollTrigger.create({
      trigger: how,
      start: 'top top',
      end: 'bottom bottom',
      onUpdate: (self) => setStep(Math.min(steps.length - 1, Math.floor(self.progress * steps.length * 1.15))),
    });
  }

  // The intro hides the scrollbar while it runs; re-measure afterwards.
  const mo = new win.MutationObserver(() => {
    if (!doc.body.classList.contains('intro-active')) ScrollTrigger.refresh();
  });
  mo.observe(doc.body, { attributes: true, attributeFilter: ['class'] });

  return { eye, mode: doc.body.dataset.bg };
}

/**
 * The hero's entrance, played when the page is first seen: right away, or as
 * the intro burns away. The headline lines rise from below in 3D while their
 * letters decrypt; the paragraph decrypts after; badges, the button and the
 * facts follow in a cascade.
 */
function heroEntrance(root, { doc, win }) {
  const hero = root.querySelector('.ch-hero');
  if (!hero) return;
  const lines = hero.querySelectorAll('.hero-title .line > span');
  const title = decrypter(hero.querySelector('.hero-title'), doc);
  const sub = decrypter(hero.querySelector('.hero-sub'), doc);
  const fitHero = () => {
    const advance = measureMonoAdvance(doc);
    title.fit(advance);
    sub.fit(advance);
  };
  fitHero();
  doc.fonts?.ready.then(fitHero);
  const tele = hero.querySelectorAll('.hero-tele > *');
  const action = hero.querySelector('.hero-action');
  const facts = hero.querySelectorAll('.hero-facts > div, .scroll-cue');

  // Starting poses, set before the hero is shown so nothing flashes.
  gsap.set(lines, { yPercent: 110, rotateX: -65, transformPerspective: 900, transformOrigin: '50% 100%' });
  gsap.set([...tele, action, ...facts], { opacity: 0, y: 18 });
  doc.body.classList.remove('hero-await');

  const play = () => {
    const prog = { title: 0, sub: 0 };
    gsap
      .timeline({ defaults: { ease: 'power3.out' } })
      .to(lines, { yPercent: 0, rotateX: 0, duration: 1.1, stagger: 0.12, clearProps: 'transform' }, 0)
      .to(prog, { title: 1, duration: 1.25, ease: 'power1.inOut', onUpdate: () => title.set(prog.title) }, 0.05)
      .to(prog, { sub: 1, duration: 1.1, ease: 'power1.inOut', onUpdate: () => sub.set(prog.sub) }, 0.45)
      .to(tele, { opacity: 1, y: 0, duration: 0.5, stagger: 0.06, clearProps: 'all' }, 0.7)
      .to(action, { opacity: 1, y: 0, duration: 0.6, clearProps: 'all' }, 0.85)
      .to(facts, { opacity: 1, y: 0, duration: 0.6, stagger: 0.07, clearProps: 'all' }, 1.0);
  };

  // Under the intro: start as the burn reveals the page (intro-active goes
  // away when the burn starts), a beat later so it plays in view.
  if (doc.body.classList.contains('intro-active')) {
    const mo = new win.MutationObserver(() => {
      if (doc.body.classList.contains('intro-active')) return;
      mo.disconnect();
      win.setTimeout(play, 350);
    });
    mo.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
  } else {
    play();
  }
}
