// Dashboard: /dashboard
//
// Lists the links created in this browser, using the owner tokens saved in
// localStorage (owners.js). Shows metadata only: status, views used, time left.
// The links themselves (and their #keys) are never stored, so they cannot be
// reopened from here; a paste can only be watched and burned early.

import { h, show } from './dom.js';
import { LIMITS } from './limits.js';
import { forgetOwnerToken, loadOwnerTokens, storageAvailable } from './owners.js';

const CONCURRENCY = 4;
const STATUS_LABEL = { active: 'Active', burned: 'Burned', expired: 'Expired', gone: 'Gone' };

/** "2d 3h", "1h 04m", "4m 05s", "12s" for a positive duration in ms. */
export function formatRemaining(ms) {
  if (!(ms > 0)) return '0s';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const hrs = Math.floor((s % 86400) / 3600);
  const min = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (d > 0) return `${d}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${pad(min)}m`;
  if (min > 0) return `${min}m ${pad(sec)}s`;
  return `${sec}s`;
}

/** Status as the user should see it right now (an active paste can run out
 * of time between refreshes). */
export function effectiveStatus(paste, now = Date.now()) {
  if (paste.status === 'active' && Date.parse(paste.expires_at) <= now) return 'expired';
  return paste.status;
}

export function viewsLabel({ views, max_views: max }) {
  return `${views} of ${max} view${max === 1 ? '' : 's'} used`;
}

const fmtDate = (iso) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// ---- API --------------------------------------------------------------------

