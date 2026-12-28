// View page: /p/<id>#<fragment>
//
// Everything sensitive happens here in the browser. The key comes from the URL
// fragment (never sent to the server), is removed from the address bar
// immediately, and is only ever held in memory.

import { base64urlDecode, decrypt, unwrapContentKey } from './crypto.js';
import { parseFragment } from './link.js';
import { decodePayload } from './payload.js';
import { createWiper, wipeOnPageHide } from './wipe.js';
import { formatBytes, formatWait, h, retryAfter, show, showMessage } from './dom.js';

const GONE_TITLE = 'This paste is gone';
const GONE_BODY =
  'This paste was already opened, has expired or was removed. Pastes are deleted from the server ' +
  'after their last allowed view or when their time runs out, and cannot be recovered.';

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Read and immediately remove the fragment from the address bar and history entry. */
export function takeFragment() {
  const hash = window.location.hash;
  if (hash) {
    history.replaceState(history.state, '', window.location.pathname + window.location.search);
  }
  return parseFragment(hash);
}

export function mountView(root, id) {
  const fragment = takeFragment();

  // Clear decrypted content when leaving the page (bfcache, shared devices).
  const wiper = createWiper(root);
  wipeOnPageHide(window, wiper, () =>
    showMessage(
      root,
      'Paste closed',
      'Decrypted content is cleared when you leave this page, so it cannot be ' +
        'restored with the Back button. The paste may no longer exist on the server.',
      'warn',
    ),
  );

  if (!fragment) {
    // Do NOT fetch: that would use up a view we can never decrypt.
    showMessage(
      root,
      'This link is incomplete',
      'The decryption key is missing or damaged. Make sure you copied the whole link, ' +
        'including everything after the "#". The paste has not been opened.',
      'warn',
    );
    return;
  }

  // Ask before fetching: fetching uses up a view. This also keeps link
  // previewers and scanners that run scripts from burning the paste.
  show(
    root,
    h('h1', { text: 'You received a burnbox paste' }),
    h('p', {
      text:
        'Opening it counts as a view. It may be deleted from the server right after, ' +
        'so save anything you need.',
    }),
    openButton('Open paste', root, id, fragment, wiper),
  );
}

/** Used again after a failed request. A reload could not help: the key is gone
 * from the address bar and lives only in this tab's memory. */
function openButton(text, root, id, fragment, wiper) {
  const button = h('button', { class: 'primary', type: 'button', text });
  button.addEventListener('click', () => {
    button.disabled = true;
    button.textContent = 'Opening…';
    fetchPaste(root, id, fragment, wiper);
  });
  return button;
}

