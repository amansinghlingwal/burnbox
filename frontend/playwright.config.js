// End-to-end tests: real backend + production build served by `vite preview`
// (same headers and /api proxy as deployment), driven in a real browser.
//
//   npm run test:e2e
//
// Uses Playwright's bundled Chromium. Set PW_CHANNEL=msedge (or chrome) to use
// an installed browser instead, e.g. if the bundled one isn't downloaded.

import { defineConfig, devices } from '@playwright/test';
import { readFileSync } from 'node:fs';
import Module from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

// Specs live in /tests/e2e (outside this package), so let them resolve
// '@playwright/test' from frontend/node_modules. Workers inherit NODE_PATH.
process.env.NODE_PATH = fileURLToPath(new URL('./node_modules', import.meta.url));
Module._initPaths();

const API_PORT = 8765;
const WEB_PORT = 4175;
// The public site, with the settings file its image uses. See public-site.spec.js.
const PUBLIC_API_PORT = 8766;
const PUBLIC_WEB_PORT = 4176;
const PUBLIC_SETTINGS = parseEnv(readFileSync(new URL('../deploy/public-site.settings', import.meta.url), 'utf8'));
// Backslashes on Windows: cmd.exe would read "/Scripts" as a switch.
const PYTHON = process.platform === 'win32' ? '.venv\\Scripts\\python.exe' : '.venv/bin/python';
// Fresh throwaway database per run.
const DB = join(tmpdir(), `burnbox-e2e-${process.pid}-${Date.now()}.db`);

const api = (port, env) => ({
  command: `${PYTHON} -m uvicorn --factory app.main:create_app --host 127.0.0.1 --port ${port} --no-access-log`,
  cwd: '../backend',
  url: `http://127.0.0.1:${port}/api/health`,
  env,
  reuseExistingServer: false,
  timeout: 60_000,
});
const web = (port, build, outDir, apiPort) => ({
  command: `${build} && npx vite preview --outDir ${outDir} --port ${port} --strictPort`,
  url: `http://localhost:${port}/`,
  env: { BURNBOX_API_URL: `http://127.0.0.1:${apiPort}` },
  reuseExistingServer: false,
  timeout: 120_000,
});

export default defineConfig({
  testDir: '../tests/e2e',
  timeout: 60_000,
  // CI machines have no GPU, so the shaders run in software and a frame can block
  // for seconds. Wait longer there, and retry a test before calling it broken.
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${WEB_PORT}`,
    channel: process.env.PW_CHANNEL || undefined,
    // The home-page intro is switched off (its "Don't show again" preference)
    // for every test except tests/e2e/intro.spec.js, which starts clean.
    storageState: fileURLToPath(new URL('../tests/e2e/storage-state.json', import.meta.url)),
    // Software WebGL so the intro's shaders run in the bundled headless
    // Chromium. An installed browser (PW_CHANNEL=msedge|chrome) uses the GPU.
    launchOptions: process.env.PW_CHANNEL
      ? {}
      : { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] },
    // Traces and videos would capture decrypted test content; keep them off.
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'default', testIgnore: /public-site\.spec\.js$/ },
    { name: 'public', testMatch: /public-site\.spec\.js$/, use: { baseURL: `http://localhost:${PUBLIC_WEB_PORT}` } },
  ],
  webServer: [
    api(API_PORT, { BURNBOX_DB: DB, TRUSTED_PROXY_COUNT: '0' }),
    web(WEB_PORT, 'npx vite build', 'dist', API_PORT),
    api(PUBLIC_API_PORT, { ...PUBLIC_SETTINGS, BURNBOX_DB: `${DB}-public` }),
    web(PUBLIC_WEB_PORT, 'npm run build:public -- --outDir dist-public', 'dist-public', PUBLIC_API_PORT),
  ],
});
