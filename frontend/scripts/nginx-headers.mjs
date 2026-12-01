// Print nginx `add_header` lines for the page's security headers, generated
// from security-headers.js so nginx, Vite and the tests share one definition.
// Used by the frontend Dockerfile: node scripts/nginx-headers.mjs > security-headers.conf
import { SECURITY_HEADERS } from '../security-headers.js';

export function nginxHeaderLines(headers = SECURITY_HEADERS) {
  return Object.entries(headers).map(([name, value]) => {
    if (/["\\\r\n;{}$]/.test(value.replace(/; /g, ' ')) || !/^[A-Za-z-]+$/.test(name)) {
      throw new Error(`Header ${name} cannot be safely written to nginx config`);
    }
    // `always` adds the header to error responses (404, 5xx) too.
    return `add_header ${name} "${value}" always;`;
  });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('nginx-headers.mjs')) {
  process.stdout.write(
    '# Generated from frontend/security-headers.js. Do not edit.\n' + nginxHeaderLines().join('\n') + '\n',
  );
}
