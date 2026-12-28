// burnbox frontend entry point: a tiny path router.
// All crypto uses Web Crypto (crypto.subtle) only. See ../CLAUDE.md.

import { mountCreate } from './create.js';
import { mountDashboard } from './dashboard.js';
import { h } from './dom.js';
import { mountHome } from './home.js';
import { webglAvailable } from './intro/gl.js';
import { readIntroFlags, shouldShowIntro } from './intro/should-show.js';
import { LIMITS } from './limits.js';
import { parsePastePath } from './link.js';
import { mountReport } from './report.js';
import { mountThreatModel } from './threat-model.js';
import { mountInvalid, mountView } from './view.js';

const root = document.querySelector('#app');
const { pathname } = window.location;
const id = parsePastePath(pathname);

if (LIMITS.reports) {
  document.querySelector('.site-footer nav').append(
    id
      ? h('a', { href: `/report#${id}`, text: 'Report this link' })
      : h('a', { href: '/report', text: 'Report a link' }),
  );
}

// Mark the current page in the navigation.
for (const a of document.querySelectorAll('.site-nav a, .site-footer a')) {
  if (a.getAttribute('href') === pathname) a.setAttribute('aria-current', 'page');
}

if (id || pathname.startsWith('/p/')) {
  // Pasting a link into a tab that is already on that path only changes the
  // hash, which does not reload the page. Reload so the new fragment is read.
  window.addEventListener('hashchange', () => window.location.reload());
  if (id) mountView(root, id);
  else mountInvalid(root);
} else if (pathname === '/new' || pathname === '/new/') {
  mountCreate(root);
} else if (pathname === '/dashboard' || pathname === '/dashboard/') {
  mountDashboard(root);
} else if (pathname === '/threat-model' || pathname === '/threat-model/') {
  mountThreatModel(root);
} else if (LIMITS.reports && (pathname === '/report' || pathname === '/report/')) {
  mountReport(root);
} else {
  mountHome(root);
  maybeStartIntro();
}

/** The WebGL intro (draw to decrypt, hold to burn) plays over the home page
 * once per session. Its code is loaded only when it will actually run. */
function maybeStartIntro() {
  const conditions = {
    pathname,
    search: window.location.search,
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    ...readIntroFlags(),
  };
  // Probe WebGL (it creates a throwaway context) only if everything else says yes.
  if (!shouldShowIntro({ ...conditions, webgl: true })) return;
  if (!shouldShowIntro({ ...conditions, webgl: webglAvailable() })) return;
  import('./intro/intro.js')
    .then(({ startIntro }) => startIntro())
    .catch(() => {
      /* the plain home page is already there */
    });
}
