import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PAGE_CSP, SECURITY_HEADERS } from '../../frontend/security-headers.js';
import viteConfig from '../../frontend/vite.config.js';

const indexHtml = readFileSync(
  fileURLToPath(new URL('../../frontend/index.html', import.meta.url)),
  'utf8',
);

function metaCsp(html) {
  const m = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
  return m ? m[1] : null;
}

const directives = (csp) =>
  Object.fromEntries(
    csp.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
      const [name, ...values] = d.split(/\s+/);
      return [name, values];
    }),
  );

describe('page security headers', () => {
  it('meta CSP in index.html matches PAGE_CSP exactly', () => {
    expect(metaCsp(indexHtml)).toBe(PAGE_CSP);
  });

  it('header CSP adds frame-ancestors none (meta CSP cannot)', () => {
    const csp = directives(SECURITY_HEADERS['Content-Security-Policy']);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
  });

  it('CSP blocks inline code and external origins', () => {
    const csp = directives(PAGE_CSP);
    expect(csp['default-src']).toEqual(["'none'"]);
    for (const d of ['script-src', 'style-src', 'connect-src', 'img-src']) {
      expect(csp[d], d).toEqual(["'self'"]);
    }
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['font-src']).toEqual(["'self'"]); // self-hosted fonts only
    expect(csp['base-uri']).toEqual(["'none'"]);
    expect(csp['form-action']).toEqual(["'none'"]);
    expect(PAGE_CSP).not.toMatch(/unsafe-inline|unsafe-eval|\*|https?:|data:/);
  });

  it('sends HSTS, nosniff, no-referrer and no-store', () => {
    expect(SECURITY_HEADERS['Strict-Transport-Security']).toMatch(/^max-age=\d{8,}; includeSubDomains$/);
    expect(SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
    expect(SECURITY_HEADERS['Referrer-Policy']).toBe('no-referrer');
    expect(SECURITY_HEADERS['Cache-Control']).toBe('no-store');
  });

  it('index.html also sets no-referrer and loads no external resources', () => {
    expect(indexHtml).toMatch(/<meta name="referrer" content="no-referrer"/);
    expect(indexHtml).not.toMatch(/(src|href)="(https?:)?\/\//);
    expect(indexHtml).not.toMatch(/<script>(?!<\/script>)/); // no inline script bodies
  });

  it('Vite dev and preview servers send the headers', () => {
    expect(viteConfig.server.headers).toBe(SECURITY_HEADERS);
    expect(viteConfig.preview.headers).toBe(SECURITY_HEADERS);
  });
});

describe('nginx header lines', async () => {
  const { nginxHeaderLines } = await import('../../frontend/scripts/nginx-headers.mjs');

  it('generates one add_header ... always line per security header', () => {
    const lines = nginxHeaderLines();
    expect(lines).toHaveLength(Object.keys(SECURITY_HEADERS).length);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(lines).toContain(`add_header ${name} "${value}" always;`);
    }
  });

  it('refuses header values that could break out of the nginx directive', () => {
    expect(() => nginxHeaderLines({ X: 'a" ; return 200' })).toThrow();
    expect(() => nginxHeaderLines({ X: 'a\nb' })).toThrow();
    expect(() => nginxHeaderLines({ X: '$request_uri' })).toThrow();
    expect(() => nginxHeaderLines({ 'Bad Name': 'x' })).toThrow();
  });
});

/** An nginx config without its comments. */
const nginxConfig = (path) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8').replace(/(^|\s)#.*$/gm, '');
const COMPOSE = nginxConfig('frontend/nginx.conf'); // goes into the http part of the image's own config
const [PUBLIC_MAIN, PUBLIC_SITE] = nginxConfig('deploy/nginx.conf').split(/^http \{$/m);

describe.each([
  ['docker-compose', COMPOSE],
  ['the public site', PUBLIC_SITE],
])('nginx config of %s', (_, conf) => {
  it('applies the headers to the app and asset locations', () => {
    const includes = conf.match(/include \/etc\/nginx\/snippets\/security-headers\.conf;/g) || [];
    expect(includes).toHaveLength(2);
    expect(conf).toMatch(/location \/ \{[^}]*try_files \$uri \/index\.html;/); // SPA fallback for /p/<id>
  });

  it('never logs request paths or addresses', () => {
    const logFormat = /log_format burnbox ([^;]+);/.exec(conf)[1];
    expect(logFormat).not.toMatch(/\$request\b|\$request_uri|\$uri|\$args|\$query_string|\$http_|addr|forwarded/);
    expect(conf.match(/access_log [^;]+;/g)).toEqual(['access_log /dev/stdout burnbox;']);
    // nginx puts the visitor's address and the request line, with a link's id,
    // into its error lines. Only failures of nginx itself may be logged.
    expect(conf.match(/error_log [^;]+;/g)).toEqual(['error_log stderr emerg;']);
  });
});

it("the public site compresses the page's own files and nothing else", () => {
  expect(/location \/assets\/ \{([^}]*)\}/.exec(PUBLIC_SITE)[1]).toMatch(/gzip on;/);
  expect(PUBLIC_SITE.match(/gzip on;/g)).toHaveLength(1);
});

it('the public site logs a crashed nginx worker, which has no request in its line', () => {
  expect(PUBLIC_MAIN.match(/error_log [^;]+;/g)).toEqual(['error_log stderr alert;']);
});

describe('whose address the server sees', () => {
  it('docker-compose: nginx adds the address it sees to the list', () => {
    expect(COMPOSE).toMatch(/proxy_request_buffering off;/);
    expect(COMPOSE).toMatch(/proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/);
  });

  it("the public site: only the entry the host's proxy wrote, the last one", () => {
    expect(PUBLIC_SITE).toMatch(/real_ip_header X-Forwarded-For;/);
    expect(PUBLIC_SITE).toMatch(/real_ip_recursive off;/);
    expect(PUBLIC_SITE).toMatch(/proxy_set_header X-Forwarded-For \$remote_addr;/);
  });
});
