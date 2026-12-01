# burnbox — project rules

burnbox is a zero-knowledge encrypted paste and file-drop app. These rules are
non-negotiable; every change must follow them.

## Zero-knowledge guarantees
- The server must never receive plaintext or the encryption key. Encryption and
  decryption happen only in the browser.
- The key lives in the URL fragment (`#key`). Never send it in a query string,
  path, or request body.

## Cryptography
- Use `window.crypto.subtle` only. Do not use any third-party crypto libraries.
- Use AES-256-GCM with a fresh 96-bit random IV (`crypto.getRandomValues`) for
  every encryption. Never reuse an IV.

## Logging and errors
- Never log request bodies, ciphertext, or full URLs.
- Secrets and user data must never appear in error messages.

## Testing
- Write tests for all crypto code.

## Layout
- `backend/`  — Python FastAPI app, SQLite storage (Redis optional later)
- `frontend/` — browser client (Vite + vanilla JS)
- `tests/`    — test suites (`tests/backend`, `tests/frontend`, `tests/e2e`)
