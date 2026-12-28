// Home page: /
//
// The page demonstrates the product with the real crypto code. What the
// visitor types is encrypted in this browser (crypto.js, the same code the
// create page uses) and the result is shown split the way burnbox splits it:
// ciphertext for the server, key in the link fragment. Nothing on this page is
// ever uploaded: the demo makes no network requests.

import { base64urlEncode, encrypt, generateKey } from './crypto.js';
import { h } from './dom.js';
import { LIMIT_TEXTS } from './limits.js';
import { enableTilt } from './tilt.js';
import { encodeTextPayload } from './payload.js';
import { CHAPTERS } from './eye/eye-state.js';
import { staticEye } from './eye/static-eye.js';

/** The fallback eye (reduced motion, no WebGL): a still SVG in the hero. */
function showStaticEye(hero) {
  const sticky = hero.querySelector('.ch-sticky');
  if (sticky && !sticky.querySelector('.eye-static')) sticky.append(staticEye());
}

const SAMPLE = 'The wifi password is ember-42-ash.\nDoor code 1907, valid until Friday.';

/** Shortened display of a long base64url string. */
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

function randomId() {
  return base64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
}

function formatExpiry(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

export function mountHome(root) {
  const state = { text: SAMPLE, key: '', iv: '', ciphertext: '', bytes: 0, id: randomId() };
  const listeners = [];
  const bind = (fn) => listeners.push(fn);
  const render = () => listeners.forEach((fn) => fn(state));

  // ---- hero ---------------------------------------------------------------------
  const input = h('textarea', {
    id: 'demo-input',
    rows: '4',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-describedby': 'demo-note',
  });
  input.value = SAMPLE;

  const ctOut = h('code', { class: 'demo-cipher', 'aria-live': 'off' });
  const ivOut = h('code', { class: 'demo-value' });
  const sizeOut = h('span', { class: 'demo-size' });
  const keyOut = h('span', { class: 'demo-key' });
  const idOut = h('span', { class: 'demo-id' });

  bind((s) => {
    ctOut.textContent = s.ciphertext;
    ivOut.textContent = s.iv;
    sizeOut.textContent = `${s.bytes} bytes`;
    keyOut.textContent = s.key;
    idOut.textContent = `${location.host}/p/${s.id}`;
  });

  const newKey = h('button', { type: 'button', class: 'demo-rekey', text: 'New key' });

  // Security telemetry: monospace badges, live from the demo.
  const teleCipher = h('span', { class: 'tele' });
  const teleIv = h('span', { class: 'tele' });
  bind((st) => {
    teleCipher.textContent = `CIPHERTEXT ${st.bytes} B`;
    teleIv.textContent = `IV ${st.iv.slice(0, 6)}…`;
  });
  const telemetry = h(
    'ul',
    { class: 'tele-row hero-tele', 'aria-label': 'Encryption details for the demo' },
    h('li', { class: 'tele', text: 'AES-256-GCM' }),
    h('li', {}, teleCipher),
    h('li', {}, teleIv),
    h('li', { class: 'tele tele-ok', text: 'PLAINTEXT SENT 0 B' }),
  );

  const demo = h(
    'div',
    { class: 'demo glass', 'data-ui': true, 'data-tilt': true, role: 'group', 'aria-label': 'Live encryption demo' },
    h(
      'div',
      { class: 'demo-head' },
      h('label', { for: 'demo-input', text: 'Type a secret' }),
      h('span', { id: 'demo-note', class: 'demo-badge', text: 'Encrypted here. Nothing is uploaded.' }),
    ),
    input,
    h(
      'div',
      { class: 'demo-out' },
      h(
        'div',
        { class: 'demo-block' },
        h('p', { class: 'demo-label' }, 'Sent to the server ', sizeOut),
        ctOut,
        h('p', { class: 'demo-meta' }, 'IV ', ivOut),
      ),
      h(
        'div',
        { class: 'demo-block demo-link' },
        h('p', { class: 'demo-label' }, 'Stays in your link, after the #'),
        h('p', { class: 'demo-url' }, h('code', {}, idOut, h('span', { class: 'demo-hash', text: '#' }), keyOut)),
        newKey,
      ),
    ),
  );

  // ---- the eye story: seven chapters ---------------------------------------------------
  // Each chapter is a tall section whose copy stays in place (sticky) while
  // you scroll through it; the WebGL eye behind it opens, reads, scrambles,
  // burns and closes with the scroll (src/eye/). All meaning is in this DOM;
  // the eye is decorative.
  const chapter = (id, index, side, titleId, ...children) => {
    const section = h(
      'section',
      { id, class: `ch ch-${CHAPTERS[index].id} ch-${side}`, 'data-chapter': String(index), 'aria-labelledby': titleId },
      h('div', { class: 'ch-sticky' }, h('div', { class: 'ch-copy' }, ...children)),
    );
    section.style.setProperty('--ch-len', String(CHAPTERS[index].length)); // CSSOM, allowed by the CSP
    return section;
  };

  const hero = chapter(
    'top', 0, 'left', 'hero-title',
    h(
      'h1',
      { id: 'hero-title', class: 'hero-title' },
      h('span', { class: 'line' }, h('span', { text: 'Share secrets that' })),
      ' ',
      h('span', { class: 'line' }, h('span', { text: 'burn after reading' })),
    ),
    h('p', {
      class: 'hero-sub',
      text:
        'burnbox encrypts your text or file in your browser, gives the server only ' +
        'ciphertext, and deletes it after it has been read.',
    }),
    telemetry,
    h('a', { class: 'button primary hero-action', href: '/new', text: 'Create a link' }),
    h(
      'dl',
      { class: 'hero-facts' },
      h('div', {}, h('dt', { text: 'Encryption' }), h('dd', { text: 'AES-256-GCM, in your browser' })),
      h('div', {}, h('dt', { text: 'Views' }), h('dd', { text: `${LIMIT_TEXTS.views}, then deleted` })),
      h('div', {}, h('dt', { text: 'Expiry' }), h('dd', { text: LIMIT_TEXTS.expiry })),
      h('div', {}, h('dt', { text: 'Files' }), h('dd', { text: `Up to ${LIMIT_TEXTS.size}, name encrypted too` })),
    ),
    h('a', { class: 'scroll-cue', href: '#encrypt' }, 'Scroll to open the eye', h('span', { 'aria-hidden': 'true', text: ' \u2193' })),
  );

  const sealed = chapter(
    'encrypt', 1, 'right', 'encrypt-title',
    h('h2', { id: 'encrypt-title', class: 'ch-title', text: 'Sealed in your browser' }),
    h('p', {
      class: 'ch-lead',
      text:
        'Type below and watch it seal. burnbox encrypts with AES-256-GCM and a key made on ' +
        'this device. Nothing on this page is uploaded.',
    }),
    h('div', { class: 'ch-panel' }, demo),
  );

  // ---- how it works: three steps; the one you are on lights up --------------------------
  const cardText = h('p', { class: 'card-text' });
  const cardKey1 = h('code', { class: 'card-key' });
  const cardCipher = h('code', { class: 'card-code' });
  const cardKey = h('span', { class: 'card-key' });
  const cardPath = h('span', { class: 'card-path' });
  const cardHost = h('span', { class: 'card-path' });
  bind((s) => {
    cardText.textContent = s.text || ' ';
    cardKey1.textContent = clip(s.key, 20);
    cardCipher.textContent =
      `{\n  "ciphertext": "${clip(s.ciphertext, 16)}",\n  "iv": "${s.iv}",\n  "has_password": false,\n` +
      `  "expires_in_seconds": 3600,\n  "max_views": 1\n}`;
    cardHost.textContent = location.host;
    cardPath.textContent = `/p/${s.id}`;
    cardKey.textContent = `#${s.key}`;
  });

  const how = chapter(
    'how', 2, 'left', 'how-title',
    h('h2', { id: 'how-title', class: 'ch-title how-title', text: 'How it works' }),
    h(
      'ol',
      { class: 'how-steps' },
      h('li', { class: 'how-step' }, h('p', { class: 'how-clause', text: 'First, your browser seals it with a brand-new key.' })),
      h('li', { class: 'how-step' }, h('p', { class: 'how-clause', text: 'Then only the ciphertext travels to the server.' })),
      h('li', { class: 'how-step' }, h('p', { class: 'how-clause', text: 'The key rides in the link, after the #.' })),
    ),
    h(
      'div',
      { class: 'how-cards ch-panel' },
      h(
        'div',
        { class: 'how-card glass', 'data-ui': true, 'data-tilt': true },
        h('p', { class: 'card-label', text: 'Your secret, in your browser' }),
        cardText,
        h('p', { class: 'card-row' }, h('span', { text: 'Key' }), cardKey1),
        h('p', { class: 'card-foot', text: 'AES-256-GCM with a key made on this device' }),
      ),
      h(
        'div',
        { class: 'how-card glass', 'data-ui': true, 'data-tilt': true },
        h('p', { class: 'card-label', text: 'POST /api/pastes' }),
        h('pre', { class: 'card-pre' }, cardCipher),
        h('p', { class: 'card-foot', text: '201 Created, returns only the paste id' }),
      ),
      h(
        'div',
        { class: 'how-card glass', 'data-ui': true, 'data-tilt': true },
        h('p', { class: 'card-label', text: 'The link you share' }),
        h('p', { class: 'card-link' }, h('code', {}, cardHost, cardPath, cardKey)),
        h('p', { class: 'card-row' }, h('span', { text: 'Sent to the server' }), h('span', { text: 'the path' })),
        h('p', { class: 'card-row' }, h('span', { text: 'Never sent' }), h('span', { class: 'card-key', text: 'everything after #' })),
      ),
    ),
  );

  // ---- what the server can see ----------------------------------------------------------
  const keepText = h('dd', { class: 'keep-text' });
  const keepKeyCode = h('code');
  const keepKey = h('dd', { class: 'keep-key' }, keepKeyCode);
  bind((s) => {
    keepText.textContent = clip(s.text.replace(/\s+/g, ' ').trim() || '(empty)', 54);
    keepKeyCode.textContent = clip(s.key, 24);
  });

  const rowCells = { ciphertext: h('code'), iv: h('code'), expires: h('span'), id: h('code') };
  bind((s) => {
    rowCells.ciphertext.textContent = `${clip(s.ciphertext, 18)} (${s.bytes} bytes)`;
    rowCells.iv.textContent = s.iv;
    rowCells.id.textContent = clip(s.id, 12);
    rowCells.expires.textContent = formatExpiry(new Date(Date.now() + 3600_000));
  });
  const row = (name, value, stored = true) =>
    h('tr', { class: stored ? '' : 'is-null' }, h('th', { scope: 'row' }, h('code', { text: name })), h('td', {}, value));

  const server = chapter(
    'server', 3, 'right', 'server-title',
    h(
      'h2',
      { id: 'server-title', class: 'ch-title server-title' },
      h('span', { class: 'server-title-a', text: 'What the server' }),
      ' ',
      h('span', { class: 'server-title-b', text: 'can see' }),
    ),
    h(
      'div',
      { class: 'server-keep' },
      h('p', { class: 'server-lead', text: 'Never leaves your browser' }),
      h(
        'dl',
        { class: 'keep-list' },
        h('div', {}, h('dt', { text: 'Your text or file' }), keepText),
        h('div', {}, h('dt', { text: 'The key' }), keepKey),
        h('div', {}, h('dt', { text: 'Your password' }), h('dd', { text: 'Only its salt is stored' })),
        h('div', {}, h('dt', { text: 'File name and type' }), h('dd', { text: 'Sealed inside the ciphertext' })),
      ),
    ),
    h(
      'div',
      { class: 'server-store ch-panel' },
      h('p', { class: 'server-lead', text: 'The whole row the server stores' }),
      h(
        'div',
        { class: 'row-ui', 'data-ui': true },
        h(
          'table',
          {},
          h('caption', { class: 'visually-hidden', text: 'Stored fields for the paste above' }),
          h(
            'tbody',
            {},
            row('id', rowCells.id),
            row('ciphertext', rowCells.ciphertext),
            row('iv', rowCells.iv),
            row('salt', 'null (no password)', false),
            row('expires_at', rowCells.expires),
            row('max_views', '1'),
            row('views', '0'),
          ),
        ),
      ),
      h('p', {
        class: 'server-note',
        text: 'Nothing else. When views reaches max_views, the row is overwritten with zeros and deleted.',
      }),
    ),
  );

  // ---- the key stays after the # ---------------------------------------------------------
  const linkPath = h('span', { class: 'card-path' });
  const linkKey = h('span', { class: 'card-key' });
  bind((s) => {
    linkPath.textContent = `${location.host}/p/${s.id}`;
    linkKey.textContent = `#${s.key}`;
  });
  const keyChapter = chapter(
    'key', 4, 'bottom', 'key-title',
    h('h2', { id: 'key-title', class: 'ch-title', text: 'The key stays after the #' }),
    h('p', {
      class: 'ch-lead',
      text:
        'Everything after the # is the key. Browsers never send it to a server: not in a request, ' +
        'not in a log, not in a Referer header. burnbox never sees it.',
    }),
    h('p', { class: 'key-link ch-panel' }, h('code', {}, linkPath, linkKey)),
  );

  const burn = chapter(
    'burn', 5, 'bottom', 'burn-title',
    h('h2', { id: 'burn-title', class: 'ch-title', text: 'Read once, then it burns' }),
    h('p', {
      class: 'ch-lead',
      text:
        'After the last allowed view, or when time runs out, the ciphertext is overwritten with ' +
        'zeros and deleted. A short metadata record stays for a day so your dashboard can show what happened.',
    }),
    h(
      'dl',
      { class: 'burn-facts' },
      h('div', {}, h('dt', { text: 'Views' }), h('dd', { text: LIMIT_TEXTS.views })),
      h('div', {}, h('dt', { text: 'Expiry' }), h('dd', { text: LIMIT_TEXTS.expiry })),
      h('div', {}, h('dt', { text: 'Password' }), h('dd', { text: 'Optional, PBKDF2 600,000 rounds' })),
    ),
  );

  const cta = chapter(
    'start', 6, 'bottom', 'start-title',
    h('h2', { id: 'start-title', class: 'ch-title', text: 'Ready to share a secret?' }),
    h('p', { class: 'ch-lead', text: 'Encrypted here. Gone after reading. The server never holds a key.' }),
    h(
      'div',
      { class: 'ch-actions' },
      h('a', { class: 'button primary', href: '/new', text: 'Create a secure link' }),
      h('a', { class: 'button', href: '/dashboard', text: 'Your links' }),
      h('a', { class: 'ch-link', href: '/threat-model', text: 'Read the threat model' }),
    ),
  );

  root.replaceChildren(h('main', { class: 'home' }, hero, sealed, how, server, keyChapter, burn, cta));

  // ---- page chrome: editorial home styling, bottom dock, card tilt ----------------
  document.body.classList.add('page-home');
  if (!document.querySelector('.dock')) {
    document.body.append(
      h(
        'nav',
        { class: 'dock', 'aria-label': 'Home page' },
        h('a', { href: '#how', text: 'How it works' }),
        h('a', { href: '#server', text: 'Server view' }),
        h('a', { href: '/dashboard', text: 'Your links' }),
        h('a', { class: 'dock-primary', href: '/new', text: 'Create' }),
      ),
    );
  }
  enableTilt(root.querySelectorAll('[data-tilt]'));
  // The scroll eye and chapter reveals. Loaded only on the home page, and not
  // at all under reduced motion (a static eye, all content shown as-is).
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // Hold the hero copy back so its entrance plays when it is actually seen
    // (after the intro, if any). Never for long: shown anyway if motion fails.
    document.body.classList.add('hero-await');
    const showHero = () => document.body.classList.remove('hero-await');
    window.setTimeout(showHero, 4000);
    import('./home-motion.js')
      .then(({ setupHomeMotion }) => setupHomeMotion(root, { showStaticEye: () => showStaticEye(hero) }))
      .catch(() => {
        showHero();
        document.body.dataset.bg = 'static';
        showStaticEye(hero);
      });
  } else {
    document.body.dataset.bg = 'static';
    showStaticEye(hero);
  }

  // ---- the live encryption -----------------------------------------------------------------
  let seq = 0;
  async function reseal() {
    const mine = ++seq;
    const text = input.value;
    const sealed = await encrypt(encodeTextPayload(text), state.key);
    if (mine !== seq) return; // a newer keystroke already resealed
    Object.assign(state, {
      text,
      iv: base64urlEncode(sealed.iv),
      ciphertext: base64urlEncode(sealed.ciphertext),
      bytes: sealed.ciphertext.length,
    });
    render();
  }

  input.addEventListener('input', reseal);
  newKey.addEventListener('click', async () => {
    state.key = await generateKey();
    state.id = randomId();
    await reseal();
  });

  (async () => {
    state.key = await generateKey();
    await reseal();
  })();
}
