// Tiny DOM helpers shared by the pages. Only textContent and real attributes:
// no innerHTML, no inline event handlers, no inline styles (the CSP forbids
// them anyway, and user content must never be parsed as HTML).

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c != null) el.append(c);
  }
  return el;
}

export function show(root, ...children) {
  root.replaceChildren(h('main', { class: 'card' }, ...children));
}

export function showMessage(root, title, body, tone = 'info', ...extra) {
  show(root, h('h1', { text: title }), h('p', { class: `note ${tone}`, text: body }), ...extra);
}

/** Seconds from a response's Retry-After header, NaN without one. */
export function retryAfter(res) {
  return Number.parseInt(res.headers.get('Retry-After') || '', 10);
}

/** A Retry-After value in words: "30 seconds", "about 4 minutes", "a minute". */
export function formatWait(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'a minute';
  if (seconds < 90) return `${seconds} seconds`;
  if (seconds < 5400) return `about ${Math.ceil(seconds / 60)} minutes`;
  return `about ${Math.ceil(seconds / 3600)} hours`;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
