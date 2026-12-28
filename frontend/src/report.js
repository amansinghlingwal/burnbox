// Report page: /report, or /report#<id> with the link filled in.
//
// Whoever has a link can have what it holds deleted for everyone. Only the id
// goes to the server. The rest of a pasted link, with the key, stays in the
// field until its id is found, and then the field is cleared.

import { formatWait, h, retryAfter, show, showMessage } from './dom.js';
import { pasteIdFromLink } from './link.js';
import { createWiper, wipeOnPageHide } from './wipe.js';

export function mountReport(root) {
  // The field may hold a link with its key: clear it when leaving (bfcache).
  const wiper = createWiper(root);
  wipeOnPageHide(window, wiper, () => renderForm(root));
  window.addEventListener('hashchange', () => renderForm(root));
  renderForm(root);
}

function renderForm(root) {
  const { hash, host, origin } = window.location;
  const field = h('input', {
    type: 'text', id: 'report-link', autocomplete: 'off', spellcheck: 'false', placeholder: `${origin}/p/…`,
  });
  const { id: linked } = pasteIdFromLink(hash.slice(1), host);
  if (linked) field.value = `${origin}/p/${linked}`;
  const status = h('p', { class: 'note', role: 'status', 'aria-live': 'polite' });

  const form = h(
    'form',
    { class: 'stack wide', novalidate: true },
    h('label', { for: 'report-link', text: 'Link' }),
    field,
    h('div', { class: 'row' }, h('button', { type: 'submit', class: 'danger', text: 'Delete what it holds' })),
    status,
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const { id, problem } = pasteIdFromLink(field.value, host);
    if (problem) {
      status.className = 'note error';
      status.textContent = problem === 'other-site'
        ? `That link belongs to another site. Only links that start with ${origin}/p/ can be reported here.`
        : `That is not a link from this site. It should start with ${origin}/p/.`;
      return;
    }
    field.value = '';
    renderConfirm(root, id);
  });

  show(
    root,
    h('h1', { text: 'Report a link' }),
    h('p', {
      text:
        'Did a burnbox link bring you something harmful or illegal? Paste it here to delete what it holds. ' +
        'It is deleted for everyone right away and cannot be restored. ' +
        'The part after the # is the key. It stays in your browser.',
    }),
    form,
  );
  field.focus();
}

function renderConfirm(root, id) {
  const yes = h('button', { type: 'button', class: 'danger strong', text: 'Yes, delete it' });
  const cancel = h('button', { type: 'button', text: 'Cancel', onclick: () => renderForm(root) });
  const status = h('p', { class: 'note', role: 'status', 'aria-live': 'polite' });
  yes.addEventListener('click', async () => {
    yes.disabled = cancel.disabled = true;
    status.className = 'note';
    status.textContent = 'Deleting…';
    const problem = await sendReport(id);
    if (!problem) {
      showMessage(root, 'Link reported', 'Thank you. If that link still worked, it is deleted now.');
      return;
    }
    yes.disabled = cancel.disabled = false;
    status.className = 'note error';
    status.textContent = problem;
  });

  show(
    root,
    h('h1', { text: 'Delete it for everyone?' }),
    h(
      'p',
      { class: 'report-target' },
      'This deletes what ',
      h('code', { text: `${window.location.host}/p/${id}` }),
      ' holds. It cannot be restored.',
    ),
    h('div', { class: 'row' }, yes, cancel),
    status,
  );
  yes.focus();
}

/** @returns {Promise<string|null>} what went wrong, in words, or null */
async function sendReport(id) {
  let res;
  try {
    res = await fetch('/api/reports', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    return 'Could not reach the server. Check your connection and try again.';
  }
  if (res.status === 202) return null;
  if (res.status === 429) return `Too many reports for now. Please wait ${formatWait(retryAfter(res))} and try again.`;
  return `Something went wrong (error ${res.status}). Please try again.`;
}
