// Create page: /
//
// Text or a file is encrypted here in the browser. Only ciphertext, IV and
// (for passwords) the salt are uploaded. The key goes into the link fragment,
// which is shown to the sender once and never sent to the server.

import { fileToBytes, textToBytes } from './crypto.js';
import { formatBytes, formatWait, h, show } from './dom.js';
import { LIMITS, LIMIT_TEXTS } from './limits.js';
import { saveOwnerToken } from './owners.js';
import { encodeFilePayload, encodeTextPayload } from './payload.js';
import {
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  MAX_CONTENT_BYTES,
  MAX_VIEWS,
  MIN_PASSWORD_LENGTH,
  TOO_LARGE,
  sealPaste,
  shareLink,
  validateOptions,
} from './share.js';
import { createWiper, wipeOnPageHide } from './wipe.js';

export function mountCreate(root) {
  // Clear the form and any shown link when leaving the page (bfcache).
  const wiper = createWiper(root);
  wipeOnPageHide(window, wiper, () => renderForm(root));
  renderForm(root);
}

function renderForm(root) {
  const modeText = h('input', { type: 'radio', name: 'mode', value: 'text', id: 'mode-text', checked: true });
  const modeFile = h('input', { type: 'radio', name: 'mode', value: 'file', id: 'mode-file' });

  const textarea = h('textarea', {
    id: 'content',
    rows: '10',
    spellcheck: 'false',
    autocomplete: 'off',
    placeholder: 'Paste or type your secret here…',
  });
  const textSection = h(
    'div',
    { class: 'stack wide' },
    h('label', { for: 'content', text: 'Text to share' }),
    textarea,
  );

  const fileInput = h('input', { type: 'file', id: 'file' });
  const fileInfo = h('p', { class: 'note', text: `Up to ${LIMIT_TEXTS.size}. The file name is encrypted too.` });
  const fileSection = h(
    'div',
    { class: 'stack wide', hidden: true },
    h('label', { for: 'file', text: 'File to share' }),
    fileInput,
    fileInfo,
  );
  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0];
    fileInfo.className = 'note';
    if (!f) return;
    fileInfo.textContent = `${f.name} (${formatBytes(f.size)})`;
    if (f.size > MAX_CONTENT_BYTES) {
      fileInfo.className = 'note error';
      fileInfo.textContent += ` is too large. The maximum is ${LIMIT_TEXTS.size}.`;
    }
  });

  const setMode = () => {
    textSection.hidden = !modeText.checked;
    fileSection.hidden = !modeFile.checked;
  };
  modeText.addEventListener('change', setMode);
  modeFile.addEventListener('change', setMode);

  const expires = h(
    'select',
    { id: 'expires' },
    EXPIRY_OPTIONS.map((o) =>
      h('option', { value: String(o.seconds), selected: o.seconds === DEFAULT_EXPIRY, text: o.label }),
    ),
  );
  const views = h('input', {
    type: 'number', id: 'views', min: '1', max: String(MAX_VIEWS), step: '1', value: '1', inputmode: 'numeric',
  });
  const password = h('input', { type: 'password', id: 'password', autocomplete: 'new-password' });

  const submit = h('button', { class: 'primary', type: 'submit', text: 'Create secure link' });
  const status = h('p', { class: 'note', role: 'status', 'aria-live': 'polite' });

  const form = h(
    'form',
    { class: 'create', novalidate: true },
    h(
      'fieldset',
      { class: 'segmented' },
      h('legend', { class: 'visually-hidden', text: 'What to share' }),
      modeText, h('label', { for: 'mode-text', text: 'Text' }),
      modeFile, h('label', { for: 'mode-file', text: 'File' }),
    ),
    textSection,
    fileSection,
    h(
      'div',
      { class: 'options' },
      h('div', { class: 'stack' }, h('label', { for: 'expires', text: 'Expires after' }), expires),
      h('div', { class: 'stack' }, h('label', { for: 'views', text: 'Views allowed' }), views),
      h(
        'div',
        { class: 'stack' },
        h('label', { for: 'password', text: 'Password (optional)' }),
        password,
      ),
    ),
    h('p', {
      class: 'note',
      text: `A password must be at least ${MIN_PASSWORD_LENGTH} characters. Send it separately from the link.`,
    }),
    h('div', { class: 'row' }, submit),
    status,
  );

  const setBusy = (busy, message = '') => {
    for (const el of form.querySelectorAll('input, select, textarea, button')) el.disabled = busy;
    status.className = 'note';
    status.textContent = message;
  };
  const fail = (message) => {
    setBusy(false);
    status.className = 'note error';
    status.textContent = message;
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const isFile = modeFile.checked;
    const file = fileInput.files[0];
    const text = textarea.value;
    const options = {
      password: password.value,
      expiresIn: Number(expires.value),
      maxViews: Number(views.value),
    };
    const contentBytes = isFile ? (file ? file.size : 0) : textToBytes(text).length;
    const problem = validateOptions({ contentBytes, ...options });
    if (problem) {
      fail(problem);
      return;
    }

    setBusy(true, options.password ? 'Encrypting… (securing the password takes a moment)' : 'Encrypting…');
    let sealed;
    try {
      const payload = isFile
        ? encodeFilePayload(await fileToBytes(file), { name: file.name, mime: file.type })
        : encodeTextPayload(text);
      sealed = await sealPaste(payload, options);
    } catch {
      fail('Encryption failed in this browser. Nothing was uploaded.');
      return;
    }

    setBusy(true, 'Uploading encrypted data…');
    let res;
    try {
      res = await fetch('/api/pastes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sealed.body),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      fail('Could not reach the server. Check your connection and try again.');
      return;
    }

    if (res.status !== 201) {
      fail(uploadError(res));
      return;
    }
    let id;
    let ownerToken;
    try {
      ({ id, owner_token: ownerToken } = await res.json());
      if (!/^[A-Za-z0-9_-]{22}$/.test(id)) throw new Error();
    } catch {
      fail('The server sent an unexpected response.');
      return;
    }

    // Drop the plaintext from the form before showing the link.
    textarea.value = '';
    fileInput.value = '';
    password.value = '';
    // Remember the owner token (not a key) so this link shows on /dashboard.
    const remembered = typeof ownerToken === 'string' && saveOwnerToken(id, ownerToken);
    renderResult(root, shareLink(window.location.origin, id, sealed.fragment), { ...options, remembered });
  });

  show(
    root,
    h('h1', { text: 'Share a secret' }),
    h('p', {
      text:
        'Your text or file is encrypted in this browser before upload. The server never ' +
        'sees the content or the key, and deletes it after it has been viewed.',
    }),
    LIMITS.demo
      ? h('p', {
          class: 'note',
          text:
            `This is a small public demo. Files can be up to ${LIMIT_TEXTS.size}, links last ` +
            `${LIMIT_TEXTS.longest} at most, and the site may go offline without notice.`,
        })
      : null,
    form,
  );
  textarea.focus();
}

