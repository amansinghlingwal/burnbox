# burnbox

[![Tests](https://github.com/amansinghlingwal/burnbox/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/amansinghlingwal/burnbox/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Zero-knowledge, burn-after-reading pastes and file drops. Text and files are
encrypted **in your browser** before upload. The server stores only ciphertext
it cannot decrypt, and deletes it after the last allowed view or when it
expires.

**Try it: [burnbox-5e81c0.dockhold.app](https://burnbox-5e81c0.dockhold.app).**
This is a small public demo on a free host. It may go offline without notice.

**Run your own copy** with Docker (Compose v2):

```sh
git clone https://github.com/amansinghlingwal/burnbox.git
cd burnbox
docker compose up -d --build
```

Then open http://127.0.0.1:8080. Read [Deployment](#deployment-docker) before you
put it on the internet.

| What the server can see | Opening a paste |
|---|---|
| <img src="docs/app-desktop.png" width="560" alt="Home page section showing everything the server stores for a paste: id, ciphertext, IV, expiry and view counts"> | <img src="docs/app-phone.png" width="180" alt="A decrypted paste on a phone, with a warning that this may have been the last view"> |

**Using it:** open the site and click **Create a link** (or go to `/new`). Paste
text or choose a file, then pick an expiry, the number of views allowed and an
optional password. Click **Create secure link** and send the link to the
recipient. If you set a password, send it through a different channel.

| Limit | Public demo | Your own copy |
|---|---|---|
| Largest text or file | 2 MB | 7 MB |
| Expiry | 10 minutes or 1 hour | 10 minutes, 1 hour or 1 day |
| Views | 1 to 5 | 1 to 100 |

- [How encryption works](#how-encryption-works)
- [Your links (dashboard)](#your-links-dashboard)
- [Threat model](#threat-model)
- [Known limitations](#known-limitations)
- [Deployment (Docker)](#deployment-docker)
- [Configuration](#configuration)
- [API](#api)
- [Development](#development)
- [Running the tests](#running-the-tests)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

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

The commands at the top of this page start it. Every setting has a default. To
change one, copy [.env.example](.env.example) to `.env`, edit it, and run
`docker compose up -d` again.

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

## API

The page uses these routes. Your own program can use them too, but it has to
encrypt the same way as [crypto.js](frontend/src/crypto.js) and
[payload.js](frontend/src/payload.js).

| Route | What it does | Limit per IP |
|---|---|---|
| `GET /api/health` | Answers `{"status":"ok"}` | none |
| `POST /api/pastes` | Stores a paste. Answers `201` with its `id` and `owner_token` | 10 per minute |
| `GET /api/pastes/<id>` | Answers with the ciphertext, and **uses up one view** | 30 per minute |
| `GET /api/owner/pastes` | Shows the status, times and views of the token's paste | 30 per minute |
| `DELETE /api/owner/pastes/<id>` | Burns the paste early | 10 per minute |
| `POST /api/reports` | Deletes the content of the paste in `{"id": "..."}`. Only there with `BURNBOX_REPORTS=1` | 10 per minute |

`POST /api/pastes` takes JSON with these fields:

| Field | Value |
|---|---|
| `ciphertext` | The encrypted content, as base64 or base64url |
| `iv` | The 12-byte IV, encoded the same way |
| `salt` | 16 to 64 bytes, encoded the same way. Only for pastes with a password |
| `has_password` | `true` or `false` |
| `expires_in_seconds` | 1 to 86400, or the site's lower limit |
| `max_views` | 1 to 100, or the site's lower limit |

Any other field gets `422` and nothing is stored, so a program can't leave the key
on the server by mistake.

The owner routes need the header `Authorization: Bearer <owner token>`. Without
it they answer `401`, and with a wrong token `404`. A paste that was burned, has
expired or never existed also gets `404`. Too many requests or too much traffic
gets `429` or `503` with a `Retry-After` header, and an upload that is too large
gets `413`.

## Development

You need Python 3.14 and Node.js 24, the versions the tests run on.

**The server on Windows.** Use Command Prompt, because PowerShell blocks `npm`
until you change its script policy:

```bat
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements-dev.txt -c constraints.txt
.venv\Scripts\python -m app
```

**The server on Mac and Linux.** Debian and Ubuntu need the `python3-venv` package
first:

```sh
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt -c constraints.txt
.venv/bin/python -m app
```

**The page,** in a second terminal:

```sh
cd frontend
npm install
npm run dev
```

Open http://localhost:5174. The page passes its `/api` calls on to the server at
http://127.0.0.1:8000.

Layout: `backend/` (FastAPI + SQLite), `frontend/` (Vite + vanilla JS),
`deploy/` (the public demo), `tests/` (`backend`, `frontend`, `e2e`, `image`).
[docs/home-page.md](docs/home-page.md) explains the animated eye on the home page.

## Running the tests

| Suite | What it tests | Command |
|---|---|---|
| Server (pytest) | API, storage, concurrency, rate limits, headers, deleted data | `python -m pytest` |
| Page (Vitest) | crypto, payload, links, headers, nginx config | `npm test` |
| Browser (Playwright) | the real server and the production build in Chromium | `npm run test:e2e` |

Run the first one in the main folder with the server's own Python, and the other
two in `frontend/`. [CONTRIBUTING.md](CONTRIBUTING.md#set-up-and-test) has the full
commands for Windows, Mac and Linux.

A fourth check needs Docker. It builds the one-container image and uses it the way
its host does:

```sh
docker build -t burnbox-public .
python tests/image/check_image.py burnbox-public
```

The browser suite starts its own backend on port 8765, with a throwaway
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

It uses Playwright's Chromium. Install that once with
`npx playwright install chromium` (add `--with-deps` on Linux). To use a browser
you already have, set the environment variable `PW_CHANNEL` to `msedge` or
`chrome`.

## Contributing

Bug reports, ideas and pull requests are welcome.
[CONTRIBUTING.md](CONTRIBUTING.md) has the security rules every change has to
follow.

## Security

Please report a security hole privately, as [SECURITY.md](SECURITY.md) describes,
and not in a public issue. [SECURITY_REVIEW.md](SECURITY_REVIEW.md) lists what
earlier reviews found.

## License

burnbox's own code is under the [MIT license](LICENSE). Two parts keep their own
licenses:

- [GSAP](https://gsap.com/standard-license) times the home page's animation. It's
  free to use, but its license isn't an open-source one. npm installs it; its code
  isn't in this repository.
- The fonts Figtree, Instrument Serif and League Spartan are under the SIL Open
  Font License 1.1. The license texts are next to the fonts, in
  [frontend/src/styles/fonts](frontend/src/styles/fonts).
