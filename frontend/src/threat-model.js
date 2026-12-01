// Threat model page: /threat-model
//
// Rendered from the project README at build time (Vite `?raw` import), so the
// README stays the single source of truth.

import readme from '../../README.md?raw';
import { h } from './dom.js';
import { extractSection, renderMarkdown } from './markdown.js';

export function mountThreatModel(root) {
  const body = h('div', { class: 'doc' });
  body.append(
    h('h1', { text: 'Threat model' }),
    h('p', {
      text:
        'What burnbox protects, what the server can and cannot see, and the limits you ' +
        'should know before sharing anything. From the project README.',
    }),
    renderMarkdown(document, extractSection(readme, 'Threat model')),
    h('h2', { id: 'known-limitations', text: 'Known limitations' }),
    renderMarkdown(document, extractSection(readme, 'Known limitations')),
    h('p', {}, h('a', { class: 'button primary', href: '/new', text: 'Create a link' })),
  );
  root.replaceChildren(h('main', { class: 'card' }, body));
}