const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });
const fetchOpts = { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' };

async function fetchOwned(token) {
  const res = await fetch('/api/owner/pastes', { ...fetchOpts, headers: authHeaders(token) });
  if (res.status === 404) return { gone: true };
  if (res.status === 429) return { retryAfter: Number.parseInt(res.headers.get('Retry-After') || '', 10) || 60 };
  if (!res.ok) return { error: res.status };
  const { pastes } = await res.json();
  return { paste: pastes[0] };
}

async function burnOwned(id, token) {
  return fetch(`/api/owner/pastes/${encodeURIComponent(id)}`, {
    ...fetchOpts,
    method: 'DELETE',
    headers: authHeaders(token),
  });
}

/** Run fn over items with at most `limit` in flight. */
async function eachLimited(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

// ---- page ---------------------------------------------------------------------

export function mountDashboard(root) {
  const entries = loadOwnerTokens();
  const intro = h('p', {
    text:
      'Links you created in this browser. You can see how many views each has used, how long ' +
      'it has left, and burn it early.',
  });
  const storageNote = h(
    'p',
    { class: 'note dash-note' },
    'This list lives only in this browser. Clearing your browser data (or using another browser) ' +
      'removes it, and you lose the ability to burn these links early. The links themselves keep ' +
      `working until they are read${LIMITS.reports ? ', expire or are reported' : ' or expire'}. ` +
      'burnbox never stores the links or their keys, so ' +
      'they cannot be reopened from here.',
  );

  if (!storageAvailable()) {
    show(
      root,
      h('h1', { text: 'Your links' }),
      h('p', { class: 'note warn', text: 'This browser is blocking site storage, so burnbox cannot remember your links here.' }),
      storageNote,
    );
    root.firstElementChild.classList.add('dashboard');
    return;
  }

  if (entries.length === 0) {
    show(
      root,
      h('h1', { text: 'Your links' }),
      h(
        'div',
        { class: 'dash-empty' },
        h('h2', { text: 'No links from this browser yet' }),
        h('p', {
          text: 'Create a link and it will appear here, so you can watch its views and burn it before anyone else opens it.',
        }),
        h('a', { class: 'button primary', href: '/new', text: 'Create a link' }),
      ),
      storageNote,
    );
    root.firstElementChild.classList.add('dashboard');
    return;
  }

  const list = h('ul', { class: 'link-cards', 'aria-label': 'Your links' });
  const summary = h('p', { class: 'note', role: 'status', 'aria-live': 'polite', text: `Checking ${entries.length} link${entries.length === 1 ? '' : 's'}…` });
  show(
    root,
    h('div', { class: 'dash-head' }, h('h1', { text: 'Your links' }), h('a', { class: 'button primary', href: '/new', text: 'Create a link' })),
    intro,
    summary,
    list,
    storageNote,
  );
  root.firstElementChild.classList.add('dashboard');

  const cards = entries.map((entry) => {
    const card = createCard(entry);
    list.append(card.el);
    return card;
  });

  // One timer drives every countdown.
  const timer = setInterval(() => cards.forEach((c) => c.tick()), 1000);
  window.addEventListener('pagehide', () => clearInterval(timer), { once: true });

  eachLimited(cards, CONCURRENCY, (c) => c.refresh()).then(() => {
    const active = cards.filter((c) => c.status() === 'active').length;
    summary.textContent = `${cards.length} link${cards.length === 1 ? '' : 's'}, ${active} still active.`;
  });
}

function createCard({ id, token }) {
  let paste = null;
  let gone = false;

  const badge = h('span', { class: 'badge', text: '…' });
  const created = h('p', { class: 'card-meta', text: 'Loading…' });
  const viewsText = h('span', { class: 'views-text' });
  const progress = h('progress', { max: '1', value: '0', 'aria-label': 'Views used' });
  const timeLeft = h('p', { class: 'time-left' });
  const message = h('p', { class: 'card-msg', role: 'status', 'aria-live': 'polite' });

  const burn = h('button', { type: 'button', class: 'danger', text: 'Burn now' });
  const confirm = h('button', { type: 'button', class: 'danger strong', text: 'Yes, burn it', hidden: true });
  const cancel = h('button', { type: 'button', text: 'Cancel', hidden: true });
  const forget = h('button', { type: 'button', text: 'Remove from list', hidden: true });
  const actions = h('div', { class: 'card-actions' }, burn, confirm, cancel, forget);

  const el = h(
    'li',
    { class: 'link-card', 'data-id': id },
    h('div', { class: 'card-top' }, h('code', { class: 'card-id', text: `/p/${id}` }), badge),
    created,
    h('div', { class: 'views' }, viewsText, progress),
    timeLeft,
    message,
    actions,
  );

  const status = () => (gone ? 'gone' : paste ? effectiveStatus(paste) : 'loading');

  function render() {
    const st = status();
    el.dataset.status = st;
    badge.textContent = STATUS_LABEL[st] ?? '…';
    badge.className = `badge badge-${st}`;
    if (paste) {
      created.textContent = `Created ${fmtDate(paste.created_at)}`;
      viewsText.textContent = viewsLabel(paste);
      progress.max = paste.max_views;
      progress.value = paste.views;
    }
    if (gone) {
      created.textContent = 'No longer on the server';
      viewsText.textContent = '';
      timeLeft.textContent = 'Its record was deleted a day after it expired.';
    }
    const active = st === 'active';
    burn.hidden = !active || !confirm.hidden;
    forget.hidden = active || st === 'loading';
    if (!active) {
      confirm.hidden = true;
      cancel.hidden = true;
    }
    tick();
  }

  function tick() {
    if (!paste || gone) return;
    const st = effectiveStatus(paste);
    if (st !== el.dataset.status) render();
    if (st === 'active') timeLeft.textContent = `Expires in ${formatRemaining(Date.parse(paste.expires_at) - Date.now())}`;
    else if (st === 'burned') {
      timeLeft.textContent = LIMITS.reports && paste.views < paste.max_views
        ? 'Burned early, by you or after a report. Its content has been deleted.'
        : 'Burned: its content has been deleted.';
    }
    else if (st === 'expired') timeLeft.textContent = `Expired ${fmtDate(paste.expires_at)}`;
  }

  async function refresh() {
    message.textContent = '';
    let result;
    try {
      result = await fetchOwned(token);
    } catch {
      message.textContent = 'Could not reach the server.';
      return;
    }
    if (result.gone) {
      gone = true;
      forgetOwnerToken(id); // the server has nothing left for this token
    } else if (result.retryAfter) {
      message.textContent = `Too many requests. Try again in ${result.retryAfter} seconds.`;
      setTimeout(refresh, result.retryAfter * 1000);
    } else if (result.error) {
      message.textContent = `Could not load (error ${result.error}).`;
    } else {
      paste = result.paste;
    }
    render();
  }

  burn.addEventListener('click', () => {
    burn.hidden = true;
    confirm.hidden = false;
    cancel.hidden = false;
    message.textContent = 'Burn it now? No one will be able to open it again.';
    confirm.focus();
  });
  cancel.addEventListener('click', () => {
    confirm.hidden = true;
    cancel.hidden = true;
    message.textContent = '';
    render();
    burn.focus();
  });
  confirm.addEventListener('click', async () => {
    confirm.disabled = cancel.disabled = true;
    message.textContent = 'Burning…';
    let res;
    try {
      res = await burnOwned(id, token);
    } catch {
      message.textContent = 'Could not reach the server.';
      confirm.disabled = cancel.disabled = false;
      return;
    }
    confirm.disabled = cancel.disabled = false;
    if (res.ok) {
      paste = await res.json();
      message.textContent = 'Burned. The link no longer works.';
    } else if (res.status === 404) {
      gone = true;
      forgetOwnerToken(id);
      message.textContent = '';
    } else if (res.status === 429) {
      message.textContent = `Too many requests. Try again in ${res.headers.get('Retry-After') || 60} seconds.`;
    } else {
      message.textContent = `Could not burn it (error ${res.status}).`;
    }
    confirm.hidden = true;
    cancel.hidden = true;
    render();
  });
  forget.addEventListener('click', () => {
    forgetOwnerToken(id);
    el.remove();
  });

  render();
  return { el, refresh, tick, status };
}
