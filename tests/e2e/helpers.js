// Helpers for the end-to-end tests.
//
// createPaste() makes a paste through the API with the exact code the create
// page uses (share.js: encrypt locally, upload ciphertext only, key in the
// fragment). Tests that are about the create page itself drive the UI instead.

import { encodeTextPayload, encodeFilePayload } from '../../frontend/src/payload.js';
import { sealPaste } from '../../frontend/src/share.js';

/**
 * @param request Playwright APIRequestContext (uses the test's baseURL)
 * @returns {Promise<{id: string, path: string, link: string, fragment: string, body: object}>}
 */
export async function createPaste(request, { text, file, password = '', maxViews = 1, expiresIn = 3600 } = {}) {
  const payload = file
    ? encodeFilePayload(file.bytes, { name: file.name, mime: file.mime })
    : encodeTextPayload(text);
  const { body, fragment } = await sealPaste(payload, { password, maxViews, expiresIn });

  const res = await request.post('/api/pastes', { data: body });
  if (res.status() !== 201) throw new Error(`create failed: HTTP ${res.status()}`);
  const { id } = await res.json();
  const path = `/p/${id}`;
  return { id, path, link: `${path}#${fragment}`, fragment, body };
}

/** Create a paste through the create page UI and return the share link it shows. */
export async function createViaUi(page, { text, file, password, maxViews, expires } = {}) {
  await page.goto('/new');
  if (file) {
    await page.getByText('File', { exact: true }).click();
    await page.getByLabel('File to share').setInputFiles(file);
  } else {
    await page.getByLabel('Text to share').fill(text);
  }
  if (expires) await page.getByLabel('Expires after').selectOption({ label: expires });
  if (maxViews) await page.getByLabel('Views allowed').fill(String(maxViews));
  if (password) await page.getByLabel('Password (optional)').fill(password);
  await page.getByRole('button', { name: 'Create secure link' }).click();
  const linkField = page.getByLabel('Share link');
  await linkField.waitFor();
  return linkField.inputValue();
}
