// Scroll-scrubbed "decrypt" for the home page copy. Each chapter's text starts
// as ciphertext and decodes letter by letter as you scroll down; scrolling back
// up encrypts it again.
//
// How it stays cheap and accessible:
// - The real characters never leave the DOM. Each letter is wrapped in a span;
//   while it is "encrypted" the letter is transparent and a cipher glyph is
//   drawn over it with ::after { content: attr(data-g) / "" }. Layout never
//   changes (no reflow while scrolling), selection and find-in-page see the
//   real text, and the empty alt text keeps glyphs out of the accessibility tree.
// - Everything is a pure function of scroll progress: no timers, no rAF loop.
//   Only letters whose state changed are touched.
// - The glyphs are base64url, the alphabet burnbox ciphertext is written in.
//   They are decoration only: nothing here touches crypto or the network.

export const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Letters at the decoding front that flicker through glyphs. */
export const BAND = 5;
/** Letters just decoded that still glow ember before cooling to ink. */
export const HOT = 7;

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Small deterministic hash -> 0..1 (same input, same glyph: no shimmer when idle). */
function hash(a, b) {
  let h = (Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/**
 * The cipher glyph shown for letter i of a block; `tick` changes it (flicker
 * at the front) and `seed` makes each block's ciphertext its own.
 */
export function glyphFor(i, tick = 0, seed = 0) {
  return GLYPHS[Math.floor(hash(i + Math.imul(seed, 7919), tick ^ seed) * GLYPHS.length)];
}

/** A stable seed from a block's text. */
export function seedFor(text) {
  let h = 7;
  for (let k = 0; k < text.length; k++) h = (Math.imul(h, 31) + text.charCodeAt(k)) | 0;
  return h >>> 0;
}

/**
 * State of letter i of n at progress p (0..1).
 *   'c' cipher (static glyph), 'r' resolving (flickering glyph),
 *   'h' hot (real letter, ember), '' plain (real letter, ink).
 * At p = 0 everything is cipher; at p = 1 everything is plain.
 */
export function letterState(i, n, p) {
  const head = clamp01(p) * (n + BAND + HOT); // the front sweeps past the last letter
  const d = head - i - 1; // at p = 0 even the first letter is still cipher
  if (d < 0) return 'c';
  if (d < BAND) return 'r';
  if (d < BAND + HOT) return 'h';
  return '';
}

/**
 * Fit a monospace glyph to the letter it covers: centred on it, and shrunk
 * for narrow letters so neighbouring glyphs do not pile into each other.
 * @param {number} letterWidth  px
 * @param {number} fontSize     the text's font size, px
 * @param {number} monoAdvance  advance of the code font per px of font size
 * @returns {{size: number, shift: number}} glyph font size and left shift, px
 */
export function fitGlyph(letterWidth, fontSize, monoAdvance) {
  const size = Math.max(1, Math.min(0.74 * fontSize, (1.45 * letterWidth) / monoAdvance));
  return { size, shift: (letterWidth - size * monoAdvance) / 2 };
}

/** Front position, quantised, so the flicker advances as you scroll. */
export function tickAt(n, p) {
  return Math.floor(clamp01(p) * (n + BAND + HOT) * 2);
}

/**
 * When each text block of a chapter decodes, as fractions of chapter progress.
 * Blocks start in reading order, slightly staggered, and run in parallel;
 * longer blocks take longer. Everything is finished by 0.95.
 * @param {number[]} lengths  letter count per block, in reading order
 * @returns {{start: number, span: number}[]}
 */
export function scheduleFor(lengths) {
  const k = lengths.length;
  const longest = Math.max(1, ...lengths);
  return lengths.map((len, i) => {
    const start = k > 1 ? 0.38 * (i / (k - 1)) : 0;
    const span = Math.min(0.95 - start, 0.28 + 0.29 * (len / longest));
    return { start, span };
  });
}

/**
 * 3D lift for one block as it decrypts: it tilts up from depth over the first
 * part of its decoding and is flat (no transform at all) from then on.
 * @returns {{rotateX: number, y: number, opacity: number, settled: boolean}}
 */
export function blockLift(p) {
  const k = clamp01(p / 0.45);
  const e = 1 - (1 - k) ** 3; // ease out
  return { rotateX: -42 * (1 - e), y: 16 * (1 - e), opacity: 0.3 + 0.7 * e, settled: k >= 1 };
}

/** Local progress of one block at chapter progress p. */
export function blockProgress(p, { start, span }) {
  return clamp01((p - start) / span);
}

// ---- DOM ---------------------------------------------------------------------------------

/**
 * Wrap every non-space character of `el` in <span class="dc">, keeping the
 * text content (and so the accessible name) exactly the same.
 * @returns {HTMLElement[]} the letter spans, in reading order
 */
export function splitLetters(el, doc = el.ownerDocument) {
  const letters = [];
  const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
  for (const node of nodes) {
    const text = node.nodeValue;
    if (!text.trim()) continue;
    const frag = doc.createDocumentFragment();
    // Spaces stay plain text nodes, so lines wrap exactly as before.
    for (const part of text.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        frag.append(doc.createTextNode(part));
        continue;
      }
      for (const ch of part) {
        const s = doc.createElement('span');
        s.className = 'dc';
        s.textContent = ch;
        frag.append(s);
        letters.push(s);
      }
    }
    node.replaceWith(frag);
  }
  return letters;
}

/**
 * Make one text block decryptable. `set(p)` shows it at progress p.
 * Starts fully encrypted.
 */
export function decrypter(el, doc) {
  const seed = seedFor(el.textContent);
  const letters = splitLetters(el, doc);
  const n = letters.length;
  const shown = new Array(n).fill(null); // last state written, per letter
  const glyph = new Array(n).fill('');
  el.classList.add('is-decrypting');

  function set(p) {
    const tick = tickAt(n, p);
    for (let i = 0; i < n; i++) {
      const s = letterState(i, n, p);
      const g = s === 'c' ? glyphFor(i, 0, seed) : s === 'r' ? glyphFor(i, tick + 1, seed) : '';
      if (s === shown[i] && g === glyph[i]) continue;
      const span = letters[i];
      if (s) span.dataset.s = s;
      else delete span.dataset.s;
      if (g) span.dataset.g = g;
      else delete span.dataset.g;
      shown[i] = s;
      glyph[i] = g;
    }
    el.classList.toggle('is-decrypting', p < 1);
  }

  /** Measure letters and fit their glyphs (on load, font load and resize; never per scroll). */
  function fit(monoAdvance, win = doc.defaultView) {
    if (!n || !(monoAdvance > 0)) return;
    const fontSize = parseFloat(win.getComputedStyle(el).fontSize) || 16;
    const widths = letters.map((l) => l.getBoundingClientRect().width); // all reads, then all writes
    letters.forEach((l, i) => {
      const { size, shift } = fitGlyph(widths[i], fontSize, monoAdvance);
      l.style.setProperty('--gs', `${size.toFixed(2)}px`); // CSSOM: allowed by the CSP
      l.style.setProperty('--gx', `${shift.toFixed(2)}px`);
    });
  }

  set(0);
  return { el, length: n, set, fit };
}

/** The code font's advance per px of font size, measured once with a probe. */
export function measureMonoAdvance(doc) {
  const probe = doc.createElement('span');
  probe.className = 'dc-probe';
  probe.textContent = 'MMMMMMMMMM';
  doc.body.append(probe);
  const advance = probe.getBoundingClientRect().width / 10 / 100; // probe is 100px
  probe.remove();
  return advance;
}

/**
 * A chapter's blocks, decoded together from one chapter progress value.
 * @param {Element[]} blocks  in reading order
 */
export function chapterDecrypter(blocks, doc) {
  const parts = blocks.map((el) => decrypter(el, doc)).filter((d) => d.length > 0);
  const plan = scheduleFor(parts.map((d) => d.length));
  let last = -1;
  return {
    parts,
    fit(monoAdvance) {
      parts.forEach((d) => d.fit(monoAdvance));
    },
    set(p) {
      if (p === last) return;
      last = p;
      parts.forEach((d, i) => {
        const bp = blockProgress(p, plan[i]);
        d.set(bp);
        const lift = blockLift(bp);
        const st = d.el.style; // CSSOM: allowed by the CSP
        if (lift.settled) {
          st.transform = '';
          st.opacity = '';
        } else {
          st.transform = `perspective(800px) translateY(${lift.y.toFixed(1)}px) rotateX(${lift.rotateX.toFixed(1)}deg)`;
          st.opacity = lift.opacity.toFixed(3);
        }
      });
    },
  };
}
