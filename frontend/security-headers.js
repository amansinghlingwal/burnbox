// HTTP security headers for the HTML page and its assets.
//
// Used by the Vite dev and preview servers (vite.config.js). Whatever serves
// the built frontend in production (reverse proxy, CDN, static host) MUST send
// these same headers. See SECURITY_REVIEW.md.
//
// PAGE_CSP must match the <meta http-equiv="Content-Security-Policy"> in
// index.html (a test checks this). The meta tag is a fallback if a host forgets
// the header, but meta CSP cannot express frame-ancestors, so only the header
// version stops clickjacking.

export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self'",
  "font-src 'self'", // self-hosted fonts in src/styles/fonts
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

export const SECURITY_HEADERS = {
  'Content-Security-Policy': `${PAGE_CSP}; frame-ancestors 'none'`,
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // Ignored by browsers over plain HTTP; takes effect once served over HTTPS.
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  // The page shows decrypted content: never store it in any cache.
  'Cache-Control': 'no-store',
};
