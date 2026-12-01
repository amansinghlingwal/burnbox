import { defineConfig } from 'vitest/config';

// Tests live in /tests/frontend at the repo root (see CLAUDE.md).
// The 'node' environment provides the same WebCrypto API (crypto.subtle) as browsers.
export default defineConfig({
  test: {
    dir: '..',
    include: ['tests/frontend/**/*.test.js'],
    environment: 'node',
  },
});
