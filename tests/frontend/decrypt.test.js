import { describe, it, expect } from 'vitest';
import {
  BAND,
  GLYPHS,
  HOT,
  blockLift,
  blockProgress,
  chapterDecrypter,
  fitGlyph,
  decrypter,
  glyphFor,
  letterState,
  scheduleFor,
  seedFor,
  splitLetters,
  tickAt,
} from '../../frontend/src/decrypt/decrypt.js';

describe('letter states', () => {
  const n = 20;

  it('is all ciphertext at the start and all plain text at the end', () => {
    for (let i = 0; i < n; i++) {
      expect(letterState(i, n, 0)).toBe('c');
      expect(letterState(i, n, 1)).toBe('');
    }
  });

  it('decodes left to right: flicker front, then ember, then ink', () => {
    const p = 0.5;
    const states = Array.from({ length: n }, (_, i) => letterState(i, n, p));
    const order = { '': 0, h: 1, r: 2, c: 3 };
    for (let i = 1; i < n; i++) expect(order[states[i]]).toBeGreaterThanOrEqual(order[states[i - 1]]);
    expect(states.filter((s) => s === 'r').length).toBeLessThanOrEqual(BAND);
    expect(states.filter((s) => s === 'h').length).toBeLessThanOrEqual(HOT);
    expect(states).toContain('');
    expect(states).toContain('c');
  });

  it('only moves forward as progress grows (scroll down decrypts, up encrypts)', () => {
    const order = { c: 0, r: 1, h: 2, '': 3 };
    for (let i = 0; i < n; i++) {
      let prev = -1;
      for (let p = 0; p <= 1.0001; p += 0.01) {
        const o = order[letterState(i, n, p)];
        expect(o).toBeGreaterThanOrEqual(prev);
        prev = o;
      }
    }
  });

  it('clamps out-of-range progress', () => {
    expect(letterState(0, n, -1)).toBe('c');
    expect(letterState(n - 1, n, 2)).toBe('');
  });
});

describe('glyphs', () => {
  it('are base64url characters, stable for the same input', () => {
    for (let i = 0; i < 200; i++) {
      const g = glyphFor(i, 3, 42);
      expect(GLYPHS).toContain(g);
      expect(glyphFor(i, 3, 42)).toBe(g);
    }
  });

  it('flicker as the front moves, and differ between blocks', () => {
    const run = (tick, seed) => Array.from({ length: 30 }, (_, i) => glyphFor(i, tick, seed)).join('');
    expect(run(1, 5)).not.toBe(run(2, 5));
    expect(run(0, seedFor('How it works'))).not.toBe(run(0, seedFor('Sealed in your browser')));
  });

  it('tick advances with progress', () => {
    expect(tickAt(10, 0)).toBe(0);
    expect(tickAt(10, 1)).toBeGreaterThan(tickAt(10, 0.5));
  });
});

describe('schedule', () => {
  it('starts blocks in reading order and finishes everything by 0.95', () => {
    const plan = scheduleFor([12, 120, 40, 40]);
    for (let i = 1; i < plan.length; i++) expect(plan[i].start).toBeGreaterThan(plan[i - 1].start);
    for (const { start, span } of plan) {
      expect(start).toBeGreaterThanOrEqual(0);
      expect(span).toBeGreaterThan(0);
      expect(start + span).toBeLessThanOrEqual(0.95 + 1e-9);
    }
    expect(plan[1].span).toBeGreaterThan(plan[0].span); // longer text takes longer
  });

  it('a single block starts at once', () => {
    expect(scheduleFor([30])[0].start).toBe(0);
  });

  it('block progress is 0 before its start and 1 after its end', () => {
    const w = { start: 0.2, span: 0.4 };
    expect(blockProgress(0.1, w)).toBe(0);
    expect(blockProgress(0.4, w)).toBeCloseTo(0.5, 10);
    expect(blockProgress(0.7, w)).toBe(1);
  });
});

// ---- a tiny fake DOM: just what splitLetters/decrypter touch ------------------------------

class FakeNode {
  constructor(doc) { this.doc = doc; this.parent = null; this.children = []; }
  append(...nodes) {
    for (const n of nodes) {
      if (n instanceof FakeFragment) { for (const c of [...n.children]) this.append(c); n.children = []; continue; }
      n.parent = this;
      this.children.push(n);
    }
  }
  replaceWith(n) {
    const sib = this.parent.children;
    const at = sib.indexOf(this);
    const repl = n instanceof FakeFragment ? n.children : [n];
    for (const c of repl) c.parent = this.parent;
    sib.splice(at, 1, ...repl);
    if (n instanceof FakeFragment) n.children = [];
  }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set textContent(t) { this.children = []; this.append(new FakeText(this.doc, t)); }
}
class FakeText extends FakeNode {
  constructor(doc, t) { super(doc); this.nodeValue = t; }
  get textContent() { return this.nodeValue; }
}
class FakeFragment extends FakeNode {}
class FakeElement extends FakeNode {
  constructor(doc, tag) {
    super(doc);
    this.tag = tag;
    this.className = '';
    this.dataset = {};
    this.style = {};
    const cls = new Set();
    this.classList = { add: (c) => cls.add(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) };
  }
}
const fakeDoc = () => {
  const doc = {
    createElement: (tag) => new FakeElement(doc, tag),
    createTextNode: (t) => new FakeText(doc, t),
    createDocumentFragment: () => new FakeFragment(doc),
    createTreeWalker: (root) => {
      const texts = [];
      const walk = (n) => n.children.forEach((c) => (c instanceof FakeText ? texts.push(c) : walk(c)));
      walk(root);
      let k = 0;
      return { nextNode: () => texts[k++] ?? null };
    },
  };
  return doc;
};

