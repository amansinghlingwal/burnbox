# burnbox security review

Date: 2026-11-26 · Scope: whole repository (`backend/`, `frontend/`, `tests/`, dependencies).
Method: manual review, plus a second independent review pass, live probing of
the running dev servers, `npm audit`, and an OSV.dev lookup of every installed
Python package.

**Summary:** no High findings. All four Medium findings are fixed with
regression tests. Four of the six Low findings (L2, L3, L4, L5) are also fixed;
L1, L6 and the three Info findings are documented and still open. The owner
token design behind the dashboard is reviewed in its own section below. The core
zero-knowledge properties held up: the key and plaintext never reach the
server, logs or storage.

The public demo was reviewed on 2026-12-28, see
[its own section](#public-demo-2026-12-28).

| ID | Severity | Finding | Status |
|----|----------|---------|--------|
| M1 | Medium | No storage quota: disk can be filled | **Fixed** |
| M2 | Medium | Rate limit ran after the 10 MB body was read and parsed | **Fixed** |
| M3 | Medium | Missing security headers (HSTS, nosniff, frame-ancestors, …) on API and page | **Fixed** (deployment note below) |
| M4 | Medium | Dev dependencies with known CVEs (Vite 8.3.0, Vitest 4.1.11) | **Fixed** |
| L1 | Low | Key remains in browser history / synced history | Open (inherent) |
| L2 | Low | Deleted ciphertext can remain in SQLite free pages and WAL | **Fixed** |
| L3 | Low | DELETE needs no owner token and is not rate limited | **Fixed** (owner tokens) |
| L4 | Low | Decrypted content can be restored from back/forward cache | **Fixed** |
| L5 | Low | File names can contain bidi/invisible characters (`invoice‮fdp.exe`) | **Fixed** |
| L6 | Low | Python dependencies are unpinned (`>=`), no lock file | Partly fixed (Docker builds pinned) |
| I1 | Info | Ciphertext length reveals plaintext length | Open |
| I2 | Info | Server compromise can serve malicious JS (inherent to web crypto) | Open |
| I3 | Info | In-process rate limiter is per worker | Open (documented) |
| C1 | Medium | No cap on bandwidth sent out: repeated reads of a large paste (cost to the operator) | **Fixed** (2026-12-01) |
| C2 | Medium | Unbounded concurrent uploads buffered in memory: crash by many slow uploads | **Fixed** (2026-12-01) |
| C3 | Low | Free file hosting for abuse (malware, illegal content) on your server and domain | Open (operational, see below), smaller on the public demo |
| P1 | Low | nginx error lines held the visitor's address and a link's id | **Fixed** (2026-12-28) |
| P2 | Low | A failed request cost the reader the key, and so the paste | **Fixed** (2026-12-28) |
| P3 | Info | Ciphertext can lie in nginx's temporary files for a moment | Open |

---

## Medium

### M1: No storage quota (disk exhaustion). Fixed
**Where:** `backend/app/store.py` `create()`; `backend/app/main.py`.
**Issue:** one IP could store 10 creates/min × 10 MB, kept up to 24 h. That is
about 144 GB per IP per day, with no global cap. A few IPs, or IPv6 /64s, could
fill the disk and take the service down.
**Fix:** `PasteStore(max_total_bytes=...)` caps the total ciphertext of live
(unexpired) pastes. It defaults to 1 GiB and is set with
`BURNBOX_MAX_STORAGE_BYTES`. The check and the insert run in one
`BEGIN IMMEDIATE` transaction, so concurrent creates cannot overshoot. When
full, the API returns `503` with `Retry-After: 60`. Expired and burned pastes
free space immediately.
**Tests:** `tests/backend/test_security_fixes.py`:
- `test_storage_quota_rejects_create_with_503_and_retry_after`
- `..._frees_space_when_pastes_expire`
- `..._frees_space_when_pastes_are_burned`
- `..._holds_under_concurrent_creates` (30 threads, exactly 10 succeed)
- `..._must_be_positive`
- `..._env_var_is_validated`
- `..._defaults_to_1_gib`

### M2: Rate limit enforced only after the body was buffered and parsed. Fixed
**Where:** `backend/app/main.py` used a FastAPI dependency for the limit.
**Issue:** FastAPI reads and parses the body before running dependencies. A
client already over its limit could still make the server buffer 10 MB, parse
the JSON and base64-decode it on every request. This was confirmed: invalid
JSON from a rate-limited client got a 422, not a 429. Many such connections at
once are a cheap memory and CPU DoS.
**Fix:** a new `RateLimitMiddleware` (`backend/app/middleware.py`) runs before
`BodySizeLimitMiddleware` and returns 429 without reading a single body byte.
Middleware order is now:
`access log → security headers → rate limit → body size → app`.
The `RateLimiter` interface is now async, so a Redis implementation will not
block the event loop. It also rejects `limit <= 0`, which used to crash with
`IndexError` on a misconfigured limit.
**Tests:**
- `test_rate_limited_client_gets_429_without_body_being_parsed`: invalid JSON
  and an oversized body both get 429.
- `test_rate_limit_middleware_never_reads_the_body_when_limited`: zero
  `receive()` calls.
- `test_rate_limit_middleware_ignores_unmatched_routes`
- `test_non_positive_rate_limits_are_rejected_at_startup`
- `test_limiter_rejects_non_positive_limit`
- The existing `tests/backend/test_ratelimit.py` tests still pass against the
  new middleware.

### M3: Missing or weak security headers. Fixed
**Where:** the API only sent `Cache-Control`, `Pragma` and `Referrer-Policy`,
and only on `/api`. Nothing served the HTML page with headers at all. The meta
CSP in `index.html` cannot express `frame-ancestors`.
**Issue:**
- No HSTS: a network attacker could downgrade the connection to HTTP, inject a
  script and read `location.hash`, which is the key.
- No `frame-ancestors` or `X-Frame-Options`: the view page could be framed,
  allowing clickjacking (for example, tricking someone into clicking "Open
  paste" and burning it).
- No `nosniff`.
**Fix:**
- **API** (`SECURITY_HEADERS` in `backend/app/middleware.py`): every response,
  including 404/405/413/422/429/503, gets these headers:
  - `Cache-Control: no-store`
  - `Referrer-Policy: no-referrer`
  - `X-Content-Type-Options: nosniff`
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains`
  - `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  - `X-Frame-Options: DENY`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Resource-Policy: same-origin`
  - `Permissions-Policy`
- **Page** (`frontend/security-headers.js`): the same set, with the page CSP
  plus `frame-ancestors 'none'`. The Vite dev and preview servers send it.
**Deployment:** the Compose `web` container (nginx) sends exactly these
headers, generated at build time from `frontend/security-headers.js`. Any
other host must send them as well.
**Tests:**
- `test_security_headers_on_every_kind_of_response`: 201, 200, 404, 422, 503,
  429, 413, 405 and a non-API path.
- `test_security_headers_are_not_duplicated`
- `test_expected_header_values`
- `tests/frontend/security-headers.test.js`: the meta CSP equals `PAGE_CSP`;
  the header CSP adds `frame-ancestors 'none'`; the policy has no
  `unsafe-inline`, `unsafe-eval` or external origins; HSTS, nosniff,
  no-referrer and no-store are set; Vite dev and preview use the headers.
- Verified live with `curl -I` against both servers, and the view page works
  under the header CSP.

### M4: Dependencies with known CVEs. Fixed
**Where:** `frontend/package.json`.
**Issue:** `npm audit` reported:
- **Vite 8.3.0 (High):**
  - `launch-editor` command-argument escaping issues on Windows
  - files outside `server.fs.allow` could be served
  - a cross-origin script issue
- **Vitest 4.1.11 / `@vitest/mocker` (Moderate):** code injection through
  mock registration, and a Windows path traversal.

All of these affect only the dev server and test runner, not the built site.
That is still Medium here, because this project is developed on Windows.
**Fix:** pinned `vite@8.3.8` and `vitest@4.1.12`. `npm audit fix` suggested
Vite 8.4.0, but it was published today; 8.3.8 is outside the vulnerable range
(8.3.0 to 8.3.2) and has been out for two weeks.
**Result:** `npm audit`: 0 vulnerabilities. OSV.dev: no known vulnerabilities
in any of the 28 installed Python packages (FastAPI 0.165.0, Starlette 1.10.0,
Pydantic 2.14.4, Uvicorn 0.54.0, and so on).
**Tests:** the full frontend suite (74 tests) passes on the new versions.

---

## Low

### L2: Data remanence in SQLite. Fixed
**Issue:** without `secure_delete`, SQLite only marks deleted pages free, so the
ciphertext of burned or expired pastes stayed in the database file. In WAL
mode, the original page images also stayed in `-wal` until a checkpoint.
**Fix** (`backend/app/store.py`, `backend/app/main.py`):
- `PRAGMA secure_delete=ON` on every connection, so deleted content is
  overwritten with zeros, including overflow pages for large pastes.
- A new `PasteStore.checkpoint()` runs `wal_checkpoint(TRUNCATE)` from the
  60-second cleanup loop, which empties the WAL.
- Also fixed: `PasteStore.__init__` now closes its setup connection.
- Still recommended: exclude the database from backups and snapshots.
**Tests** (`tests/backend/test_data_remanence.py`): each test writes a 20 KB
ciphertext made of a random marker, then scans the raw `.db`, `-wal` and `-shm`
bytes.
- **Sanity check:** the marker is found while the paste is live.
- **Wiped:** the marker is gone after a burn, a manual delete and an expiry.
- **WAL:** the checkpoint truncates the `-wal` file, and the cleanup loop runs
  the checkpoint.
- **Proof the tests work:** with `secure_delete` turned off, 4 of these tests
  fail.

### L4: Decrypted content restorable via back/forward cache. Fixed
**Issue:** decrypted text stayed in the DOM and memory, so Back/Forward could
restore it on a shared device.
**Fix** (`frontend/src/wipe.js`, `frontend/src/view.js`):
- On `pagehide`, the page removes the decrypted DOM and zeroes the plaintext
  buffer. File bytes are a view of that buffer, so they are zeroed too.
- If a page is still restored from bfcache, it shows "Paste closed" instead.
- Together with `Cache-Control: no-store` from M3 and the key being removed
  from the history entry, Back now loads a fresh page that has no key and shows
  no plaintext. Verified in the browser.
- **Limit:** JavaScript strings, such as decrypted text, cannot be zeroed. They
  are released for garbage collection once the DOM is cleared.
**Tests** (`tests/frontend/wipe.test.js`): buffers zeroed and root cleared;
decoded file bytes zeroed through the shared buffer; wipe on `pagehide`;
restore notice only when a wiped page comes back from bfcache; unsubscribe.

### L5: Bidi and invisible characters in file names. Fixed
**Issue:** a sender could name a file `invoice<U+202E>fdp.exe`, which displays
as `invoiceexe.pdf` but saves as `.exe`.
**Fix:** `sanitizeFilename` (`frontend/src/payload.js`) NFC-normalizes the name
and removes bidi controls (U+061C, U+200E/F, U+202A–U+202E, U+2066–U+2069),
zero-width and invisible format characters (U+200B–U+200D, U+2060–U+206F,
U+FEFF, soft hyphen, Hangul fillers, variation selectors and others). Names are
sanitized both when encoding and when decoding, so a malicious sender's raw
payload is cleaned too. Verified in the browser: the name now shows as
`invoicefdp.exe`.
**Tests** (`tests/frontend/payload.test.js`): RLO, RLI/PDI, zero-width
characters, BOM, LRM/RLM/ALM, soft hyphen, names made only of invisible
characters, legitimate Cyrillic, Arabic and Japanese names that must be kept,
and decoding a malicious payload.

### L3: Unauthenticated, unlimited DELETE. Fixed
**Issue:** `DELETE /api/pastes/<id>` needed only the id. The id is in the URL
path, so it can appear in proxy or CDN logs, and anyone who saw it could burn
the paste.
**Fix:** that endpoint is gone (it now returns 405). Burning early is
`DELETE /api/owner/pastes/<id>` with the owner token, limited to 10 per minute
per IP. See [Owner tokens](#owner-tokens-the-your-links-dashboard).
**Tests:** `test_unauthenticated_delete_is_not_allowed`,
`test_wrong_token_cannot_burn`, `test_burn_requires_a_token`,
`test_owner_endpoints_are_rate_limited`.

### Open

- **L1: key in browser history.** `replaceState` (`frontend/src/view.js`
  `takeFragment`) removes the key from the address bar and the current history
  entry. The original URL is still recorded in global and synced history at
  navigation time, before any script runs. This is inherent to fragment keys.
  *Mitigation:* use the password option for sensitive pastes; suggest opening
  links in a private window.
- **L6: unpinned Python dependencies.** `backend/requirements.txt` uses `>=`.
  *Partly fixed:* the Docker build installs with `-c backend/constraints.txt`,
  which holds the exact tested versions. Still open: a lock file for local
  installs, and `pip-audit` / `npm audit` in CI.

## Cost and abuse review (2026-12-01)

Question asked: can an attacker abuse burnbox to cost the operator money or take
it down? burnbox holds no secrets, calls no paid APIs and has no accounts or
payments, so there is nothing to steal that is worth money. The cost risks are
**bandwidth, disk and memory** on the server it runs on. Re-checked: no secrets
or personal paths in the repository, all SQL parameterized, `npm audit` clean,
Python packages pinned to current releases for Docker builds.

### C1: No cap on bandwidth sent out. Fixed
**Issue:** rate limits counted requests, not bytes. One client could create one
7 MB paste with 100 views and read it 30 times a minute. Measured against the
real app: **294 MB sent per minute from a single IP, ~18 GB an hour**, and with
no ceiling across many IPs (100 IPs: ~1.8 TB an hour). On hosts that bill for
outbound traffic (AWS, GCP and Azure charge roughly $0.08 to $0.12 per GB) that
is a direct bill for the operator.
**Fix:** `backend/app/budget.py`: two sliding-window egress budgets, checked
before a view is used up: per client IP (default 200 MiB per hour) and for the
whole server (default 20 GiB per day, so at most ~600 GB a month whatever the
number of attackers). Counts the real response size (base64 in JSON). A refused
read keeps its view and returns 429 or 503 with `Retry-After`; the viewer says
"wait about N minutes, the paste has not been opened". Configurable with
`BURNBOX_CLIENT_EGRESS_BYTES_PER_HOUR` and `BURNBOX_MAX_EGRESS_BYTES_PER_DAY`.
**Trade-off:** an attacker who spends the daily budget can make reads fail for
everyone until it refills. That is a denial of service, but a bounded, free one
for you instead of an unbounded bill. Size the daily budget to your host.
**Tests:** `tests/backend/test_cost_protection.py` (one client pulling a big paste
over and over; rotating IPs hitting the server ceiling; a refused read keeps its
view; missing pastes cost nothing; a paste larger than a whole budget is still
readable once).

### C2: Unbounded concurrent uploads in memory. Fixed
**Issue:** each upload is buffered in memory (up to 10 MB, plus parsing
copies), and nginx streams bodies to the backend so that rate limits apply first.
Many slow uploads at once from many IPs could exhaust memory and crash the
server (or, on an autoscaling host, scale it up and bill for it).
**Fix:** at most 16 uploads are handled at a time (`BURNBOX_MAX_CONCURRENT_UPLOADS`);
the rest get an immediate 503 with `Retry-After`, before any body is read. nginx
caps open API connections per client address (`limit_conn`, 12) and drops
stalled uploads (`client_body_timeout 20s`). Docker Compose sets `mem_limit:
768m` and `pids_limit: 128` on the backend, so a worst case restarts the
container instead of the host.
**Tests:** `test_uploads_over_the_concurrency_cap_get_a_quick_503`,
`test_reads_are_not_counted_against_the_upload_cap`.

### C3: Free file hosting for abuse. Open (operational)
Anyone can upload up to 10 MB that lasts up to a day. Because content is
encrypted, you cannot scan it, so burnbox could be used to pass around malware
or illegal files under your domain. Your host may then receive abuse reports or
suspend the account. Mitigations outside the code: publish a contact address for
abuse reports, keep the 24 h expiry and view limits, and burn reported links
(they can be deleted from the database by id). The public demo has smaller
limits and a report page, see [Public demo](#public-demo-2026-12-28).

### Already bounded (checked)
- **Disk:** live ciphertext is capped (`BURNBOX_MAX_STORAGE_BYTES`, 1 GiB);
  burned rows keep only metadata for a day; the WAL is truncated every minute.
- **CPU:** no server-side crypto; PBKDF2 runs in the visitor's browser.
- **Rate limiter memory:** a few timestamps per IP (IPv6 per /64), swept every minute.

### What to do when you deploy
- Prefer a host with **flat-rate bandwidth** (most VPS plans include 1 to 20 TB),
  or set **billing alerts and a spending cap** with your provider.
- Set `BURNBOX_MAX_EGRESS_BYTES_PER_DAY` to what your plan includes.
- Keep `TRUSTED_PROXY_COUNT` exact: too high lets clients spoof IPs and get a
  fresh per-IP budget each request (the server-wide budget still holds).

---

## Public demo (2026-12-28)

Question asked: what changes when anyone on the internet can use burnbox without
an account, on a free host with 256 MB of memory?

### Smaller limits
All of them are in `deploy/public-site.settings`: 2 MB per upload, links for up
to an hour and up to 5 views, 200 MB stored in total, 20 MiB of downloads per IP
an hour and 1 GiB a day for the whole site, so one visitor can't use up the day
for everyone. The page and the server read the same file, and the server checks
every limit itself.

Two rules are new:
- **Uploads per IP.** `UploadBudget` (`backend/app/budget.py`) allows 21 MiB of
  ciphertext per IP an hour, enough for ten files of the full size. Before, one
  visitor could fill the storage for everyone within a few minutes.
- **No dead links.** When the daily download budget is used up, the server
  refuses a new link that would expire before anyone could open it (`503`).

To save memory, both budgets merge entries that lie close together. Bytes can
therefore stop counting a little early: 2.5 seconds for an hourly budget, one
minute for the daily one.

**Tests:** `test_public_limits.py`, `test_cost_protection.py`,
`tests/e2e/public-site.spec.js`.

### Reports, and why they need no owner token
`POST /api/reports` deletes a paste by its id alone. L3 removed an endpoint that
did the same, so this is on purpose and only exists where `BURNBOX_REPORTS=1`:
- Whoever knows the id can already use the paste up by opening it, at most 5
  times on the public demo. Deleting it is no new power.
- The people who need it are those who were sent something harmful. They don't
  have the owner token.
- The answer is the same whether the paste existed or not. 10 reports per IP a
  minute, at most 1 KB each, and they never wait for an upload slot.
- The browser drops the key from the pasted link and sends only the id. The
  server refuses a request with anything else in it.

**Trade-off:** someone who sees a link's id, for example in a proxy's log, can
delete the paste.
**Tests:** `test_reports.py`, `tests/frontend/link.test.js`,
`tests/e2e/public-site.spec.js`.

### P1: nginx error lines named visitors and links. Fixed
**Issue:** the README promises that addresses and ids are never logged. nginx's
access log keeps that promise, its error log didn't. A line such as "limiting
connections" ends with the client's address and the request line, and for a read
that includes the paste's id.
**Fix:** `error_log stderr emerg` for everything that handles requests, in both
nginx configs. Failures of nginx itself, such as a crashed worker, are still
logged.
**Trade-off:** a problem with one request now shows only as a status code in the
access log.
**Tests:** `security-headers.test.js` checks both configs.
`tests/image/check_image.py` makes nginx refuse a request and then searches the
whole log for every id and address it used.

### P2: A failed request cost the reader the paste. Fixed
**Issue:** when the connection dropped or a limit was reached, the page told the
reader to reload. The key had already been taken out of the address bar (see L1),
so the reload couldn't decrypt anything, although no view had been used.
**Fix:** a "Try again" button repeats the request with the key that is still in
the tab's memory. The key is not stored anywhere else. When the connection drops
while the paste is on its way, that view is used up, and the page says so. Trying
again then helps if the link allows more views.
**Tests:** `tests/e2e/public-site.spec.js` (no connection, a connection that
drops halfway, `429`, `503`, `502`).

### P3: Ciphertext in nginx's temporary files. Open
nginx puts a large upload or download into a file in `/tmp` until the transfer
ends. With Docker Compose `/tmp` is memory. On the public demo it can be a disk,
and nginx doesn't overwrite a file before it deletes it, as SQLite does here
(L2). So the ciphertext of a burned paste can stay on that disk for a while.
Without the key nobody can read it.

---

## Info

- **I1:** there is no padding, so ciphertext length reveals content length.
  Pad the payload to size buckets if that matters.
- **I2:** like every browser-crypto app, a compromised server or CDN can serve
  JavaScript that steals keys. The protections are HSTS (M3), a strict CSP, and
  possibly Subresource Integrity or signed builds later.
- **I3:** the in-process rate limiter counts per worker. Use a shared
  (Redis) `RateLimiter` before running more than one worker. This is noted in
  the README.

---

## Owner tokens (the "Your links" dashboard)

**Design.**
- **Issuing:** `POST /api/pastes` generates `secrets.token_urlsafe(32)` (256
  random bits) and returns it **once** as `owner_token`. Only `SHA-256(token)`
  is stored, in `owner_hash`.
- **Storage in the browser:** the browser keeps the token in `localStorage`
  under `burnbox:owner:<paste id>`. It never stores the link or its key.
- **Endpoints:** `GET /api/owner/pastes` and `DELETE /api/owner/pastes/<id>`
  read `Authorization: Bearer <token>`. A missing header gets `401`. A
  malformed, wrong or unknown token gets the same `404` as a missing paste, so
  the response doesn't reveal whether the paste exists.
- **What owners can see:** `id, created_at, expires_at, max_views, views,
  status`. Never ciphertext, IV or salt.
- **Status needs tombstones:** when a paste is burned or expires, its
  ciphertext, IV and salt are wiped immediately (zeroed on disk by
  `secure_delete`; the disk-remanence tests cover this). A metadata-only row
  stays until 24 hours after its expiry time, then it is deleted.

**Why these choices.**
- **SHA-256, not a password hash:** the token is 256 bits of randomness, so
  there is nothing to brute-force. A slow hash (bcrypt, Argon2) would add cost
  and no protection. A leaked database gives an attacker hashes they cannot
  invert.
- **Constant-time comparison:** `burn_owned` loads the row by id and checks
  the hash with `hmac.compare_digest`. `list_owned` finds candidates through an
  index on `owner_hash` and still checks each with `compare_digest` before
  returning it. The index lookup's timing can't leak anything useful, because
  the attacker would have to produce SHA-256 preimages of a secret 256-bit
  value. A test spies on `compare_digest` to confirm both paths use it.
- **Bearer header, not a cookie:** browsers don't attach it automatically, so
  there is no CSRF. It also never appears in URLs, so it can't leak through
  logs, history or `Referer`. The access log records route templates only. A
  test asserts the token and the paste id never appear in log output or error
  bodies.
- **Rate limits:** listing gets 30 per minute and burning 10 per minute per
  IP, in their own buckets. Both are enforced before the request body is read
  (M2).

**Tradeoffs and residual risks.**
- **`localStorage` and XSS:** any script running on the origin can read the
  tokens. Impact: it could list and burn your pastes. It cannot decrypt them,
  because the tokens are not keys and no links are stored. Mitigation: the
  strict CSP (`script-src 'self'`, no inline code, no third-party scripts)
  and no `innerHTML` anywhere. This is why the tokens were judged acceptable
  in `localStorage` while keys never are.
- **Shared devices:** anyone using the same browser profile can see the list
  and burn the pastes. They can't read them.
- **Lost tokens:** clearing site data, private windows, or another device or
  browser means losing the ability to burn early. The UI says so on the
  dashboard and after creating a link.
- **Metadata retention:** a tombstone keeps id, timestamps, view counts and
  status for up to 24 hours after expiry. Before, the row disappeared the
  moment a paste was burned. This is a small increase in what a database
  snapshot reveals: that a paste existed and how many times it was opened, but
  no content.
- **Linkability:** tokens are per paste, so the server cannot link two pastes
  to the same browser. The cost is one request per link on the dashboard: past
  30 links in a minute, some refreshes get `429`, shown on the card with a
  retry.
- **Token in transit:** the token is sent on every dashboard load, so it needs
  HTTPS (HSTS, M3) to stay secret.

---

## Checklist results

| Check | Result |
|---|---|
| Key or plaintext reaching backend, logs or storage | **Not found.** Crypto runs only in `crypto.js` and `view.js`. The key is in the fragment, which browsers never send. `extra="forbid"` rejects a stray `key` field. The server stores only ciphertext, IV and salt. The access log records route templates only, uvicorn's access log is off, and 422 errors don't echo input. File name and MIME type are inside the ciphertext. Residual risk: browser history (L1). |
| Non-constant-time comparisons on IDs or tokens | **OK.** Owner-token hashes are compared with `hmac.compare_digest` (see Owner tokens). Pastes are looked up by 128-bit random id through SQLite's index; a lookup timing side channel can't recover an unguessable id. |
| Race conditions in view counting | **None found.** `BEGIN IMMEDIATE` plus `UPDATE … WHERE views < max_views AND expires_at > ? RETURNING` serializes consumption. Tested with 32 threads (database) and 16 threads (HTTP); max_views is never exceeded. HEAD returns 405 and does not burn a view. |
| CSP and security headers | **Were missing; fixed in M3.** The page CSP blocks inline scripts and styles and all external origins (`default-src 'none'`, `script-src 'self'`, no `unsafe-*`). |
| URL fragment leaking through Referer | **Cannot leak.** Browsers strip fragments from Referer by spec. In addition there is `<meta name="referrer" content="no-referrer">`, `referrerPolicy: 'no-referrer'` on the fetch, `Referrer-Policy: no-referrer` headers, and the page loads no third-party resources or links. Confirmed in the browser: requests carried no fragment. |
| IV reuse | **None.** Every `encrypt()` draws a fresh 12-byte IV from `crypto.getRandomValues`, and 1,000 encryptions gave 1,000 unique IVs (test). Each content key encrypts one message, and each password-wrapping key, from a fresh salt, wraps one key. |
| PBKDF2 iterations and salt | **OK.** PBKDF2-SHA-256 with 600,000 iterations, matching current OWASP guidance. The salt is 16 random bytes; `deriveKeyFromPassword` rejects anything under 16, and the server accepts 16 to 64. The derived key cannot be exported. |
| Dependency CVEs | **Found and fixed (M4).** Python: none. |
| Logs and analytics (final pass) | **Clean.** The frontend makes only same-origin `/api` requests: no analytics, beacons or third-party scripts, and no `console` logging. The backend has six log calls, all carrying only counts, route templates, status codes and timings. `test_full_flow_writes_no_secrets_to_any_log` captures every logger through create, read, owner list, burn and error paths and finds no id, owner token, ciphertext or IV. `opentelemetry-api` is installed as a FastAPI dependency, but it is the no-op API only: no SDK or exporter is installed, so nothing is sent. Remove it only if FastAPI stops requiring it. |
| CSP after the redesign (final pass) | **Holds.** The only addition is `font-src 'self'` for self-hosted fonts. `tests/e2e/csp.spec.js` runs against the production build on every page. Inline `<script>`, inline handlers, string `setTimeout`, inline `<style>` and `style` attributes, and external scripts, images, fonts and `fetch` are all refused, and the app itself causes no violations. |
