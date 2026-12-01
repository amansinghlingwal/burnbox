// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractSection, renderInline, renderMarkdown } from '../../frontend/src/markdown.js';

// Minimal DOM for the renderer (it only needs createElement/TextNode/Fragment).
class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; }
  append(...nodes) {
    for (const n of nodes) {
      if (n.tag === '#fragment') this.children.push(...n.children);
      else this.children.push(n);
    }
  }
  set textContent(t) { this.children = [{ tag: '#text', text: t }]; }
  set href(v) { this.attrs.href = v; }
  set rel(v) { this.attrs.rel = v; }
  set className(v) { this.attrs.class = v; }
  get text() { return this.children.map((c) => c.text ?? c.textAll).join(''); }
  get textAll() { return this.children.map((c) => (c.tag === '#text' ? c.text : c.textAll)).join(''); }
}
const doc = {
  createElement: (t) => new Node(t),
  createTextNode: (text) => ({ tag: '#text', text }),
  createDocumentFragment: () => new Node('#fragment'),
};
const tags = (node) => node.children.map((c) => c.tag);
const find = (node, tag) => {
  const out = [];
  const walk = (n) => { if (n.tag === tag) out.push(n); (n.children || []).forEach(walk); };
  walk(node);
  return out;
};

const readme = readFileSync(fileURLToPath(new URL('../../README.md', import.meta.url)), 'utf8');

describe('extractSection', () => {
  it('returns the lines of a ## section up to the next ## heading', () => {
    const md = '# T\n## A\none\n### sub\ntwo\n## B\nthree';
    expect(extractSection(md, 'A')).toEqual(['one', '### sub', 'two']);
    expect(extractSection(md, 'B')).toEqual(['three']);
    expect(extractSection(md, 'Missing')).toEqual([]);
  });

  it('finds the README sections the threat-model page shows', () => {
    expect(extractSection(readme, 'Threat model').join('\n')).toMatch(/The server can see/);
    expect(extractSection(readme, 'Known limitations').join('\n')).toMatch(/Anyone with the link/);
  });
});

describe('renderInline', () => {
  it('renders bold, code and safe links as elements, everything else as text', () => {
    const frag = renderInline(doc, 'a **b** `c` [d](https://e.example) [f](SECURITY_REVIEW.md) <img src=x>');
    expect(tags(frag)).toEqual(['#text', 'strong', '#text', 'code', '#text', 'a', '#text', '#text', '#text']);
    const [link] = find(frag, 'a');
    expect(link.attrs).toEqual({ href: 'https://e.example', rel: 'noopener noreferrer' });
    // relative repo links become plain text; HTML stays text, never markup
    expect(frag.textAll).toContain('f');
    expect(frag.textAll).toContain('<img src=x>');
    expect(find(frag, 'img')).toHaveLength(0);
  });

  it('only links https: and #anchors', () => {
    for (const href of ['javascript:alert(1)', 'http://x.example', 'data:text/html,x', '/local']) {
      expect(find(renderInline(doc, `[x](${href})`), 'a')).toHaveLength(0);
    }
    expect(find(renderInline(doc, '[x](#threat-model)'), 'a')).toHaveLength(1);
  });
});

describe('renderMarkdown', () => {
  it('renders headings, paragraphs, lists with continuations, and tables', () => {
    const md = [
      '### Title',
      'para one',
      'continues here.',
      '',
      '- item **one**',
      '  continued',
      '- item two',
      '',
      '| A | B |',
      '|---|---|',
      '| 1 | `2` |',
    ];
    const out = renderMarkdown(doc, md);
    expect(tags(out)).toEqual(['h3', 'p', 'ul', 'div']);
    expect(out.children[1].textAll).toBe('para one continues here.');
    const items = find(out, 'li');
    expect(items.map((li) => li.textAll)).toEqual(['item one continued', 'item two']);
    expect(find(out, 'th').map((t) => t.textAll)).toEqual(['A', 'B']);
    expect(find(out, 'td').map((t) => t.textAll)).toEqual(['1', '2']);
  });

  it('renders the README threat model with its table and lists', () => {
    const out = renderMarkdown(doc, extractSection(readme, 'Threat model'));
    expect(find(out, 'table')).toHaveLength(1);
    expect(find(out, 'li').length).toBeGreaterThan(4);
  });
});