async function fetchPaste(root, id, fragment, wiper) {
  const failed = (title, body, tone) =>
    showMessage(root, title, body, tone, openButton('Try again', root, id, fragment, wiper));

  let res;
  try {
    res = await fetch(`/api/pastes/${encodeURIComponent(id)}`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    failed('Could not reach the server', 'Check your connection and try again.', 'error');
    return;
  }

  if (res.status === 404) {
    showMessage(root, GONE_TITLE, GONE_BODY, 'warn');
    return;
  }
  if (res.status === 429 || res.status === 503) {
    // Rate or bandwidth limit: nothing was opened and the link still works.
    const wait = retryAfter(res);
    failed(
      res.status === 429 ? 'Too many requests' : 'Busy right now',
      `Please wait ${formatWait(wait)} and try again. The paste has not been opened` +
        (wait >= 90 ? ', but it may expire before then.' : '.'),
      'warn',
    );
    return;
  }
  if (!res.ok) {
    failed(
      'Something went wrong',
      `The server returned an error (${res.status}). Please try again in a moment.`,
      'error',
    );
    return;
  }

  let data;
  try {
    data = await res.json();
    data = {
      ciphertext: base64urlDecode(data.ciphertext),
      iv: base64urlDecode(data.iv),
      salt: data.salt ? base64urlDecode(data.salt) : null,
      hasPassword: data.has_password === true,
    };
  } catch {
    failed(
      'The paste did not arrive in full',
      'The connection may have dropped on the way. That can use up a view. ' +
        'If the link allows more, you can try again.',
      'error',
    );
    return;
  }

  const linkHasPassword = fragment.kind === 'wrapped';
  if (data.hasPassword !== linkHasPassword || (data.hasPassword && !data.salt)) {
    showMessage(
      root,
      'This link does not match the paste',
      'The link appears to be damaged, so the paste cannot be decrypted.',
      'error',
    );
    return;
  }

  if (data.hasPassword) {
    showPasswordPrompt(root, data, fragment, wiper);
  } else {
    await decryptAndShow(root, data, fragment.key, wiper);
  }
}

function showPasswordPrompt(root, data, fragment, wiper) {
  const input = h('input', {
    type: 'password',
    id: 'password',
    autocomplete: 'off',
    required: true,
    autofocus: true,
  });
  const button = h('button', { class: 'primary', type: 'submit', text: 'Unlock' });
  const status = h('p', { class: 'note', role: 'status', 'aria-live': 'polite' });

  const form = h(
    'form',
    { class: 'stack' },
    h('label', { for: 'password', text: 'Password' }),
    input,
    button,
    status,
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = input.value;
    if (!password) return;
    input.disabled = button.disabled = true;
    status.className = 'note';
    status.textContent = 'Unlocking… (this takes a moment)';

    let contentKey;
    try {
      contentKey = await unwrapContentKey(fragment.wrappedKey, fragment.wrapIv, data.salt, password);
    } catch {
      input.disabled = button.disabled = false;
      input.value = '';
      input.focus();
      status.className = 'note error';
      status.textContent =
        'Wrong password. The paste is still loaded in this tab, so you can try again.';
      return;
    }
    await decryptAndShow(root, data, contentKey, wiper);
  });

  show(
    root,
    h('h1', { text: 'This paste is password protected' }),
    h('p', {
      text: 'It has already been downloaded to this tab. Enter the password to decrypt it. ' +
        "Don't close or reload the tab until you're done.",
    }),
    form,
  );
  input.focus();
}

async function decryptAndShow(root, data, key, wiper) {
  let payload;
  try {
    // Tracked so it is zeroed on pagehide. File bytes are a view of this buffer.
    const plaintext = wiper.track(await decrypt(data.ciphertext, data.iv, key));
    payload = decodePayload(plaintext);
  } catch {
    showMessage(
      root,
      'Could not decrypt this paste',
      'The link may be incomplete or damaged, or the data was altered.',
      'error',
    );
    return;
  }

  if (payload.type === 'text') showText(root, payload.text);
  else showFile(root, payload);
}

function showText(root, text) {
  const pre = h('pre', { class: 'paste-text', tabindex: '0', 'aria-label': 'Paste contents' });
  pre.textContent = text;
  const status = h('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
  const copy = h('button', {
    type: 'button',
    text: 'Copy',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = 'Copied.';
      } catch {
        status.textContent = 'Copy failed. Select the text and copy it manually.';
      }
    },
  });
  show(
    root,
    h('h1', { text: 'Decrypted paste' }),
    h('p', { class: 'note warn', text: 'This may have been the last view. Copy what you need now.' }),
    pre,
    h('div', { class: 'row' }, copy, status),
  );
}

function showFile(root, { name, mime, bytes }) {
  const download = h('button', {
    class: 'primary',
    type: 'button',
    text: 'Download file',
    onclick: () => {
      // Always use octet-stream, never the sender's MIME type: a blob: URL runs
      // in our origin, so an attacker-supplied text/html "file" opened directly
      // could execute script here. octet-stream forces a download.
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: name, hidden: true });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  });
  show(
    root,
    h('h1', { text: 'Decrypted file' }),
    h('p', { class: 'note warn', text: 'This may have been the last view. Download the file now.' }),
    h(
      'dl',
      { class: 'meta' },
      h('dt', { text: 'Name' }), h('dd', { text: name }),
      h('dt', { text: 'Size' }), h('dd', { text: formatBytes(bytes.length) }),
      h('dt', { text: 'Type' }), h('dd', { text: mime }),
    ),
    download,
  );
}

/** For /p/<something> paths that are not a valid paste id. */
export function mountInvalid(root) {
  takeFragment();
  showMessage(root, GONE_TITLE, GONE_BODY, 'warn');
}
