import { defineConfig } from 'vite';
import { SECURITY_HEADERS } from './security-headers.js';
import { siteSettings } from './site-settings.js';

// Where /api is proxied in dev and preview. The end-to-end tests point this at
// their own backend instance.
const API_URL = process.env.BURNBOX_API_URL || 'http://127.0.0.1:8000';

export default defineConfig({
  // The limits the page states (see src/limits.js).
  define: { __BURNBOX_SITE__: JSON.stringify(siteSettings(process.env)) },
  server: {
    port: 5174,
    strictPort: true,
    headers: SECURITY_HEADERS,
    // Dev only: forward API calls to the FastAPI backend (python -m app).
    proxy: { '/api': API_URL },
    // The threat-model page imports ../README.md at build time.
    fs: { allow: ['.', '../README.md'] },
  },
  preview: {
    headers: SECURITY_HEADERS,
    proxy: { '/api': API_URL },
  },
});