function uploadError(res) {
  const wait = formatWait(Number.parseInt(res.headers.get('Retry-After') || '', 10));
  switch (res.status) {
    case 413:
      return TOO_LARGE;
    case 429:
      return `Upload limit reached for now. Please wait ${wait} and try again.`;
    case 503:
      return `burnbox is at its limit right now. Please wait ${wait} and try again.`;
    case 422:
      return 'The server rejected the request. Please reload the page and try again.';
    default:
      return `Something went wrong (error ${res.status}). Please try again.`;
  }
}

function renderResult(root, link, { password, expiresIn, maxViews, remembered }) {
  const linkField = h('input', {
    type: 'text', id: 'share-link', readonly: true, value: link, spellcheck: 'false', autocomplete: 'off',
  });
  linkField.addEventListener('focus', () => linkField.select());
  const status = h('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
  const copy = h('button', {
    class: 'primary',
    type: 'button',
    text: 'Copy link',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(link);
        status.textContent = 'Copied.';
      } catch {
        linkField.focus();
        status.textContent = 'Press Ctrl+C (or ⌘C) to copy.';
      }
    },
  });
  const expiry = EXPIRY_OPTIONS.find((o) => o.seconds === expiresIn)?.label ?? `${expiresIn} seconds`;

  show(
    root,
    h('h1', { text: 'Your secure link is ready' }),
    h(
      'p',
      { class: 'note warn' },
      'Anyone with this link can open it, so share it over a secure channel ' +
        '(for example an end-to-end encrypted messenger).' +
        (password ? ' Send the password separately, through a different channel.' : ''),
    ),
    h('div', { class: 'stack wide' }, h('label', { for: 'share-link', text: 'Share link' }), linkField),
    h('div', { class: 'row' }, copy, status),
    h('p', {
      class: 'note',
      text:
        `It can be opened ${maxViews === 1 ? 'once' : `${maxViews} times`} and expires after ${expiry}. ` +
        'This link is shown only now: burnbox cannot recover it.',
    }),
    remembered
      ? h(
          'p',
          { class: 'note' },
          'You can watch its views and burn it early from ',
          h('a', { href: '/dashboard', text: 'your links' }),
          ' in this browser.',
        )
      : h('p', {
          class: 'note',
          text: "This browser couldn't save it to your links (storage is blocked), so you can't burn it early from here.",
        }),
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', text: 'Create another', onclick: () => renderForm(root) }),
      h('a', { class: 'button', href: '/dashboard', text: 'Your links' }),
    ),
  );
  linkField.focus();
}
