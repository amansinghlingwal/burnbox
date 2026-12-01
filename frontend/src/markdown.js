// A deliberately tiny Markdown renderer for our own README (trusted, but still
// rendered safely): it builds DOM nodes with textContent only, never innerHTML.
//
// Supports what the README's threat model uses: ## / ### headings, paragraphs,
// "- " lists (with indented continuation lines), tables, **bold**, `code` and
// [links](url). Only absolute https: links and in-page #anchors become links;
// relative links (to other repository files) are rendered as plain text.

/** Return the lines of the `## <title>` section, without its heading. */
export function extractSection(markdown, title) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `## ${title}`);
  if (start === -1) return [];
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;

export function renderInline(doc, text) {
  const frag = doc.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    if (m.index > last) frag.append(doc.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith('**')) {
      const el = doc.createElement('strong');
      el.append(renderInline(doc, tok.slice(2, -2)));
      frag.append(el);
    } else if (tok.startsWith('`')) {
      const el = doc.createElement('code');
      el.textContent = tok.slice(1, -1);
      frag.append(el);
    } else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      if (/^https:\/\//.test(href) || /^#[\w-]+$/.test(href)) {
        const a = doc.createElement('a');
        a.href = href;
        if (href.startsWith('https:')) a.rel = 'noopener noreferrer';
        a.append(renderInline(doc, label));
        frag.append(a);
      } else {
        frag.append(renderInline(doc, label));
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) frag.append(doc.createTextNode(text.slice(last)));
  return frag;
}

function cells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

/** Render Markdown lines to a DocumentFragment. */
export function renderMarkdown(doc, lines) {
  const out = doc.createDocumentFragment();
  let i = 0;
  const el = (tag, text) => {
    const e = doc.createElement(tag);
    if (text !== undefined) e.append(renderInline(doc, text));
    return e;
  };

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^-{3,}$/.test(line.trim())) {
      i++;
    } else if (/^#{2,3} /.test(line)) {
      const level = line.startsWith('### ') ? 'h3' : 'h2';
      out.append(el(level, line.replace(/^#{2,3} /, '')));
      i++;
    } else if (line.trim().startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(lines[i++]);
      const wrap = doc.createElement('div');
      wrap.className = 'table-wrap';
      const table = doc.createElement('table');
      const thead = doc.createElement('thead');
      const tr = doc.createElement('tr');
      for (const c of cells(rows[0])) tr.append(el('th', c));
      thead.append(tr);
      const tbody = doc.createElement('tbody');
      for (const r of rows.slice(2)) {
        const row = doc.createElement('tr');
        for (const c of cells(r)) row.append(el('td', c));
        tbody.append(row);
      }
      table.append(thead, tbody);
      wrap.append(table);
      out.append(wrap);
    } else if (/^- /.test(line)) {
      const ul = doc.createElement('ul');
      while (i < lines.length && /^- /.test(lines[i])) {
        let item = lines[i++].slice(2);
        while (i < lines.length && /^ {2,}\S/.test(lines[i]) && !/^ {2,}- /.test(lines[i])) {
          item += ` ${lines[i++].trim()}`;
        }
        ul.append(el('li', item));
        while (i < lines.length && !lines[i].trim() && /^- /.test(lines[i + 1] || '')) i++;
      }
      out.append(ul);
    } else {
      let para = line.trim();
      i++;
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{2,3} |- |\|)/.test(lines[i].trim())
      ) {
        para += ` ${lines[i++].trim()}`;
      }
      out.append(el('p', para));
    }
  }
  return out;
}