function block(doc, ...parts) {
  const el = doc.createElement('p');
  for (const p of parts) {
    if (typeof p === 'string') el.append(doc.createTextNode(p));
    else {
      const span = doc.createElement('span');
      span.append(doc.createTextNode(p.span));
      el.append(span);
    }
  }
  return el;
}

describe('splitting text into letters', () => {
  it('keeps the text exactly the same, spaces included', () => {
    const doc = fakeDoc();
    const el = block(doc, 'What the server', ' ', { span: 'can see' });
    const letters = splitLetters(el, doc);
    expect(el.textContent).toBe('What the server can see');
    expect(letters.map((l) => l.textContent).join('')).toBe('Whattheservercansee');
    expect(letters.every((l) => l.className === 'dc')).toBe(true);
  });

  it('handles characters outside the basic plane as single letters', () => {
    const doc = fakeDoc();
    const el = block(doc, 'key 🔑');
    expect(splitLetters(el, doc).map((l) => l.textContent)).toEqual(['k', 'e', 'y', '🔑']);
  });
});

describe('decrypter', () => {
  it('starts as ciphertext and ends as plain text, without changing the text', () => {
    const doc = fakeDoc();
    const el = block(doc, 'Read once, then it burns');
    const d = decrypter(el, doc);
    const letters = () => {
      const out = [];
      const walk = (n) => n.children.forEach((c) => (c instanceof FakeElement && c.className === 'dc' ? out.push(c) : walk(c)));
      walk(el);
      return out;
    };
    expect(letters().every((l) => l.dataset.s === 'c' && GLYPHS.includes(l.dataset.g))).toBe(true);
    expect(el.classList.contains('is-decrypting')).toBe(true);

    d.set(1);
    expect(letters().every((l) => l.dataset.s === undefined && l.dataset.g === undefined)).toBe(true);
    expect(el.classList.contains('is-decrypting')).toBe(false);
    expect(el.textContent).toBe('Read once, then it burns');

    d.set(0); // scrolling back up encrypts it again
    expect(letters().every((l) => l.dataset.s === 'c')).toBe(true);
  });

  it('a chapter decodes all its blocks by the end', () => {
    const doc = fakeDoc();
    const blocks = [block(doc, 'How it works'), block(doc, 'First, your browser seals it with a brand-new key.')];
    const ch = chapterDecrypter(blocks, doc);
    ch.set(0.97);
    for (const b of blocks) expect(b.classList.contains('is-decrypting')).toBe(false);
  });
});

describe('fitting glyphs to letters', () => {
  const MONO = 0.6; // advance per px of font size, a typical code font

  it('caps the glyph size at 0.74em for wide letters, centred', () => {
    const { size, shift } = fitGlyph(40, 50, MONO);
    expect(size).toBeCloseTo(37, 5);
    expect(shift).toBeCloseTo((40 - 37 * MONO) / 2, 5);
  });

  it('shrinks glyphs over narrow letters so they barely overflow', () => {
    const { size, shift } = fitGlyph(10, 50, MONO);
    expect(size * MONO).toBeLessThanOrEqual(10 * 1.45 + 1e-9);
    expect(shift).toBeLessThan(0); // centred: overhangs a little on each side
  });

  it('never returns a zero or negative size', () => {
    expect(fitGlyph(0, 16, MONO).size).toBeGreaterThan(0);
  });
});

describe('3D lift', () => {
  it('starts tilted back in depth and dim, ends flat and settled', () => {
    const a = blockLift(0);
    expect(a.rotateX).toBeLessThan(-30);
    expect(a.y).toBeGreaterThan(10);
    expect(a.opacity).toBeLessThan(0.5);
    const z = blockLift(1);
    expect(z).toEqual({ rotateX: -0, y: 0, opacity: 1, settled: true });
  });

  it('settles early, before the decoding finishes', () => {
    expect(blockLift(0.5).settled).toBe(true);
    expect(blockLift(0.3).settled).toBe(false);
  });

  it('only moves toward flat as progress grows', () => {
    let prev = blockLift(0).rotateX;
    for (let p = 0.02; p <= 1; p += 0.02) {
      const r = blockLift(p).rotateX;
      expect(r).toBeGreaterThanOrEqual(prev);
      prev = r;
    }
  });
});
