# burnbox

Zero-knowledge, burn-after-reading pastes and file drops. Text and files are
encrypted **in your browser** before upload. The server stores only ciphertext
it cannot decrypt, and deletes it after the last allowed view or when it
expires.

**Try it: [burnbox-5e81c0.dockhold.app](https://burnbox-5e81c0.dockhold.app).**
This is a small public demo on a free host. Files can be up to 2 MB, and links
last for up to an hour and up to 5 views. It may go offline without notice.

| What the server can see | Opening a paste |
|---|---|
| <img src="docs/app-desktop.png" width="560" alt="Home page section showing everything the server stores for a paste: id, ciphertext, IV, expiry and view counts"> | <img src="docs/app-phone.png" width="180" alt="A decrypted paste on a phone, with a warning that this may have been the last view"> |

**Using it:** open the site and click **Create a link** (or go to `/new`), paste text or choose a file (up to 7 MB), pick an
expiry (10 minutes, 1 hour or 1 day), the number of views allowed (1 to 100)
and an optional password, then click **Create secure link**. Send the link to
the recipient. If you set a password, send it through a different channel.

- [How encryption works](#how-encryption-works)
- [Threat model](#threat-model)
- [Known limitations](#known-limitations)
- [Deployment (Docker)](#deployment-docker)
- [Configuration](#configuration)
- [Development](#development)
- [Running the tests](#running-the-tests)

---

## How encryption works

All cryptography uses the browser's built-in Web Crypto API
(`crypto.subtle`) only, with no third-party crypto libraries. The code is in
[frontend/src/crypto.js](frontend/src/crypto.js).

**Creating a paste (in the sender's browser: [create.js](frontend/src/create.js), [share.js](frontend/src/share.js)):**

1. Generate a random **256-bit AES-GCM content key**.
2. Wrap the content in a small envelope ([payload.js](frontend/src/payload.js))
   containing the type and, for files, the **file name and MIME type**, so
   these are encrypted too.
3. Encrypt with **AES-256-GCM** using a fresh random **96-bit IV** for every
   encryption. GCM also authenticates the data, so any change to the
   ciphertext, IV or key makes decryption fail.
4. Upload only `{ciphertext, iv, salt?, has_password, expires_in_seconds, max_views}`.
   The server answers with a random 128-bit id.
5. Build the link: `https://host/p/<id>#<key>`. Everything after `#` is the
   **URL fragment**, which browsers never send to servers, including in
   `Referer` headers.

**Optional password.** The content key itself is encrypted ("wrapped") with a
key derived from the password using **PBKDF2-SHA-256, 600,000 iterations,
and a random 16-byte salt**. The link then carries `#<wrapped key>.<wrap IV>`
and the server stores the salt. Opening the paste needs **both** the full link
and the password; the server alone holds neither.

**Opening a paste ([view.js](frontend/src/view.js)):**

1. Read the key from `location.hash`, then remove it from the address bar
   immediately with `history.replaceState`.
2. Wait for the reader to click **Open paste**. Fetching uses up a view, so
   link previewers and scanners can't burn the paste.
3. `GET /api/pastes/<id>`. The server atomically counts the view and deletes
   the paste after its last allowed view.
4. If needed, unwrap the key with the password (wrong passwords can be retried;
   the data is already in the tab). Then decrypt and show the text, or offer
   the file as a download. Downloads always use `application/octet-stream`, so
   an uploaded HTML file can never run as a page on this site.
5. Leaving the page clears the decrypted content and zeroes the plaintext
   buffers.

## Home intro

The home page opens with a full-screen WebGL intro: **draw to decrypt** (wipe
an animated cipher matrix to reveal the 3D eye staring back from under it; it
snaps open at 60% cleared), **hold to burn** (press and hold the eye: an ember
trace runs round its lids throwing sparks, the pupil tightens and the iris
overheats), then a **GLSL burn dissolve** with an ember edge that reveals the
page. The intro and the home page draw the same eye (`eye/eye-lib.js`). As the
page is revealed the hero plays its entrance: the headline rises in 3D while it
decrypts, then the rest follows.

- It's built with hand-written GLSL on a raw WebGL canvas (`frontend/src/intro/`),
  timed with GSAP (`gsap@3.15.1`, GSAP's standard no-charge licence). There
  are no external assets, and the editorial serif (Instrument Serif, OFL) is
  self-hosted. The intro code loads only when it plays (about 7 KB gzipped).
- It plays once per browser session, only on `/`. It never plays on paste
  links, under `prefers-reduced-motion`, or without WebGL.
- **Skip intro** and **Escape** always work, and "Don't show again" is
  remembered in `localStorage` (`burnbox:intro`). `/?intro=1` replays it and
  `/?intro=0` suppresses it.
- Keyboard: **Enter** decrypts and **holding Space** burns. It's a modal
  dialog that keeps focus inside, with the page behind it inert. Focus moves
  to the page headline afterwards.
- It touches no crypto and makes no network requests.

**The scroll eye.** The home page is a scroll film in seven chapters. Each
chapter is a tall section with sticky copy, and behind them one fixed WebGL
eye (`frontend/src/eye/`) acts out the story as you scroll:

| Chapter | The eye |
| --- | --- |
| Hero | shut, a glowing seam |
| Sealed in your browser | wakes beside the live demo |
| How it works | wide open; the steps light up one at a time |
| What the server can see | its iris turns to scrambled glyphs |
| The key stays after the # | a `#` glints in the pupil |
| Read once, then it burns | burns away while you watch |
| Ready to share a secret? | closed over the ashes |

The eye is 3D: a ray-traced, lit eyeball seen through the lids, drawn in one
fragment shader. In each chapter it turns to read the copy beside it, so the
iris foreshortens and the cornea's highlight slides as it moves. The
choreography is plain data in `eye/eye-state.js` (two keyframes per chapter,
unit-tested), and the eye follows the pointer and blinks now and then.
It draws only while something is moving, pauses when the tab is hidden, the
canvas is off-screen or the intro is showing, and is capped at a device-pixel
ratio of 1.5. Each chapter's copy arrives as ciphertext and decrypts letter
by letter as you scroll down (`frontend/src/decrypt/`), and scrolling back up
encrypts it again. The real text never leaves the page: each letter is hidden
while a base64url glyph is drawn over it with zero width, so nothing reflows,
and selection, find-in-page and screen readers always get the real words.
As each chapter arrives its copy swings in from depth, turned toward the eye,
and settles flat. Interface panels fade and rise once. With reduced motion or without
WebGL a still SVG eye replaces the canvas, and with reduced motion the
chapters collapse to normal height with no reveals. This code loads only on
the home page.

## Your links (dashboard)

`/dashboard` lists the links created **in this browser**, with no accounts:

- **Owner token:** when a paste is created, the server returns a random 256-bit
  **owner token** once and stores only its SHA-256 hash. The browser saves the
  token in `localStorage`, keyed by paste id (`burnbox:owner:<id>`).
- **What the dashboard does with it:** it uses each token to show that link's
  status (active, burned or expired), the views used, and the time left. You
  can burn a link early with **Burn now**.
- **The token is not an encryption key.** It cannot decrypt anything. Anyone
  holding it can see the paste's metadata and burn it early, nothing more. The
  links and their `#` keys are never stored, so the dashboard cannot reopen a
  paste.
- **Clearing browser data** (or switching browser or device) removes the
  tokens. You then lose the ability to see or burn those links early; the links
  themselves keep working until they are read, expire or, on the public demo,
  are reported.
- **Shared computers:** anyone using the same browser profile can see this list
  and burn your links. They cannot read them.
- **Lifetime:** after a paste is burned or expires, its content is wiped right
  away. A metadata-only record (id, times, views, status) stays for 24 hours
  after its expiry time so the dashboard can show what happened, then it is
  deleted.

API: `GET /api/owner/pastes` and `DELETE /api/owner/pastes/<id>`, each with
`Authorization: Bearer <owner token>`. A wrong token gets `404`. Both are rate
limited like reading (30 per minute) and creating (10 per minute).

## Threat model

**The server can see:**

- the **ciphertext**, its **size** (which roughly reveals the content size),
  the IV, and the salt for password pastes
- whether a paste has a password, plus its expiry, view limit and view count
- the SHA-256 hash of each paste's owner token (the token itself only in the
  `Authorization` header of owner requests, never stored or logged)
- request metadata: client IP addresses (used for rate limiting, never written
  to logs), timing, and the paste id in the URL path

**The server cannot see:**

- the **plaintext**, including file names and MIME types, which are inside the
  ciphertext
- the **key**, which is only in the URL fragment and never sent
- the **password**, which never leaves the browser

**On the public demo,** the company that hosts it sees what every web host
sees. Dockhold's [privacy policy](https://app.dockhold.eu/legal) says it keeps
access logs for 14 days: IP address, time and the address that was opened. That
address contains a paste's id. It never contains the key, because browsers
don't send the part after `#`.

**Built-in protections:**

| Risk | Protection |
|---|---|
| A paste read more times than allowed | `BEGIN IMMEDIATE` plus an atomic `UPDATE … RETURNING`; tested with concurrent threads |
| Key leaking through logs | Logs record route templates (`/api/pastes/{paste_id}`), never URLs, bodies or ciphertext; error messages never echo input |
| Key leaking through Referer | Fragments are never sent; `no-referrer` is set everywhere; no third-party resources |
| Injected or third-party scripts | Strict CSP: `default-src 'none'`, `script-src 'self'`, no inline code; `frame-ancestors 'none'` blocks clickjacking |
| HTTPS downgrade (an attacker reading the key) | HSTS on every response. Effective only when served over HTTPS |
| Abuse and DoS | Per-IP rate limits (10 creates and 30 reads per minute), checked before the API server reads the body; a body limit (10 MB by default); a global storage quota |
| Running up your hosting bill | Bandwidth budgets per IP (200 MiB/h by default) and for the whole server (20 GiB/day by default), checked before a view is used; a cap on uploads buffered at once; container memory limit. See SECURITY_REVIEW.md, C1 and C2 |
| Abuse of the public demo | Smaller limits: 2 MB per upload, links for up to an hour and up to 5 views, 20 MB of uploads and 20 MB of downloads per IP an hour, 1 GB of downloads a day and 200 MB stored in total. Anyone who has a link can report it, which deletes its content at once |
| Burned data recoverable from disk | SQLite `secure_delete` plus periodic WAL truncation |
| Disguised file extensions | File names are stripped of path parts, control characters, and bidi and invisible characters |

**Out of scope, or trusted:** the sender's and recipient's devices and
browsers, including extensions; the channel the link is shared over; and the
code delivery path. Whoever controls the server or CDN serving the JavaScript
could serve code that steals keys. That is true of every browser-based
encryption app.

The full audit, ranked by severity, is in
[SECURITY_REVIEW.md](SECURITY_REVIEW.md).

## Known limitations

- **Anyone with the link can read the content.** The link is the key. Whoever
  opens it first (within the view limit) gets the plaintext, so forward it only
  to the intended recipient.
- **Share the link over a secure channel.** The fragment holds the key. Send it
  over an end-to-end encrypted messenger, not plain email, SMS or a ticket
  system that logs it. For sensitive content, add a password and send it
  **through a different channel**.
- **Links remain in browser history.** The page removes the key from the
  address bar, but the browser has already saved the full link in its history,
  and possibly in synced history. Open sensitive links in a private window.
- **Reading is a one-shot.** If the paste allows one view, a reload or a
  closed tab means it is gone. A link opened by the wrong person (or a bot that
  clicks buttons) burns it, and the intended recipient sees "This paste is
  gone". If it can't have expired yet, someone else has probably opened it.
- **On the public demo, anyone who has a link can delete its content** with the
  report page. They could use it up by opening it anyway.
- **Your links list is per browser.** It is kept in `localStorage`; clearing
  site data loses it (see "Your links" in the README). Anyone with
  access to the same browser profile can burn your links early.
- **Big link lists refresh slowly.** The dashboard makes one request per link,
  and owner requests are limited to 30 per minute, so beyond 30 links some
  cards say "Try again in N seconds" and refresh shortly after.
- **The size of the content is visible to the server** because there is no
  padding.
- **The rate limiter is in-process,** so run a single backend worker (the
  default) or add a shared limiter such as Redis before scaling out.
- **The link is shown once.** burnbox keeps no copy of it. If the sender loses
  it before sharing, the paste can't be recovered and simply expires.

## Deployment (Docker)

Requires Docker with Compose v2.

```sh
cp .env.example .env            # optional: every setting has a default
docker compose up -d --build
# → http://127.0.0.1:8080
```

[docker-compose.yml](docker-compose.yml) runs two containers:

- **`backend`:** FastAPI on Python 3.14 ([backend/Dockerfile](backend/Dockerfile)).
  - Multi-stage build, and dependencies are pinned through
    [backend/constraints.txt](backend/constraints.txt).
  - Runs as a non-root user with a read-only filesystem, no Linux
    capabilities, and a health check.
  - Not published to the host. Data lives in the `burnbox-data` volume.
  - Runs a single worker, because the rate limiter is in-process.
- **`web`:** unprivileged nginx serving the built frontend
  ([frontend/Dockerfile](frontend/Dockerfile), [frontend/nginx.conf](frontend/nginx.conf)).
  - Sends the security headers, which are generated at build time from
    [frontend/security-headers.js](frontend/security-headers.js) so they can't
    drift from what is tested.
  - Serves `index.html` for `/p/<id>` and proxies `/api` to the backend.
  - Streams request bodies, so rate limits apply before an upload is read.
  - Logs no request paths and no addresses.

**Production checklist:**

1. **Serve over HTTPS.** Put a TLS-terminating proxy (Caddy, Traefik, a load
   balancer) in front of `web`, and set `TRUSTED_PROXY_COUNT=2` (your proxy +
   nginx). HSTS only takes effect over HTTPS, and without TLS a network
   attacker can steal keys.
2. **Make sure your proxy doesn't log full URLs,** or at least not the paths.
3. **Keep the `burnbox-data` volume out of backups and snapshots;** it only
   holds short-lived ciphertext.
4. **Leave `BURNBOX_BIND=127.0.0.1`** unless the TLS proxy runs on another
   host.

### One container (the public demo)

Some hosts run only one container per app. The [Dockerfile](Dockerfile) in the
repository root builds one image with nginx and the API server for them. The
public demo uses it, with the limits in
[deploy/public-site.settings](deploy/public-site.settings).

```sh
docker build -t burnbox-public .
docker run --rm -p 127.0.0.1:8080:8080 -e DATA_DIR=/data -v burnbox-public:/data burnbox-public
```

- `DATA_DIR` must be a folder that survives a restart. Without it the container
  stops and says so, because every link would be lost with the container.
- `PORT` is the port nginx listens on (default 8080).
- It expects one HTTPS proxy in front and takes the visitor's address from the
  last entry of `X-Forwarded-For`. Without that proxy, visitors can fake their
  address and get around the limits.
- It runs with any user id, needs 256 MB of memory, and writes only to
  `DATA_DIR` and `/tmp`.
- When it is stopped, it lets open downloads finish for up to 40 seconds.

## Configuration

Set these in `.env` (see [.env.example](.env.example)). There are no secrets:
the server never holds keys. Never commit a real `.env`; it is in `.gitignore`.

| Variable | Default | Meaning |
|---|---|---|
| `BURNBOX_BIND` / `BURNBOX_HTTP_PORT` | `127.0.0.1` / `8080` | Host address and port for the `web` container (Compose) |
| `TRUSTED_PROXY_COUNT` | `1` in Compose, `0` otherwise | Number of proxies in front of the backend that append to `X-Forwarded-For`. Only when it is above 0 is that header used for rate limiting. Set it to exactly your number of proxies: too high lets clients spoof their IP; too low makes everyone share one limit. |
| `BURNBOX_MAX_STORAGE_BYTES` | `1073741824` (1 GiB) | Cap on ciphertext held by live pastes. Creates get `503` when full. |
| `BURNBOX_CLIENT_EGRESS_BYTES_PER_HOUR` | `209715200` (200 MiB) | Bytes one client IP can download per hour. Over it: `429`, the paste keeps its view. |
| `BURNBOX_MAX_EGRESS_BYTES_PER_DAY` | `21474836480` (20 GiB) | Bytes the whole server sends per day. Set it to what your host includes; over it: `503`. New links that would expire before there is room again get `503` too. |
| `BURNBOX_MAX_CONCURRENT_UPLOADS` | `16` | Uploads buffered in memory at once; extra ones get a quick `503`. |
| `BURNBOX_DB` | `burnbox.db` (`/data/burnbox.db` in Docker) | SQLite file path |
| `BURNBOX_HOST` / `BURNBOX_PORT` | `127.0.0.1` / `8000` | Listen address for `python -m app` (development) |

The settings below make the limits smaller for a public site. Docker Compose
doesn't pass them on. The one-container image takes them from
[deploy/public-site.settings](deploy/public-site.settings), and a variable set
on the host wins over that file.

| Variable | Default | Meaning |
|---|---|---|
| `BURNBOX_MAX_CONTENT_BYTES` | `7340032` (7 MiB) | Largest text or file. The page refuses more, and once this is set the server does too (`413`). |
| `BURNBOX_MAX_EXPIRY_SECONDS` | `86400` (1 day) | Longest lifetime of a link, at least `600`. Over it: `422`. |
| `BURNBOX_MAX_VIEWS` | `100` | Most views per link. Over it: `422`. |
| `BURNBOX_REPORTS` | off | `1` adds the report page (`/report`) and `POST /api/reports`, which deletes a paste by its id. |
| `BURNBOX_DEMO` | off | `1` says on the create page that this is a small public demo. |
| `BURNBOX_CLIENT_UPLOAD_BYTES_PER_HOUR` | no limit | Encrypted bytes one client IP can upload per hour. Over it: `429`. |

The page gets the first five when it is built, so changing one of them needs a
new build. A restart is enough for the last one and for everything in the first
table.

Fixed limits: 10 creates, 30 reads and 10 reports per IP per minute (sliding
window), and 10 MB per request.

## Development

```powershell
# Backend (from backend/)
python -m venv .venv
.venv\Scripts\pip install -r requirements-dev.txt
.venv\Scripts\python -m app              # http://127.0.0.1:8000

# Frontend (from frontend/, in a second terminal; needs the backend)
npm install
npm run dev                              # http://localhost:5174, proxies /api
```

Layout: `backend/` (FastAPI + SQLite), `frontend/` (Vite + vanilla JS),
`deploy/` (the public demo), `tests/` (`backend`, `frontend`, `e2e`, `image`).
Project rules for contributors and AI assistants are in [CLAUDE.md](CLAUDE.md).

## Running the tests

```powershell
# Backend: API, storage, concurrency, rate limits, headers, data remanence (pytest)
backend\.venv\Scripts\python -m pytest            # from the repo root

# Frontend unit tests: crypto, payload, links, headers, nginx config (Vitest)
cd frontend; npm test

# End-to-end: real backend + production build in a real browser (Playwright)
cd frontend; npm run test:e2e

# The one-container image, used the way its host runs it (needs Docker)
docker build -t burnbox-public .
python tests/image/check_image.py burnbox-public
```

The end-to-end suite starts its own backend on port 8765, with a throwaway
database, and `vite preview` on port 4175. It covers:

- create on the page, then read once in a fresh browser context, then a second
  context sees that the paste is gone. It also checks that the upload contained
  only ciphertext and that no request ever carried the plaintext or the key.
- password pastes created on the page, including a wrong-password retry
- input validation on the page (empty content, short password) with nothing
  uploaded
- file upload on the page and download with the original file name
- pastes created directly through the API
- a link without its key, which must not use up the view
- the page's security headers
- the public demo: its smaller limits, the report page, and "Try again" after a
  failed open. It has its own backend (port 8766) and build (port 4176).

It uses Playwright's Chromium (`npx playwright install chromium` if it isn't
installed). To use an installed browser instead, set
`PW_CHANNEL=msedge` (or `chrome`).
